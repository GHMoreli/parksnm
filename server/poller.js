const { execFile } = require('child_process');
const net = require('net');
const {
  isBlockedCommand,
  PARKS_SUMMARY_COMMANDS,
  PARKS_LIGHT_COMMANDS,
  PARKS_SUBTLE_COMMANDS,
  parseSummaryBundle,
  parsePonSummary,
  parseUnconfiguredOnus,
  parseBlacklist,
  parseInterfaces,
  parseOnuConfigs,
  parsePortDetailBundle,
  parsePortOnuStatus,
  parsePortOnuMacs,
  parseOnuDiagnostic
} = require('./parksCli');
const { SshSessionPool, BackgroundYield } = require('./sshPool');
const { DiskCache, saveBackupFile, listBackupFiles, readBackupFile } = require('./cache');
const { OnuTracker } = require('./onuTracker');
const { SnmpCollector } = require('./snmpCollector');

class ParksPoller {
  constructor({ getOlts, getConfig, resolveCreds, resolveSnmpCommunity, alarmManager = null, outageCorrelator = null, dataDir = '', sqliteStore = null, role = 'admin', onUpdate, onDelta = null }) {
    this.getOlts = getOlts;
    this.getConfig = getConfig;
    this.resolveCreds = resolveCreds;
    this.resolveSnmpCommunity = resolveSnmpCommunity || (() => '');
    this.alarmManager = alarmManager || null;
    this.outageCorrelator = outageCorrelator || null;
    this.dataDir = dataDir || '';
    this.sqliteStore = sqliteStore || null;
    this.role = role === 'server' || role === 'backup' ? role : 'admin';
    this.onUpdate = onUpdate;
    this.onDelta = typeof onDelta === 'function' ? onDelta : null;

    const profile = this._getProfileParams();
    this.sshPool = new SshSessionPool({ idleTimeoutMs: profile.sshIdleTimeoutMs });
    this.cache = new DiskCache();
    this.onuTracker = new OnuTracker();
    if (!this.sqliteStore && this.onuTracker?._sqlite) {
      this.sqliteStore = this.onuTracker._sqlite;
    }
    if (this.outageCorrelator) {
      this.onuTracker.setOutageCorrelator(this.outageCorrelator);
      this.outageCorrelator.setOnConfirmedDrop?.(({ oltId, iface, serial }) => {
        this._enqueueCauseProbe(oltId, iface, serial);
      });
    }
    this._causeProbeQueue = new Map();
    this._causeProbeTimer = null;
    this._deepErrorTimer = null;
    this._deepCursor = 0;
    this.snmpCollector = new SnmpCollector();
    this._backupSshChain = Promise.resolve();

    this.stateByOlt = new Map();
    this.activeSshLocks = new Set();
    this._yieldRequested = new Set();
    this._interactions = new Map();
    this._focusedPorts = new Map();
    this._snmpChangedPorts = new Map();
    this._ghostQueue = new Map();
    this._ghostDrainRunning = false;
    this._snapshotRev = 0;
    this._dirtyOltIds = new Set();
    this._dirtyPonOltIds = new Set();
    this._dirtyFull = true;
    this._wsDeltaCount = 0;
    this.downtimeEvents = [];
    this.taskLogs = [];
    this.pingTimer = null;
    this.focusPortTimer = null;
    this.autoRefreshTimer = null;
    this.unconfTimer = null;
    this.snmpTimer = null;
    this.backupScheduleTimer = null;
    this._emitTimer = null;
    this.isPingRunning = false;
    this.isSnmpRunning = false;
    this._snmpInFlight = null;
    this.standby = false;
    this.standbySince = null;
    this._emaSummaryMs = 3400;
    this._emaPortMs = 1700;
    this._sshCmdLatencies = [];
    this._snmpPollLatencies = [];
    this.progressiveSync = {
      active: false,
      paused: false,
      interactionPaused: false,
      phase: 'idle',
      pollingProfile: this.role,
      sharedCacheActive: this.cache.isSharedActive(),
      currentOltName: null,
      currentIface: null,
      doneCount: 0,
      totalCount: 0,
      percent: 0,
      etaSec: null,
      startedAt: null,
      lastCompletedAt: null,
      nextAutoRefreshAt: null,
      unconfiguredLastAt: null,
      portsDone: 0,
      portsTotal: 0,
      protectedCount: 0,
      snmpOkCount: 0,
      snmpTotalCount: 0,
      cacheCoveragePct: 0,
      cachedPorts: 0,
      totalPorts: 0,
      wsDeltaCount: 0,
      snmpCadenceSec: profile.snmpSecFloor || 15
    };
    this._userDemandCount = 0;
    this._userDemandByOlt = new Map();
    this._focusOltId = null;
    this.maxParallelOlts = 4;
    this._syncCancel = false;
    this._loggedMissingServerAccount = false;
    this._unprivilegedWriteUsers = new Map();
  }

  _resolveReadCreds(olt, actorCreds = null) {
    const serverCreds = this.resolveCreds(olt);
    if (serverCreds?.username && serverCreds?.password) {
      return serverCreds;
    }
    if (actorCreds?.username && actorCreds?.password) {
      return {
        username: String(actorCreds.username).trim(),
        password: String(actorCreds.password),
        credSource: 'operator-read'
      };
    }
    return serverCreds || { username: '', password: '', credSource: 'none' };
  }

  _resolveReadCredsCandidates(olt, actorCreds = null) {
    const list = [];
    const serverCreds = this.resolveCreds(olt);
    if (serverCreds?.username && serverCreds?.password) {
      list.push(serverCreds);
    }
    if (actorCreds?.username && actorCreds?.password) {
      const opCreds = {
        username: String(actorCreds.username).trim(),
        password: String(actorCreds.password),
        credSource: 'operator-read'
      };
      if (!list.some((c) => c.username === opCreds.username && c.password === opCreds.password)) {
        list.push(opCreds);
      }
    }
    return list;
  }

  async _execReadWithFallback(olt, actorCreds, commands, options = {}) {
    const candidates = this._resolveReadCredsCandidates(olt, actorCreds);
    if (candidates.length === 0) {
      throw new Error('Credenciais SSH ausentes.');
    }
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      const creds = candidates[i];
      try {
        const sshT0 = Date.now();
        const res = await this.sshPool.execCommands(olt, creds, commands, {
          ...options,
          readOnly: true
        });
        this._recordLatency('sshCmd', Date.now() - sshT0);
        return { ...res, credsUsed: creds };
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || '');
        const hardNet =
          err?.code === 'SSH_CONNECT_TIMEOUT' ||
          /ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|Timed out while waiting for handshake/i.test(msg);
        if (hardNet || i >= candidates.length - 1) {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  _getSqlite() {
    return this.sqliteStore || this.onuTracker?._sqlite || null;
  }

  _getProfileParams() {
    if (this.role === 'server') {
      return {
        backgroundPolling: true,
        initialWorkers: 4,
        periodicWorkers: 3,
        unconfWorkers: 3,
        pingMinSec: 10,
        autoRefreshMinFloor: 1,
        unconfSecFloor: 15,
        snmpSecFloor: 10,
        focusedPortMinAgeMs: 5000,
        cooldownMultiplier: 0.85,
        sshIdleTimeoutMs: 4000
      };
    }
    if (this.role === 'backup') {
      return {
        backgroundPolling: false,
        initialWorkers: 0,
        periodicWorkers: 0,
        unconfWorkers: 1,
        pingMinSec: 0,
        autoRefreshMinFloor: 0,
        unconfSecFloor: 0,
        snmpSecFloor: 0,
        focusedPortMinAgeMs: 0,
        cooldownMultiplier: 1.5,
        sshIdleTimeoutMs: 2000
      };
    }
    return {
      backgroundPolling: true,
      initialWorkers: 2,
      periodicWorkers: 1,
      unconfWorkers: 1,
      pingMinSec: 40,
      autoRefreshMinFloor: 8,
      unconfSecFloor: 300,
      snmpSecFloor: 60,
      focusedPortMinAgeMs: 30000,
      cooldownMultiplier: 1.6,
      sshIdleTimeoutMs: 3000
    };
  }

  applyConfig(cfg = {}) {
    this._loggedMissingServerAccount = false;
    const sharedDir = cfg.sharedCacheDir || process.env.UNM_SHARED_CACHE_DIR || '';
    this.cache.setSharedDir(sharedDir);
    for (const olt of this.getOlts()) {
      this._hydrateFromShared(olt);
    }
    this.progressiveSync.sharedCacheActive = this.cache.isSharedActive();
    this._scheduleAutoRefresh();
    this._scheduleUnconfTimer();
    this._scheduleSnmpTimer();
    this._scheduleBackupTimer(cfg);
    this.emitState(true);
  }

  setInteraction({ key, active = true, scope = 'global', oltId = null } = {}) {
    const k = String(key || 'ui').trim() || 'ui';
    if (!active) {
      this._interactions.delete(k);
    } else {
      const normalizedScope = scope === 'olt' && oltId ? 'olt' : 'global';
      this._interactions.set(k, {
        until: Date.now() + 30000,
        scope: normalizedScope,
        oltId: oltId || null
      });
      if (normalizedScope === 'global') {
        for (const o of this.getOlts()) this._yieldRequested.add(o.id);
      } else if (oltId) {
        this._yieldRequested.add(oltId);
      }
    }
    this.progressiveSync.interactionPaused = this._isGlobalInteractionActive();
    this.emitState(true);
    return { ok: true, interactionPaused: this.progressiveSync.interactionPaused };
  }

  _isGlobalInteractionActive() {
    const now = Date.now();
    for (const [k, v] of this._interactions.entries()) {
      if (!v || now >= v.until) {
        this._interactions.delete(k);
        continue;
      }
      if (v.scope === 'global') return true;
    }
    return false;
  }

  _isInteractionActive(oltId = null) {
    const now = Date.now();
    let anyGlobal = false;
    let matchesOlt = false;
    for (const [k, v] of this._interactions.entries()) {
      if (!v || now >= v.until) {
        this._interactions.delete(k);
        continue;
      }
      if (v.scope === 'global') anyGlobal = true;
      if (oltId && v.scope === 'olt' && v.oltId === oltId) matchesOlt = true;
    }
    return oltId ? anyGlobal || matchesOlt : anyGlobal;
  }

  _hydrateFromShared(olt) {
    const st = this.ensureState(olt);
    const { updated, entry } = this.cache.pullSharedOlt(olt.id);
    if (updated && entry) {
      if (entry.summary) {
        st.summary = entry.summary;
        this.onuTracker.observeSummary(olt, entry.summary);
      }
      if (entry.ponDetails) {
        st.ponDetails = { ...(st.ponDetails || {}), ...entry.ponDetails };
        for (const [iface, det] of Object.entries(entry.ponDetails)) {
          this.onuTracker.observePon(olt, iface, det);
        }
      }
      return true;
    }
    return false;
  }

  ensureState(olt) {
    if (!this.stateByOlt.has(olt.id)) {
      const cached = this.cache.getOltCache(olt.id);
      this.stateByOlt.set(olt.id, {
        status: 'checking',
        pingOk: null,
        latencyMs: null,
        packetLossPct: 0,
        availabilityPct: 100,
        sshPortOpen: null,
        lastCheckAt: null,
        lastOnlineAt: null,
        onlineSince: null,
        offlineSince: null,
        lastDowntimeSec: null,
        sshBusy: false,
        sshError: null,
        overload: { state: 'normal', reason: null, until: null, consecutiveVtyErrors: 0, consecutiveHighCpu: 0, consecutiveHighLatency: 0 },
        snmp: { ok: null, lastPollAt: null, latencyMs: null, error: null },
        history: [],
        summary: cached?.summary || null,
        ponDetails: cached?.ponDetails || {},
        backups: listBackupFiles(olt.name)
      });
      if (cached?.summary) {
        this.onuTracker.observeSummary(olt, cached.summary);
      }
      if (cached?.ponDetails) {
        for (const [iface, det] of Object.entries(cached.ponDetails)) {
          this.onuTracker.observePon(olt, iface, det);
        }
      }
    }
    const st = this.stateByOlt.get(olt.id);
    if (!st.overload) {
      st.overload = { state: 'normal', reason: null, until: null, consecutiveVtyErrors: 0, consecutiveHighCpu: 0, consecutiveHighLatency: 0 };
    }
    if (!st.snmp) {
      st.snmp = { ok: null, lastPollAt: null, latencyMs: null, error: null };
    }
    return st;
  }

  _updateProtectedCount() {
    let count = 0;
    const now = Date.now();
    for (const st of this.stateByOlt.values()) {
      if (st.overload?.state === 'protected' && st.overload.until && now < Date.parse(st.overload.until)) {
        count++;
      }
    }
    this.progressiveSync.protectedCount = count;
    return count;
  }

  _isOverloadProtected(olt) {
    const st = this.ensureState(olt);
    const ov = st.overload;
    if (!ov || ov.state !== 'protected') return false;
    if (ov.until && Date.now() < Date.parse(ov.until)) {
      return true;
    }
    ov.state = 'normal';
    ov.reason = null;
    ov.until = null;
    ov.consecutiveVtyErrors = 0;
    ov.consecutiveHighCpu = 0;
    this._updateProtectedCount();
    return false;
  }

  _evaluateOverload(olt, st, { vtyError = false, sshSuccess = false, freshCpu = false, localEventLoopLag = false } = {}) {
    if (!st.overload) {
      st.overload = {
        state: 'normal',
        reason: null,
        until: null,
        consecutiveVtyErrors: 0,
        consecutiveHighCpu: 0,
        consecutiveHighLatency: 0
      };
    }
    const ov = st.overload;
    if (sshSuccess) {
      ov.consecutiveVtyErrors = 0;
      ov.consecutiveHighLatency = 0;
    } else if (vtyError) {
      ov.consecutiveVtyErrors = (ov.consecutiveVtyErrors || 0) + 1;
    }

    if (ov.state === 'protected') {
      if (ov.until && Date.now() < Date.parse(ov.until)) {
        this._updateProtectedCount();
        return 'protected';
      }
      // Cooldown expirado: limpa estado antes de reavaliar para evitar loop infinito com leitura antiga
      ov.state = 'normal';
      ov.reason = null;
      ov.until = null;
      ov.consecutiveVtyErrors = 0;
      ov.consecutiveHighCpu = 0;
      ov.consecutiveHighLatency = 0;
    }

    const liveCpu = st.summary?.cpu?.fiveSec ?? st.summary?.cpu?.oneMin ?? 0;
    const fiveMinCpu = st.summary?.cpu?.fiveMin ?? 0;
    if (freshCpu) {
      if (liveCpu >= 85) {
        ov.consecutiveHighCpu = (ov.consecutiveHighCpu || 0) + 1;
      } else {
        ov.consecutiveHighCpu = 0;
      }
    }

    if (!localEventLoopLag) {
      if (st.latencyMs !== null && st.latencyMs > 180) {
        ov.consecutiveHighLatency = (ov.consecutiveHighLatency || 0) + 1;
      } else if (st.latencyMs !== null && st.latencyMs <= 180) {
        ov.consecutiveHighLatency = 0;
      }
    }

    let severeReason = null;
    if (freshCpu && liveCpu >= 85 && (fiveMinCpu >= 70 || (ov.consecutiveHighCpu || 0) >= 2)) {
      severeReason = `CPU ${liveCpu}%`;
    } else if (!localEventLoopLag && (ov.consecutiveHighLatency || 0) >= 3) {
      severeReason = `Latência ${st.latencyMs}ms`;
    } else if ((st.packetLossPct || 0) > 20) {
      severeReason = `Perda ICMP ${st.packetLossPct}%`;
    } else if ((ov.consecutiveVtyErrors || 0) >= 3) {
      severeReason = 'VTY/SSH ocupada';
    }

    if (severeReason) {
      const wasProtected = ov.state === 'protected';
      ov.state = 'protected';
      ov.reason = severeReason;
      ov.until = new Date(Date.now() + 60_000).toISOString();
      // Nunca derrubar sessão SSH ativa enquanto comando/usuário (ex.: svc-monitor) está operando a OLT
      const hasActiveOp = this.activeSshLocks.has(olt.id) || (this._userDemandByOlt.get(olt.id) || 0) > 0;
      if (!hasActiveOp) {
        this.sshPool.closeOlt(olt.id);
      }
      this._updateProtectedCount();
      if (!wasProtected) {
        this.addTaskLog('error', olt.name, olt.host, `Sobrecarga detectada (${severeReason}) — OLT protegida por 60s.`);
      }
      return 'protected';
    }

    if (freshCpu && liveCpu >= 70) {
      ov.state = 'warn';
      ov.reason = `CPU ${liveCpu}%`;
      ov.until = null;
    } else if (!localEventLoopLag && st.latencyMs !== null && st.latencyMs > 100) {
      ov.state = 'warn';
      ov.reason = `Latência ${st.latencyMs}ms`;
      ov.until = null;
    } else if (!freshCpu && ov.state === 'warn' && ov.reason?.startsWith('CPU')) {
      // Preserva aviso leve de CPU até próxima leitura fresca, sem promover para 'protected'
    } else {
      ov.state = 'normal';
      ov.reason = null;
      ov.until = null;
    }
    this._updateProtectedCount();
    return ov.state;
  }

  addTaskLog(level, neName, ip, message) {
    this.taskLogs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: new Date().toISOString(),
      level,
      neName,
      ip,
      message
    });
    if (this.taskLogs.length > 250) this.taskLogs.length = 250;
  }

  _requireActorCreds(actorCreds) {
    const user = String(actorCreds?.username || '').trim();
    const pass = String(actorCreds?.password || '');
    if (!user || !pass) {
      throw new Error('Credencial SSH pessoal obrigatória para executar alterações na OLT.');
    }
    return { username: user, password: pass, credSource: 'operator' };
  }

  _resolveWriteCredsCandidates(olt, actorCreds = null) {
    const list = [];
    let opCreds = null;
    if (actorCreds?.username && actorCreds?.password) {
      opCreds = this._requireActorCreds(actorCreds);
    } else if (this.role !== 'server') {
      opCreds = this._requireActorCreds(actorCreds);
    }
    const serverCreds = this.resolveCreds(olt);
    const hasServer = Boolean(serverCreds?.username && serverCreds?.password);
    const isMarkedUnpriv = Boolean(
      opCreds &&
        hasServer &&
        (this._unprivilegedWriteUsers.get(`${olt.id}:${opCreds.username.toLowerCase()}`) || 0) > Date.now()
    );
    if (isMarkedUnpriv && hasServer) {
      list.push({ ...serverCreds, credSource: serverCreds.credSource || 'server' });
    }
    if (opCreds && !list.some((c) => c.username === opCreds.username && c.password === opCreds.password)) {
      list.push(opCreds);
    }
    if (hasServer && !list.some((c) => c.username === serverCreds.username && c.password === serverCreds.password)) {
      list.push({ ...serverCreds, credSource: serverCreds.credSource || 'server' });
    }
    if (list.length === 0) {
      return [this._requireActorCreds(actorCreds)];
    }
    return list;
  }

  _hasCliConfigRejection(raw = '', byCommand = {}) {
    const privRe = /%\s*(?:Command authorization failed|Privilege|Access denied|Not authorized|Permission denied|Authorization failed)/i;
    const syntaxRe = /%\s*(?:Unknown command|There is no matched command|Invalid input|Incomplete command)/i;
    const entries = Object.entries(byCommand || {});
    const confOk = entries.some(([c, o]) => /^conf(?:igure)?\s+t/i.test(String(c || '').trim()) && !privRe.test(String(o || '')) && !syntaxRe.test(String(o || '')));
    const ifOk = entries.some(([c, o]) => /^interface\s+gpon/i.test(String(c || '').trim()) && !privRe.test(String(o || '')) && !syntaxRe.test(String(o || '')));
    for (const [cmd, out] of entries) {
      const c = String(cmd || '').trim();
      const o = String(out || '').trim();
      if (!o) continue;
      if (privRe.test(o)) {
        return o.split('\n')[0].trim();
      }
      if (/^no\s+onu\s+/i.test(c) && confOk && ifOk && syntaxRe.test(o)) {
        // Em OLTs Parks, "no onu <serial>" quando a ONU já saiu da PON retorna "% Unknown command." mesmo em modo config privilegiado
        continue;
      }
      if (/^(?:conf(?:igure)?\s+t|interface\s+gpon|onu\s+|no\s+onu\s+|copy\s+running-config)/i.test(c) && syntaxRe.test(o)) {
        return o.split('\n')[0].trim();
      }
    }
    const rawStr = String(raw || '');
    if (privRe.test(rawStr)) {
      const line = rawStr.split('\n').find((l) => privRe.test(l)) || '';
      return line.trim();
    }
    return '';
  }

  async _execWriteWithPrivilegeFallback(olt, actorCreds, commands, options = {}) {
    const candidates = this._resolveWriteCredsCandidates(olt, actorCreds);
    const actorUsername = String(actorCreds?.username || '').trim();
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      const creds = candidates[i];
      const maxAttempts = i === candidates.length - 1 ? 2 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const res = await this.sshPool.execCommands(olt, creds, commands, {
            ...options,
            readOnly: false,
            requirePrivilegedPrompt: options.requirePrivilegedPrompt !== false
          });
          const cliReject = options.skipCliRejectCheck ? '' : this._hasCliConfigRejection(res?.raw, res?.byCommand);
          if (cliReject) {
            const rejErr = new Error(`Comando rejeitado pelo CLI da OLT (${cliReject}).`);
            rejErr.code = 'SSH_CLI_CONFIG_REJECTED';
            rejErr.raw = res?.raw;
            rejErr.byCommand = res?.byCommand;
            throw rejErr;
          }
          const delegatedFrom = actorUsername && creds.username !== actorUsername ? actorUsername : '';
          const sshAccountLabel = delegatedFrom ? `${creds.username} (delegado p/ ${delegatedFrom})` : creds.username;
          return { ...res, credsUsed: creds, delegatedFrom, sshAccountLabel };
        } catch (err) {
          lastErr = err;
          const msg = String(err?.message || '');
          const isExplicitUnpriv = err?.code === 'SSH_UNPRIVILEGED_PROMPT' && err?.explicitUnprivileged !== false;
          const isPrivilegeOrAuth =
            isExplicitUnpriv ||
            err?.code === 'SSH_CLI_CONFIG_REJECTED' ||
            /autentica|authentication|denied|privilege|authorization|permis|not authorized/i.test(msg);
          const failedCmdStr = String(err?.failedCommand || '').trim();
          const isConfigEntryStage =
            err?.commandsSent === 0 ||
            /^(?:configure\s+terminal|conf\s+t|interface\s+)/i.test(failedCmdStr);
          const isTransientPreMutation =
            isConfigEntryStage &&
            (err?.code === 'SSH_PROMPT_TIMEOUT' ||
              err?.code === 'SSH_COMMAND_TIMEOUT' ||
              err?.code === 'SSH_CLOSED_EARLY' ||
              err?.code === 'SSH_SHELL_TIMEOUT' ||
              err?.code === 'SSH_VTY_EXHAUSTED' ||
              /Conexão SSH encerrada durante comando|Sessão SSH encerrada/i.test(msg));
          if (creds.credSource === 'operator' && isPrivilegeOrAuth && err?.explicitUnprivileged !== false && actorUsername) {
            this._unprivilegedWriteUsers.set(
              `${olt.id}:${actorUsername.toLowerCase()}`,
              Date.now() + 2 * 3600 * 1000
            );
          }
          try {
            await this.sshPool.closeOltAndWait(olt.id);
          } catch {}
          // Retry limpo pré-mutação para o último candidato (ex.: svc-monitor)
          if (isTransientPreMutation && attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 600));
            this.addTaskLog(
              'info',
              olt.name,
              olt.host,
              `[${creds.username}] Timeout/queda pré-mutação (${err.code || 'SSH'}); executando nova tentativa limpa.`
            );
            continue;
          }
          if ((isPrivilegeOrAuth || isTransientPreMutation) && i < candidates.length - 1) {
            const nextCreds = candidates[i + 1];
            const reasonLabel = isPrivilegeOrAuth
              ? `sem privilégio/acesso CLI na OLT (${err.code || 'CLI'})`
              : `falha/timeout pré-mutação em "${failedCmdStr || 'sessão'}" (${err.code || 'SSH'})`;
            this.addTaskLog(
              'info',
              olt.name,
              olt.host,
              `[${creds.username}] Conta ${reasonLabel}; delegando execução via ${nextCreds.username}.`
            );
            break;
          }
          throw err;
        }
      }
    }
    throw lastErr || new Error('Falha ao executar comandos na OLT.');
  }

  recordTransition(olt, st, nowIso, isUp) {
    if (isUp) {
      if (st.offlineSince) {
        const durSec = Math.max(1, Math.round((Date.parse(nowIso) - Date.parse(st.offlineSince)) / 1000));
        st.lastDowntimeSec = durSec;
        this.downtimeEvents.unshift({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          oltId: olt.id,
          neName: olt.name,
          ip: olt.host,
          type: 'recovered',
          startedAt: st.offlineSince,
          endedAt: nowIso,
          durationSec: durSec
        });
        if (this.downtimeEvents.length > 200) this.downtimeEvents.length = 200;
        this.addTaskLog('ok', olt.name, olt.host, `Voltou Online (downtime: ${durSec}s)`);
        this.alarmManager?.evaluateOltTransition(olt, true, nowIso);
        this.outageCorrelator?.evaluateOltTransition(olt, true, nowIso);
      }
      if (!st.onlineSince) st.onlineSince = nowIso;
      st.offlineSince = null;
    } else if (!st.offlineSince) {
      st.offlineSince = nowIso;
      st.onlineSince = null;
      this.downtimeEvents.unshift({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        oltId: olt.id,
        neName: olt.name,
        ip: olt.host,
        type: 'down',
        startedAt: nowIso,
        endedAt: null,
        durationSec: null
      });
      if (this.downtimeEvents.length > 200) this.downtimeEvents.length = 200;
      this.addTaskLog('error', olt.name, olt.host, `Ficou Offline (${olt.host}:${olt.port})`);
      this.alarmManager?.evaluateOltTransition(olt, false, nowIso);
      this.outageCorrelator?.evaluateOltTransition(olt, false, nowIso);
    }
  }

  pingHost(ip) {
    return new Promise((resolve) => {
      if (!ip) return resolve({ ok: false, latencyMs: null });
      const isWin = process.platform === 'win32';
      const args = isWin ? ['-n', '1', '-w', '1400', ip] : ['-c', '1', '-W', '2', ip];
      execFile('ping', args, { windowsHide: true }, (err, stdout) => {
        const out = String(stdout || '');
        const isReachable =
          !err &&
          /(?:ttl=|Recebidos = 1|Received = 1|1 received)/i.test(out) &&
          !/(?:unreachable|esgotado|inacess|100% packet loss)/i.test(out);
        if (!isReachable) return resolve({ ok: false, latencyMs: null });
        const mSub = out.match(/(?:time|tempo)<\s*1\s*ms/i);
        if (mSub) return resolve({ ok: true, latencyMs: 1 });
        const mMs = out.match(/(?:time|tempo)[=<]\s*([\d.]+)\s*ms/i);
        resolve({ ok: true, latencyMs: mMs ? Math.max(1, Math.round(parseFloat(mMs[1]))) : 1 });
      });
    });
  }

  checkTcpPortWithLatency(ip, port, timeoutMs = 2500) {
    return new Promise((resolve) => {
      if (!ip || !port) return resolve({ ok: false, latencyMs: null });
      const t0 = Date.now();
      const socket = new net.Socket();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        const rtt = ok ? Math.max(1, Date.now() - t0) : null;
        socket.destroy();
        resolve({ ok, latencyMs: rtt });
      };
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
      socket.connect(port, ip);
    });
  }

  async checkTcpPort(ip, port, timeoutMs = 2500) {
    const r = await this.checkTcpPortWithLatency(ip, port, timeoutMs);
    return r.ok;
  }

  async checkSingleOlt(olt) {
    const st = this.ensureState(olt);
    const pingRes = await this.pingHost(olt.host);
    // Só testa TCP:22 quando Ping falhou (ex.: systemd sem CAP_NET_RAW) ou porta SSH ainda não confirmada.
    let tcpOpen = st.sshPortOpen;
    let tcpLatencyMs = null;
    if (!pingRes.ok || st.sshPortOpen !== true) {
      const tcpRes = await this.checkTcpPortWithLatency(olt.host, olt.port, 2500);
      tcpOpen = tcpRes.ok;
      tcpLatencyMs = tcpRes.latencyMs;
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const probeOk = Boolean(pingRes.ok || tcpOpen);
    const effLatencyMs = pingRes.ok ? pingRes.latencyMs : tcpOpen ? tcpLatencyMs : null;
    const recentSnmpMs = st.lastSnmpOkAt ? Date.parse(st.lastSnmpOkAt) : 0;
    const recentSshMs = st.summary?.collectedAt ? Date.parse(st.summary.collectedAt) : 0;
    const hasFreshTelemetry =
      (recentSnmpMs && nowMs - recentSnmpMs <= 90000) ||
      (recentSshMs && nowMs - recentSshMs <= 90000);

    if (probeOk) {
      st._consecProbeFails = 0;
    } else {
      st._consecProbeFails = (st._consecProbeFails || 0) + 1;
    }

    // Evita falso olt_unreachable em timeout transitório único quando não há ICMP (CAP_NET_RAW)
    const isUp = probeOk || (st._consecProbeFails < 2 && hasFreshTelemetry) || (st._consecProbeFails < 2 && st.history.length > 0 && st.status !== 'offline');
    const prevUp = st.history.length > 0 ? Boolean(st.history[st.history.length - 1]?.ok) : st.pingOk;

    st.pingOk = pingRes.ok;
    st.latencyMs = effLatencyMs;
    st.sshPortOpen = tcpOpen;
    st.lastCheckAt = nowIso;

    if (prevUp !== null && prevUp !== undefined && prevUp !== isUp) {
      try {
        const sql = this._getSqlite();
        if (sql?.available) {
          sql.recordOltEvent?.({
            oltId: olt.id,
            oltName: olt.name || olt.id,
            eventType: isUp ? 'olt_recovered' : 'olt_unreachable',
            severity: isUp ? 'info' : 'critical',
            details: { latencyMs: effLatencyMs, pingOk: pingRes.ok, tcpOpen, consecFails: st._consecProbeFails || 0 },
            occurredAt: nowIso
          });
          sql.recordOltHealthSample?.({
            oltId: olt.id,
            oltName: olt.name || olt.id,
            reachable: isUp,
            latencyMs: effLatencyMs,
            sampleReason: isUp ? 'olt_recovered' : 'olt_unreachable',
            sampledAt: nowIso
          });
        }
      } catch {}
    }

    if (isUp) {
      st.lastOnlineAt = nowIso;
      if (effLatencyMs !== null && effLatencyMs > 120) {
        st._consecDegradedLat = (st._consecDegradedLat || 0) + 1;
      } else {
        st._consecDegradedLat = 0;
      }
      st.status = st._consecDegradedLat >= 2 ? 'degraded' : 'online';
    } else {
      st._consecDegradedLat = 0;
      st.status = 'offline';
    }

    if (st.history.length > 0 || !isUp) {
      this.recordTransition(olt, st, nowIso, isUp);
    } else if (isUp && !st.onlineSince) {
      st.onlineSince = nowIso;
    }

    st.history.push({ ts: nowIso, latencyMs: pingRes.latencyMs, ok: isUp });
    if (st.history.length > 120) st.history.shift();

    const recent = st.history.slice(-10);
    const fails = recent.filter((h) => !h.ok).length;
    st.packetLossPct = recent.length ? Math.round((fails / recent.length) * 100) : 0;

    const totalOk = st.history.filter((h) => h.ok).length;
    st.availabilityPct = st.history.length ? Math.round((totalOk / st.history.length) * 1000) / 10 : 100;
    this._evaluateOverload(olt, st);
  }

  _sanitizeSynchronizedLatencyJitter(olts, prevSnap) {
    if (!Array.isArray(olts) || olts.length < 3) return false;
    const high = [];
    for (const o of olts) {
      const st = this.stateByOlt.get(o.id);
      if (st && st.status !== 'offline' && typeof st.latencyMs === 'number' && st.latencyMs > 120) {
        high.push({ id: o.id, st, lat: st.latencyMs });
      }
    }
    if (high.length / olts.length < 0.6) return false;
    const vals = high.map((h) => h.lat);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    if (max - min > 50) return false;
    for (const h of high) {
      const prev = prevSnap.get(h.id);
      h.st.latencyMs = prev && typeof prev.latencyMs === 'number' && prev.latencyMs <= 120 ? prev.latencyMs : null;
      h.st._consecDegradedLat = 0;
      if (h.st.status === 'degraded') h.st.status = 'online';
      this._evaluateOverload(
        olts.find((x) => x.id === h.id),
        h.st,
        { localEventLoopLag: true }
      );
    }
    return true;
  }

  async runPingSweep() {
    if (this.standby || this.isPingRunning) return;
    this.isPingRunning = true;
    try {
      const olts = this.getOlts();
      const prevSnap = new Map();
      for (const o of olts) {
        const st = this.stateByOlt.get(o.id);
        if (st) {
          prevSnap.set(o.id, { latencyMs: st.latencyMs, status: st.status, consecDeg: st._consecDegradedLat || 0 });
        }
      }
      // Cada OLT é um equipamento independente: ping/TCP de todas em paralelo (carga desprezível).
      await Promise.all(olts.map((o) => this.checkSingleOlt(o)));
      this._sanitizeSynchronizedLatencyJitter(olts, prevSnap);
      this.emitState();
    } finally {
      this.isPingRunning = false;
    }
  }

  async _runWithLock(olt, fn, opts = {}) {
    if (this.role === 'backup' && !opts._backupSerialized) {
      const run = async () => this._runWithLock(olt, fn, { ...opts, _backupSerialized: true });
      const queued = this._backupSshChain.then(run, run);
      this._backupSshChain = queued.catch(() => {});
      return queued;
    }
    const { background = false, preserveFocus = false } = opts;
    const isUser = !background;
    if (isUser) {
      this._userDemandCount++;
      this._userDemandByOlt.set(olt.id, (this._userDemandByOlt.get(olt.id) || 0) + 1);
      if (!preserveFocus) {
        this._focusOltId = olt.id; // OLT em foco do usuário vira prioridade na carga progressiva
      }
      this._yieldRequested.add(olt.id);
    }
    const releaseUser = () => {
      if (!isUser) return;
      this._userDemandCount = Math.max(0, this._userDemandCount - 1);
      const left = (this._userDemandByOlt.get(olt.id) || 1) - 1;
      if (left <= 0) {
        this._userDemandByOlt.delete(olt.id);
        this._yieldRequested.delete(olt.id);
      } else {
        this._userDemandByOlt.set(olt.id, left);
      }
    };

    if (this.activeSshLocks.has(olt.id)) {
      if (!isUser) {
        return { ok: false, reason: 'Já existe uma consulta/operação SSH em andamento nesta OLT. Aguarde.' };
      }
      // Ação do usuário NÃO falha: solicita yield e aguarda o lock liberar imediatamente.
      const t0 = Date.now();
      while (this.activeSshLocks.has(olt.id) && Date.now() - t0 < 60000) {
        await new Promise((r) => setTimeout(r, 80));
      }
      if (this.activeSshLocks.has(olt.id)) {
        releaseUser();
        return { ok: false, reason: 'OLT ocupada por outra operação por mais de 60s. Tente novamente.' };
      }
    }

    const st = this.ensureState(olt);
    this.activeSshLocks.add(olt.id);
    st.sshBusy = true;
    st.sshError = null;
    if (isUser) this.emitState(true, { oltId: olt.id });
    else this.emitState(false, { oltId: olt.id });

    try {
      return await fn(st);
    } catch (err) {
      if (err instanceof BackgroundYield || err?.name === 'BackgroundYield') {
        // Rendição limpa a favor do usuário — não contabiliza erro nem sobrecarga
        return { ok: false, yielded: true };
      }
      const msg = err.message || String(err);
      st.sshError = msg;
      this.addTaskLog('error', olt.name, olt.host, `Erro SSH: ${msg}`);
      if (
        err?.code === 'SSH_VTY_EXHAUSTED' ||
        /ECONNRESET|ECONNREFUSED|Channel open failure|limite de sessões VTY|Canal VTY encerrado/i.test(msg)
      ) {
        this._evaluateOverload(olt, st, { vtyError: true });
      }
      return { ok: false, reason: msg };
    } finally {
      if (this.role === 'backup') {
        this.sshPool.release(olt.id);
      }
      releaseUser();
      st.sshBusy = false;
      this.activeSshLocks.delete(olt.id);
      if (isUser) this.emitState(true, { oltId: olt.id });
      else this.emitState(false, { oltId: olt.id });
    }
  }

  async collectOltSummary(olt, opts = {}) {
    return this._runWithLock(
      olt,
      async (st) => {
        const creds = this._resolveReadCreds(olt, opts.actorCreds);
        if (!creds?.username || !creds?.password) {
          return {
            ok: false,
            reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
          };
        }
        const prev = st.summary;
        const subtle = Boolean(opts.subtle && prev?.onuIndex?.length > 0 && prev?.profilesCollectedAt);
        const hasFreshProfiles = Boolean(
          prev?.profilesCollectedAt &&
            !Number.isNaN(Date.parse(prev.profilesCollectedAt)) &&
            Date.now() - Date.parse(prev.profilesCollectedAt) < 6 * 3600 * 1000
        );
        const light = !subtle && Boolean((opts.light || (opts.userDemand && !opts.full)) && hasFreshProfiles);
        const commands = subtle
          ? PARKS_SUBTLE_COMMANDS
          : light
          ? PARKS_LIGHT_COMMANDS
          : PARKS_SUMMARY_COMMANDS;
        if (!subtle) {
          this.addTaskLog(
            'info',
            olt.name,
            olt.host,
            light
              ? 'Atualização rápida (contadores, SFPs, índice GPON e tráfego)...'
              : 'Consultando resumo Parks completo (hardware, perfis, tráfego e índice GPON)...'
          );
        }
        const tCmd0 = Date.now();
        const cpu = st.summary?.cpu?.fiveSec ?? 0;
        let byCommand;
        try {
          const res = await this.sshPool.execCommands(olt, creds, commands, {
            readOnly: true,
            background: Boolean(opts.background),
            priority: opts.background ? 'background' : 'user',
            shouldYield: opts.background
              ? () => this._yieldRequested.has(olt.id) || this._isInteractionActive(olt.id)
              : null,
            perCommandTimeoutMs: 22000,
            interCommandDelayMs: opts.background ? (cpu > 50 ? 140 : 85) : (cpu > 50 ? 90 : 40)
          });
          byCommand = res.byCommand;
        } finally {
          if (opts.background || creds.credSource === 'operator-read') {
            this.sshPool.release(olt.id);
          }
        }
        const elapsed = Date.now() - tCmd0;
        this._emaSummaryMs = Math.max(800, Math.round(0.35 * elapsed + 0.65 * this._emaSummaryMs));
        const parsed = parseSummaryBundle(byCommand);
        if (subtle && prev) {
          // Reaproveita índice e dados pesados existentes; atualiza CPU, RAM, contadores PON, desprovisionadas e blacklist.
          parsed.inventory = prev.inventory;
          parsed.version = prev.version;
          parsed.uptime = prev.uptime;
          parsed.temperatures = prev.temperatures;
          parsed.fans = prev.fans;
          parsed.fanModuleStatus = prev.fanModuleStatus;
          parsed.sfps = prev.sfps;
          parsed.interfaces = prev.interfaces;
          parsed.onuIndex = prev.onuIndex;
          parsed.flowProfiles = prev.flowProfiles;
          parsed.flowProfileNames = prev.flowProfileNames;
          parsed.vlanProfiles = prev.vlanProfiles;
          parsed.vlanProfileNames = prev.vlanProfileNames;
          parsed.bandwidthProfiles = prev.bandwidthProfiles;
          parsed.ethernetProfiles = prev.ethernetProfiles;
          parsed.vlans = prev.vlans;
          parsed.profilesCollectedAt = prev.profilesCollectedAt;
          parsed.onuIndexCollectedAt = prev.onuIndexCollectedAt || prev.collectedAt;
        } else if (light && prev) {
          // Reaproveita dados de baixa volatilidade já coletados (perfis, VLANs, inventário, versão).
          parsed.inventory = prev.inventory;
          parsed.version = prev.version;
          parsed.flowProfiles = prev.flowProfiles;
          parsed.flowProfileNames = prev.flowProfileNames;
          parsed.vlanProfiles = prev.vlanProfiles;
          parsed.vlanProfileNames = prev.vlanProfileNames;
          parsed.bandwidthProfiles = prev.bandwidthProfiles;
          parsed.ethernetProfiles = prev.ethernetProfiles;
          parsed.vlans = prev.vlans;
          parsed.blacklist = prev.blacklist;
          parsed.profilesCollectedAt = prev.profilesCollectedAt;
          parsed.onuIndexCollectedAt = parsed.collectedAt;
        } else {
          parsed.profilesCollectedAt = parsed.collectedAt;
          parsed.onuIndexCollectedAt = parsed.collectedAt;
        }
        st.summary = parsed;
        st.sshError = null;
        this.progressiveSync.unconfiguredLastAt = parsed.collectedAt;
        this.onuTracker.observeSummary(olt, parsed);
        this.alarmManager?.evaluatePonSummary(olt, parsed.ponSummary, parsed.collectedAt, this.onuTracker.ponBaselines);
        this.outageCorrelator?.evaluatePonSummary(olt, parsed.ponSummary, this.onuTracker.ponBaselines, parsed.collectedAt, {
          source: 'ssh',
          states: this.states,
          requestSample: (o, iface) => this._autoSamplePonDrop(o, iface)
        });
        this._evaluateOverload(olt, st, { sshSuccess: true, freshCpu: true });
        this.cache.setOltSummary(olt.id, parsed);
        if (!subtle) {
          this.addTaskLog(
            'ok',
            olt.name,
            olt.host,
            `Resumo OK${light ? ' (rápido)' : ''}: ${parsed.ponSummary.length} PONs, ${parsed.onuIndex.length} ONUs indexadas, ${parsed.flowProfileNames.length} perfis`
          );
        }
        if (opts.userDemand) {
          this.emitState(true, { oltId: olt.id });
        } else {
          this.emitState(false, { oltId: olt.id });
        }
        return { ok: true, summary: parsed };
      },
      opts
    );
  }

  async collectPonPort(olt, iface, opts = {}) {
    if (!/^gpon\d+\/\d+$/i.test(iface)) {
      return { ok: false, reason: 'Interface GPON inválida.' };
    }
    if (!opts.force) {
      this._hydrateFromShared(olt);
      const cur = this.ensureState(olt);
      const existing = cur.ponDetails?.[iface];
      const exTs = existing?.collectedAt ? Date.parse(existing.collectedAt) : NaN;
      const isMarkedChanged = Boolean(this._snmpChangedPorts.get(olt.id)?.has(iface));
      const minCacheAgeMs = isMarkedChanged ? 20000 : 180000;
      if ((opts.background || opts.allowCached) && !Number.isNaN(exTs) && Date.now() - exTs < minCacheAgeMs) {
        return { ok: true, detail: existing, fromCache: true };
      }
    }
    return this._runWithLock(olt, async (st) => {
      const creds = this._resolveReadCreds(olt, opts.actorCreds);
      if (!creds?.username || !creds?.password) {
        return {
          ok: false,
          reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
        };
      }
      const cachedOnuConfigs = (st.summary?.onuIndex || []).filter((u) => u.iface === iface);
      const cachedIfaceStats = (st.summary?.interfaces || []).find((x) => x.iface === iface) || null;
      const needOnuCfg = Boolean(opts.includeConfig || !st.summary?.onuIndex?.length);
      const needIfaceCmd = !cachedIfaceStats;

      const cmds = [
        `show interface ${iface} sfp`,
        `show interface ${iface} onu status`,
        `show interface ${iface} onu mac`
      ];
      if (needOnuCfg) cmds.push(`show interface ${iface} onu`);
      if (needIfaceCmd) cmds.push(`show interface ${iface}`);

      if (!opts.silent) {
        this.addTaskLog(
          'info',
          olt.name,
          olt.host,
          `Lendo ${iface} (${cmds.length} cmd${cmds.length > 1 ? 's' : ''}: SFP, Sinais e MACs)...`
        );
      }
      const tPort0 = Date.now();
      const cpu = st.summary?.cpu?.fiveSec ?? 0;
      let byCommand;
      try {
        const res = await this.sshPool.execCommands(olt, creds, cmds, {
          readOnly: true,
          background: Boolean(opts.background),
          priority: opts.background ? 'background' : 'user',
          shouldYield: opts.background
            ? () => this._yieldRequested.has(olt.id) || this._isInteractionActive(olt.id)
            : null,
          perCommandTimeoutMs: 22000,
          interCommandDelayMs: opts.background ? (cpu > 50 ? 140 : 85) : (cpu > 50 ? 90 : 40)
        });
        byCommand = res.byCommand;
      } finally {
        if (opts.background || creds.credSource === 'operator-read') {
          this.sshPool.release(olt.id);
        }
      }
      const elapsedPort = Date.now() - tPort0;
      this._emaPortMs = Math.max(400, Math.round(0.35 * elapsedPort + 0.65 * this._emaPortMs));
      const detail = parsePortDetailBundle(byCommand, iface, {
        onuConfigs: cachedOnuConfigs,
        ifaceStats: cachedIfaceStats
      });
      st.ponDetails[iface] = detail;
      const snmpSet = this._snmpChangedPorts.get(olt.id);
      if (snmpSet) snmpSet.delete(iface);
      this.onuTracker.observePon(olt, iface, detail);
      this.alarmManager?.evaluateCriticalOptical(olt, iface, detail, detail.collectedAt);
      this.outageCorrelator?.evaluateRealtimeTransitions?.({
        olt,
        iface,
        states: this.getStatesMap(),
        ts: detail.collectedAt,
        requestSample: (o, pIf) => this._autoSamplePonDrop(o, pIf)
      });
      this._evaluateOverload(olt, st, { sshSuccess: true });
      this.cache.setOltPonDetail(olt.id, iface, detail);
      // Layer 1 (0 SSH extra): record PON interface error/drop counters + SFP temp/TX
      try {
        const sql = this._getSqlite();
        if (sql?.available && (detail.ifaceStats || detail.sfpDetail)) {
          sql.recordPonErrorSample?.({
            oltId: olt.id,
            iface,
            inputErrors: detail.ifaceStats?.inputErrors || 0,
            outputErrors: detail.ifaceStats?.outputErrors || 0,
            inputDropped: detail.ifaceStats?.inputDropped || 0,
            rxKbps: detail.ifaceStats?.inputRateKbps || 0,
            txKbps: detail.ifaceStats?.outputRateKbps || 0,
            sfpTempC: detail.sfpDetail?.tempC ?? null,
            sfpTxDbm: detail.sfpDetail?.txPowerDbm ?? null,
            sampledAt: detail.collectedAt
          });
        }
      } catch {}
      if (!opts.silent) {
        this.addTaskLog('ok', olt.name, olt.host, `${iface}: ${detail.onus.length} ONUs, ${detail.macTable.length} MACs`);
      }
      if (opts.userDemand) {
        this.emitState(true, { oltId: olt.id, includePonDetails: true });
      } else {
        this.emitState(false, { oltId: olt.id, includePonDetails: true });
      }
      return { ok: true, detail };
    }, opts);
  }

  _recordLatency(kind, durationMs) {
    const ms = Number(durationMs);
    if (!Number.isFinite(ms) || ms < 0) return;
    const arr = kind === 'snmpPoll' ? this._snmpPollLatencies : this._sshCmdLatencies;
    arr.push(Math.round(ms));
    if (arr.length > 200) arr.shift();
  }

  _calcPercentiles(samples) {
    if (!Array.isArray(samples) || samples.length === 0) {
      return { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
    return { count: sorted.length, p50Ms: pick(50), p95Ms: pick(95), p99Ms: pick(99) };
  }

  getLatencyStats() {
    return {
      sshCmd: this._calcPercentiles(this._sshCmdLatencies),
      snmpPoll: this._calcPercentiles(this._snmpPollLatencies)
    };
  }

  getSyncHealth() {
    let totalPorts = 0;
    let cachedPorts = 0;
    for (const o of this.getOlts()) {
      const st = this.stateByOlt.get(o.id);
      if (!st) continue;
      const pList = (st.summary?.ponSummary || []).filter((p) => Number(p.tot || 0) > 0);
      totalPorts += pList.length;
      for (const p of pList) {
        if (st.ponDetails?.[p.iface]) cachedPorts += 1;
      }
    }
    const cacheCoveragePct = totalPorts > 0 ? Math.round((cachedPorts / totalPorts) * 100) : 0;
    const cfg = this.getConfig ? this.getConfig() : {};
    const profile = this._getProfileParams();
    const rawSnmp = cfg.snmpPollSec !== undefined ? Number(cfg.snmpPollSec) : 30;
    const snmpCadenceSec = Math.max(profile.snmpSecFloor || 15, Number.isFinite(rawSnmp) ? rawSnmp : 30);
    return {
      cacheCoveragePct,
      cachedPorts,
      totalPorts,
      wsDeltaCount: this._wsDeltaCount || 0,
      snapshotRev: this._snapshotRev || 0,
      snmpCadenceSec,
      ghostQueueSize: this._ghostQueue.size
    };
  }

  prefetchPonPort(oltId, iface) {
    const olt = this.getOlts().find((o) => o.id === oltId);
    if (!olt) return { ok: false, reason: 'OLT não encontrada.' };
    if (!/^gpon\d+\/\d+$/i.test(String(iface || '').trim())) {
      return { ok: false, reason: 'Interface GPON inválida.' };
    }
    const st = this.ensureState(olt);
    const existing = st.ponDetails?.[iface];
    const exTs = existing?.collectedAt ? Date.parse(existing.collectedAt) : NaN;
    if (!Number.isNaN(exTs) && Date.now() - exTs < 45000) {
      return { ok: true, cached: true, fresh: true };
    }
    if (st.status === 'offline' && st.sshPortOpen === false) {
      return { ok: true, skipped: true, reason: 'OLT offline' };
    }
    if (this._isOverloadProtected(olt)) {
      return { ok: true, skipped: true, reason: 'OLT em proteção contra sobrecarga' };
    }
    const creds = this._resolveReadCreds(olt, null);
    if (!creds?.username || !creds?.password) {
      return { ok: true, skipped: true, reason: 'Sem conta de serviço para pré-carga' };
    }
    const key = `${olt.id}:${iface}`;
    if (!this._ghostQueue.has(key) && this._ghostQueue.size < 64) {
      this._ghostQueue.set(key, { oltId: olt.id, iface, queuedAt: Date.now(), forceChanged: false });
    }
    this._scheduleGhostDrain();
    return { ok: true, queued: true, queueSize: this._ghostQueue.size };
  }

  _enqueueChangedPortForRefresh(oltId, iface) {
    if (!oltId || !/^gpon\d+\/\d+$/i.test(String(iface || '').trim())) return;
    const key = `${oltId}:${iface}`;
    const existing = this._ghostQueue.get(key);
    if (existing) {
      existing.forceChanged = true;
      return;
    }
    if (this._ghostQueue.size < 64) {
      this._ghostQueue.set(key, { oltId, iface, queuedAt: Date.now(), forceChanged: true });
    }
  }

  _scheduleGhostDrain() {
    if (this._ghostDrainRunning || this.standby) return;
    this._ghostDrainRunning = true;
    setTimeout(async () => {
      try {
        while (!this.standby && this._ghostQueue.size > 0) {
          const nextEntry = this._ghostQueue.entries().next().value;
          if (!nextEntry) break;
          const [key, item] = nextEntry;
          this._ghostQueue.delete(key);
          const olt = this.getOlts().find((o) => o.id === item.oltId);
          if (!olt) continue;
          const st = this.ensureState(olt);
          if (this._isOverloadProtected(olt)) continue;
          if ((this._userDemandByOlt.get(olt.id) || 0) > 0) continue;
          const existing = st.ponDetails?.[item.iface];
          const exTs = existing?.collectedAt ? Date.parse(existing.collectedAt) : NaN;
          const minAgeMs = item.forceChanged ? 5000 : 25000;
          if (!Number.isNaN(exTs) && Date.now() - exTs < minAgeMs) continue;
          await this.collectPonPort(olt, item.iface, {
            background: true,
            force: Boolean(item.forceChanged),
            silent: true
          }).catch(() => {});
          this.emitState(true, { oltId: olt.id, includePonDetails: true });
          await new Promise((r) => setTimeout(r, 60));
        }
      } finally {
        this._ghostDrainRunning = false;
        if (!this.standby && this._ghostQueue.size > 0) {
          this._scheduleGhostDrain();
        }
      }
    }, 80);
  }

  async refreshOltPorts(olt, opts = {}) {
    const st = this.ensureState(olt);
    const creds = this._resolveReadCreds(olt, opts.actorCreds);
    if (!creds?.username || !creds?.password) {
      return {
        ok: false,
        reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
      };
    }
    if (opts.actorCreds) {
      this._syncCancel = false;
    }
    if (!st.summary) {
      const sumRes = await this.collectOltSummary(olt, { userDemand: true, actorCreds: opts.actorCreds });
      if (!sumRes.ok) return sumRes;
    }
    const ports = (st.summary?.ponSummary || []).filter((p) => p.tot > 0).map((p) => p.iface);
    if (ports.length === 0) return { ok: true, scheduled: 0 };

    (async () => {
      try {
        for (let i = 0; i < ports.length; i++) {
          if (this._syncCancel) break;
          await this.collectPonPort(olt, ports[i], { background: true, force: true, actorCreds: opts.actorCreds });
          this.emitState(true, { oltId: olt.id, includePonDetails: true });
          if (i < ports.length - 1) {
            await new Promise((r) => setTimeout(r, this._cooldownFor(olt)));
          }
        }
      } finally {
        if (olt.id !== this._focusOltId || creds.credSource === 'operator-read') {
          this.sshPool.release(olt.id);
        }
        this.emitState(true, { oltId: olt.id, includePonDetails: true });
      }
    })();

    return { ok: true, scheduled: ports.length };
  }

  async inspectOnu(olt, serial, iface = '', opts = {}) {
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) {
      return { ok: false, reason: 'Serial de ONU inválido.' };
    }
    const refreshMacs = Boolean(opts && opts.refreshMacs);
    return this._runWithLock(olt, async (st) => {
      const creds = this._resolveReadCreds(olt, opts.actorCreds);
      if (!creds?.username || !creds?.password) {
        return {
          ok: false,
          reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
        };
      }
      const cmds = [
        `show gpon onu ${serial}`,
        `show gpon onu ${serial} summary`,
        `show gpon onu ${serial} information`,
        `show gpon onu ${serial} performance`,
        `show gpon onu ${serial} config-errors`
      ];

      let cachedMacs = [];
      let targetIface = iface;
      if (!targetIface && st.summary?.onuIndex) {
        const hit = st.summary.onuIndex.find((x) => x.serial.toLowerCase() === serial.toLowerCase());
        if (hit) targetIface = hit.iface;
      }
      if (targetIface && st.ponDetails?.[targetIface]) {
        cachedMacs = st.ponDetails[targetIface].macTable.filter(
          (m) => m.serial.toLowerCase() === serial.toLowerCase()
        );
      }
      const needMacCmd =
        targetIface &&
        /^gpon\d+\/\d+$/i.test(targetIface) &&
        (refreshMacs || !st.ponDetails?.[targetIface] || cachedMacs.length === 0);
      if (needMacCmd) {
        cmds.push(`show interface ${targetIface} onu mac`);
      }

      let byCommand;
      let summaryText = '';
      const res = await this._execReadWithFallback(olt, opts.actorCreds, cmds, {
        perCommandTimeoutMs: 15000,
        interCommandDelayMs: 100
      });
      byCommand = res.byCommand;
      summaryText = byCommand[`show gpon onu ${serial} summary`] || '';
      if (!targetIface) {
        const infMatch = summaryText.match(/^Interface\s*:\s*(gpon\d+\/\d+)/im);
        if (infMatch) {
          targetIface = infMatch[1].trim();
          if (st.ponDetails?.[targetIface] && !refreshMacs) {
            cachedMacs = st.ponDetails[targetIface].macTable.filter(
              (m) => m.serial.toLowerCase() === serial.toLowerCase()
            );
          }
          if (refreshMacs || !st.ponDetails?.[targetIface] || cachedMacs.length === 0) {
            const macRes = await this._execReadWithFallback(
              olt,
              opts.actorCreds,
              [`show interface ${targetIface} onu mac`],
              { perCommandTimeoutMs: 12000 }
            );
            Object.assign(byCommand, macRes.byCommand || {});
          }
        }
      }

      let macs = cachedMacs;
      if (targetIface && byCommand[`show interface ${targetIface} onu mac`]) {
        macs = parsePortOnuMacs(byCommand[`show interface ${targetIface} onu mac`]).filter(
          (m) => m.serial.toLowerCase() === serial.toLowerCase()
        );
      }

      let trackerCtx = null;
      let ponContext = null;
      try {
        const allOlts = this.getOlts();
        const allStates = this.getStatesMap();
        const card = this.onuTracker.searchBySerial(serial, {
          olts: allOlts,
          states: allStates
        });
        const rec = this.onuTracker.onus[String(serial).toLowerCase()];
        const statusSince = card?.statusSince || rec?.statusSince || null;
        let statusDurationSec = null;
        if (statusSince) {
          const ts = Date.parse(statusSince);
          if (!Number.isNaN(ts)) statusDurationSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
        }
        const dupConflict = (card?.conflicts || []).find((c) => /Alias duplicado/i.test(c));
        let duplicateAliasCount = 0;
        if (dupConflict) {
          const split = dupConflict.split(' e ').length;
          duplicateAliasCount = Math.max(2, split);
        }
        const allBl = card?.blacklist || [];
        const sameOltBlacklist = allBl.filter((b) => b.oltId === olt.id);
        const otherOltBlacklist = allBl.filter((b) => b.oltId !== olt.id);

        trackerCtx = {
          oltId: olt.id,
          firstSeenAt: rec?.firstSeenAt || null,
          statusSince,
          statusDurationSec,
          lastActiveAt: rec?.lastActiveAt || null,
          lastInactiveAt: rec?.lastInactiveAt || null,
          lastKnownRxDbm: rec?.powerLevelDbm ?? null,
          duplicateAliasCount,
          blacklist: allBl,
          sameOltBlacklist,
          otherOltBlacklist,
          movesCount: Array.isArray(rec?.moves) ? rec.moves.length : 0
        };

        const effIface = targetIface || (summaryText.match(/^Interface\s*:\s*(gpon\d+\/\d+)/im)?.[1] || '').trim();
        const ponSum = st.summary?.ponSummary?.find((p) => p.iface === effIface);
        const ponDet = st.ponDetails?.[effIface];
        const totalOnus = ponSum?.tot ?? ponDet?.onus?.length ?? 0;
        const activeOnus = ponSum?.act ?? ponDet?.stats?.act ?? 0;
        const inactiveOnus = ponSum?.ina ?? ponDet?.stats?.ina ?? 0;
        const invalidOnus = ponSum?.inv ?? ponDet?.stats?.inv ?? 0;
        const inactivePct = totalOnus > 0 ? Math.round(((inactiveOnus + invalidOnus) / totalOnus) * 100) : 0;

        let recentDropsSamePon = 0;
        const cutoffMs = Date.now() - 30 * 60 * 1000;
        if (effIface) {
          for (const entry of Object.values(this.onuTracker.onus || {})) {
            if (
              entry.oltId === olt.id &&
              entry.iface === effIface &&
              entry.status === 'INACTIVE' &&
              entry.droppedFromActiveAt &&
              Date.parse(entry.droppedFromActiveAt) >= cutoffMs
            ) {
              recentDropsSamePon++;
            }
          }
        }
        const sfpTxPowerDbm = ponDet?.sfpDetail?.txPowerDbm ?? null;
        const sfpTempC = ponDet?.sfpDetail?.tempC ?? st.summary?.sfps?.find((s) => s.iface === effIface)?.tempC ?? null;
        const sfpStatus = st.summary?.sfps?.find((s) => s.iface === effIface)?.status || null;
        const ponBase = this.onuTracker.ponBaselines?.[`${olt.id}:${effIface}`];
        const baselineLostAct = ponBase ? Math.max(0, (ponBase.baselineAct || 0) - activeOnus) : 0;
        const possibleMassOutage =
          recentDropsSamePon >= 4 ||
          baselineLostAct >= 4 ||
          (sfpTxPowerDbm !== null && sfpTxPowerDbm < -5);

        const sameSerialOtherLocations = (card?.provisionedLocations || []).filter(
          (loc) => loc.oltId !== olt.id || (effIface && loc.iface !== effIface)
        );

        ponContext = {
          iface: effIface,
          totalOnus,
          activeOnus,
          inactiveOnus,
          invalidOnus,
          inactivePct,
          sfpTxPowerDbm,
          sfpTempC,
          sfpStatus,
          recentDropsSamePon,
          possibleMassOutage,
          sameSerialOtherLocations,
          unconfiguredMatches: card?.unconfigured || []
        };
      } catch {}

      const diagnostic = parseOnuDiagnostic({
        summaryText,
        configText: byCommand[`show gpon onu ${serial}`] || '',
        infoText: byCommand[`show gpon onu ${serial} information`] || '',
        perfText: byCommand[`show gpon onu ${serial} performance`] || '',
        errText: byCommand[`show gpon onu ${serial} config-errors`] || '',
        macs,
        tracker: trackerCtx,
        ponContext
      });
      if (diagnostic?.info?.deactivationReason && diagnostic.info.deactivationReason !== 'None') {
        this.onuTracker.setDropDeactivationReason(serial, diagnostic.info.deactivationReason);
      }
      return { ok: true, diagnostic };
    });
  }

  async lookupOnuBySerial(olt, serial, iface = '', opts = {}) {
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial)) {
      return { ok: false, reason: 'Serial inválido.' };
    }
    return this._runWithLock(olt, async () => {
      const creds = this._resolveReadCreds(olt, opts.actorCreds);
      if (!creds?.username || !creds?.password) {
        return {
          ok: false,
          reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
        };
      }
      const cmds = [`show gpon onu ${serial} summary`];
      if (iface && /^gpon\d+\/\d+$/i.test(iface)) {
        cmds.push(`show interface ${iface} onu mac`);
      }
      const res = await this._execReadWithFallback(olt, opts.actorCreds, cmds, {
        perCommandTimeoutMs: 14000,
        interCommandDelayMs: 120
      });
      const byCommand = res.byCommand;
      let out = byCommand[`show gpon onu ${serial} summary`] || '';
      if (iface && byCommand[`show interface ${iface} onu mac`]) {
        const filteredMacs = parsePortOnuMacs(byCommand[`show interface ${iface} onu mac`]).filter(
          (m) => m.serial.toLowerCase() === serial.toLowerCase()
        );
        if (filteredMacs.length > 0) {
          out +=
            '\n\nMACs aprendidos:\n' +
            filteredMacs.map((m) => `  ${m.mac} | VLAN ${m.vlan} | GEM ${m.gemPort}`).join('\n');
        }
      }
      return { ok: true, raw: out };
    });
  }

  _buildOnuConfigCommands({
    serial,
    alias,
    flowProfile,
    vlanProfile,
    uniPort,
    ethernetProfile,
    mgmtIp,
    mgmtMask,
    mgmtGw,
    includeAdd
  }) {
    const cmds = [];
    if (includeAdd) {
      cmds.push(`onu add serial-number ${serial}`);
    }
    if (mgmtIp && /^\d+\.\d+\.\d+\.\d+$/.test(mgmtIp.trim())) {
      const mask = /^\d{1,2}$/.test(String(mgmtMask || '').trim()) ? String(mgmtMask).trim() : '20';
      const gw = /^\d+\.\d+\.\d+\.\d+$/.test(String(mgmtGw || '').trim()) ? String(mgmtGw).trim() : '10.1.0.5';
      cmds.push(`onu ${serial} ip address ${mgmtIp.trim()}/${mask} gw ${gw}`);
    }
    if (flowProfile && /^[a-zA-Z0-9._-]{1,64}$/.test(flowProfile.trim())) {
      cmds.push(`onu ${serial} flow-profile ${flowProfile.trim()}`);
    }
    if (vlanProfile && /^[a-zA-Z0-9._-]{1,64}$/.test(vlanProfile.trim())) {
      const portNum = /^[1-8]$/.test(String(uniPort || '1').trim()) ? String(uniPort || '1').trim() : '1';
      cmds.push(`onu ${serial} vlan-translation-profile ${vlanProfile.trim()} uni-port ${portNum}`);
    }
    if (ethernetProfile && /^[a-zA-Z0-9._-]{1,64}$/.test(ethernetProfile.trim())) {
      const portNum = /^[1-8]$/.test(String(uniPort || '1').trim()) ? String(uniPort || '1').trim() : '1';
      cmds.push(`onu ${serial} ethernet-profile ${ethernetProfile.trim()} uni-port ${portNum}`);
    }
    if (alias && /^[a-zA-Z0-9._-]{1,40}$/.test(alias.trim())) {
      cmds.push(`onu ${serial} alias ${alias.trim()}`);
    }
    return cmds;
  }

  async _postWriteRefreshInLock(olt, st, creds, ifaces = []) {
    try {
      const uniqIfaces = Array.from(
        new Set((ifaces || []).map((x) => String(x || '').trim()).filter((x) => /^gpon\d+\/\d+$/i.test(x)))
      ).slice(0, 4);
      const cmds = ['show gpon onu unconfigured', 'show gpon blacklist', 'show gpon onu summary', 'show gpon onu'];
      for (const iface of uniqIfaces) {
        cmds.push(
          `show interface ${iface} sfp`,
          `show interface ${iface} onu status`,
          `show interface ${iface} onu mac`,
          `show interface ${iface}`
        );
      }
      const res = await this._execReadWithFallback(olt, creds, cmds, {
        priority: 'user',
        perCommandTimeoutMs: 18000,
        interCommandDelayMs: 30
      });
      const byCommand = res?.byCommand || {};
      const nowIso = new Date().toISOString();
      const unconf = parseUnconfiguredOnus(byCommand['show gpon onu unconfigured'] || '');
      const hasBlOut = byCommand['show gpon blacklist'] !== undefined;
      const blacklist = hasBlOut ? parseBlacklist(byCommand['show gpon blacklist'] || '') : (st.summary?.blacklist || []);
      const ponSummary = parsePonSummary(byCommand['show gpon onu summary'] || '');
      const onuIndex = parseOnuConfigs(byCommand['show gpon onu'] || '');

      if (!st.summary) {
        st.summary = {
          collectedAt: nowIso,
          ponSummary,
          unconfiguredOnus: unconf,
          blacklist,
          onuIndex,
          sfps: [],
          interfaces: [],
          temperatures: [],
          fans: [],
          flowProfileNames: [],
          vlanProfileNames: []
        };
      } else {
        st.summary = {
          ...st.summary,
          collectedAt: nowIso,
          ponSummary: ponSummary.length > 0 ? ponSummary : st.summary.ponSummary,
          unconfiguredOnus: unconf,
          blacklist,
          onuIndex: onuIndex.length > 0 ? onuIndex : st.summary.onuIndex
        };
      }
      this.progressiveSync.unconfiguredLastAt = nowIso;
      this.onuTracker.observeSummary(olt, st.summary, nowIso);
      this.cache.setOltSummary(olt.id, st.summary);

      for (const iface of uniqIfaces) {
        const cfgSlice = onuIndex.filter((u) => u.iface === iface);
        const parsedIfaces = parseInterfaces(byCommand[`show interface ${iface}`] || '');
        const ifaceStats =
          parsedIfaces.find((x) => x.iface === iface) ||
          (st.summary?.interfaces || []).find((x) => x.iface === iface) ||
          null;
        const detail = parsePortDetailBundle(byCommand, iface, {
          onuConfigs: cfgSlice,
          ifaceStats
        });
        st.ponDetails[iface] = detail;
        const snmpSet = this._snmpChangedPorts.get(olt.id);
        if (snmpSet) snmpSet.delete(iface);
        this.onuTracker.observePon(olt, iface, detail, nowIso);
        this.cache.setOltPonDetail(olt.id, iface, detail);
      // Layer 1 (0 SSH extra): record PON interface error/drop counters + SFP temp/TX
      try {
        const sql = this._getSqlite();
        if (sql?.available && (detail.ifaceStats || detail.sfpDetail)) {
          sql.recordPonErrorSample?.({
            oltId: olt.id,
            iface,
            inputErrors: detail.ifaceStats?.inputErrors || 0,
            outputErrors: detail.ifaceStats?.outputErrors || 0,
            inputDropped: detail.ifaceStats?.inputDropped || 0,
            rxKbps: detail.ifaceStats?.inputRateKbps || 0,
            txKbps: detail.ifaceStats?.outputRateKbps || 0,
            sfpTempC: detail.sfpDetail?.tempC ?? null,
            sfpTxDbm: detail.sfpDetail?.txPowerDbm ?? null,
            sampledAt: detail.collectedAt
          });
        }
      } catch {}
      }
      try {
        this.onuTracker.flushSync?.();
      } catch {}
      this.emitState(true, { oltId: olt.id, includePonDetails: true });
      return { unconfiguredCount: unconf.length, blacklistCount: blacklist.length };
    } catch {
      return { unconfiguredCount: st.summary?.unconfiguredOnus?.length ?? 0 };
    }
  }

  async provisionOnu(olt, params) {
    const creds = this._requireActorCreds(params?.actorCreds);
    const { iface, serial, isEdit = false, saveConfig = true } = params;
    if (!/^gpon\d+\/\d+$/i.test(iface || '')) return { ok: false, reason: 'Interface GPON inválida.' };
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) return { ok: false, reason: 'Serial de ONU inválido.' };

    const inner = this._buildOnuConfigCommands({ ...params, includeAdd: !isEdit });
    const cmds = ['configure terminal', `interface ${iface}`, ...inner, 'end'];
    if (saveConfig) cmds.push('copy running-config startup-config');

    for (const c of cmds) {
      if (isBlockedCommand(c)) return { ok: false, reason: `Comando bloqueado: ${c}` };
    }

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog(
        'info',
        olt.name,
        olt.host,
        `[${creds.username}] ${isEdit ? 'Editando' : 'Provisionando'} ONU ${serial} em ${iface}...`
      );
      const execRes = await this._execWriteWithPrivilegeFallback(olt, creds, cmds, {
        requirePrivilegedPrompt: true,
        perCommandTimeoutMs: 18000,
        interCommandDelayMs: 90
      });
      this.addTaskLog(
        'ok',
        olt.name,
        olt.host,
        `[${execRes.sshAccountLabel}] ONU ${serial} ${isEdit ? 'atualizada' : 'provisionada'} em ${iface}`
      );
      const postRefresh = await this._postWriteRefreshInLock(olt, st, execRes.credsUsed || creds, [iface]);
      return { ok: true, raw: execRes.raw, postRefresh, executedCommands: cmds, sshAccountUsed: execRes.sshAccountLabel };
    });
  }

  async replaceOnu(olt, params) {
    const creds = this._requireActorCreds(params?.actorCreds);
    const { iface, oldSerial, newSerial, saveConfig = true } = params;
    if (!/^gpon\d+\/\d+$/i.test(iface || '')) return { ok: false, reason: 'Interface GPON inválida.' };
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(oldSerial || '') || !/^[a-zA-Z0-9_-]{4,24}$/.test(newSerial || '')) {
      return { ok: false, reason: 'Serial antigo ou novo inválido.' };
    }

    const inner = this._buildOnuConfigCommands({ ...params, serial: newSerial, includeAdd: true });
    const cmds = ['configure terminal', `interface ${iface}`, `no onu ${oldSerial}`, ...inner, 'end'];
    if (saveConfig) cmds.push('copy running-config startup-config');

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Substituindo ONU ${oldSerial} -> ${newSerial} em ${iface}...`);
      const execRes = await this._execWriteWithPrivilegeFallback(olt, creds, cmds, {
        requirePrivilegedPrompt: true,
        perCommandTimeoutMs: 20000,
        interCommandDelayMs: 90
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${execRes.sshAccountLabel}] ONU substituída: ${oldSerial} -> ${newSerial}`);
      const postRefresh = await this._postWriteRefreshInLock(olt, st, execRes.credsUsed || creds, [iface]);
      return { ok: true, raw: execRes.raw, postRefresh, executedCommands: cmds, sshAccountUsed: execRes.sshAccountLabel };
    });
  }

  async removeOnu(olt, { iface, serial, saveConfig = true, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^gpon\d+\/\d+$/i.test(iface || '')) return { ok: false, reason: 'Interface GPON inválida.' };
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) return { ok: false, reason: 'Serial de ONU inválido.' };

    const cmds = ['configure terminal', `interface ${iface}`, `no onu ${serial}`, 'end'];
    if (saveConfig) cmds.push('copy running-config startup-config');

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Removendo ONU ${serial} de ${iface}...`);
      const execRes = await this._execWriteWithPrivilegeFallback(olt, creds, cmds, {
        requirePrivilegedPrompt: true,
        perCommandTimeoutMs: 18000,
        interCommandDelayMs: 90
      });
      const rmCmd = `no onu ${serial}`;
      const rmOut = String(execRes?.byCommand?.[rmCmd] || '');
      const rmAbsentOut = /%\s*(?:Unknown command|There is no|Invalid input|Incomplete command)|No ONU|not found/i.test(rmOut);
      if (rmAbsentOut) {
        const chk = await this._execReadWithFallback(olt, execRes.credsUsed || creds, [`show gpon onu ${serial} summary`], {
          readOnly: true,
          perCommandTimeoutMs: 12000
        }).catch(() => null);
        const chkOut = String(chk?.byCommand?.[`show gpon onu ${serial} summary`] || chk?.raw || '');
        const stillOnPort = chkOut && !/%\s*(?:Unknown command|There is no|Invalid input)|not found/i.test(chkOut) && new RegExp(iface.replace('/', '\\/'), 'i').test(chkOut);
        if (stillOnPort) {
          throw new Error(`Comando "no onu ${serial}" rejeitado pela OLT com a ONU ainda ativa em ${iface}.`);
        }
        this.addTaskLog('ok', olt.name, olt.host, `[${execRes.sshAccountLabel}] ONU ${serial} já ausente em ${iface} (remoção idempotente)`);
        const postRefresh = await this._postWriteRefreshInLock(olt, st, execRes.credsUsed || creds, [iface]);
        return { ok: true, alreadyAbsent: true, raw: execRes.raw, postRefresh, executedCommands: cmds, sshAccountUsed: execRes.sshAccountLabel };
      }
      this.addTaskLog('ok', olt.name, olt.host, `[${execRes.sshAccountLabel}] ONU ${serial} removida de ${iface}`);
      const postRefresh = await this._postWriteRefreshInLock(olt, st, execRes.credsUsed || creds, [iface]);
      return { ok: true, raw: execRes.raw, postRefresh, executedCommands: cmds, sshAccountUsed: execRes.sshAccountLabel };
    });
  }

  async applySingleOnuCommands(olt, { iface, serial, commands = [], label = 'Ajuste ONU', actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    const cleanIface = String(iface || '').trim();
    const cleanSerial = String(serial || '').trim();
    if (!/^gpon\d+\/\d+$/i.test(cleanIface)) return { ok: false, reason: 'Interface GPON inválida.' };
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(cleanSerial)) return { ok: false, reason: 'Serial de ONU inválido.' };

    const cleanCmds = Array.isArray(commands) ? commands.map((c) => String(c || '').trim()).filter(Boolean) : [];
    if (cleanCmds.length === 0) return { ok: false, reason: 'Lista de comandos vazia.' };

    const ifaceRe = new RegExp(`^interface\\s+${cleanIface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const serEsc = cleanSerial.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const onuTargetRe = new RegExp(`^(?:no\\s+onu\\s+${serEsc}(?:\\s|$)|onu\\s+add\\s+serial-number\\s+${serEsc}(?:\\s|$)|onu\\s+${serEsc}\\s+.+)$`, 'i');
    for (const c of cleanCmds) {
      if (isBlockedCommand(c)) return { ok: false, reason: `Comando bloqueado por segurança: ${c}` };
      const allowed =
        /^(?:configure\s+terminal|conf\s+t|end|exit|copy\s+running-config\s+startup-config)$/i.test(c) ||
        ifaceRe.test(c) ||
        onuTargetRe.test(c);
      if (!allowed) {
        return {
          ok: false,
          reason: `Comando fora do escopo individual da ONU ${cleanSerial} em ${cleanIface}: "${c}"`
        };
      }
    }

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] ${label} (${cleanSerial} @ ${cleanIface})...`);
      const execRes = await this._execWriteWithPrivilegeFallback(olt, creds, cleanCmds, {
        requirePrivilegedPrompt: true,
        perCommandTimeoutMs: 18000,
        interCommandDelayMs: 250
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${execRes.sshAccountLabel}] ${label} aplicado em ${cleanSerial}.`);
      const postRefresh = await this._postWriteRefreshInLock(olt, st, execRes.credsUsed || creds, [cleanIface]);
      return {
        ok: true,
        raw: execRes.raw,
        postRefresh,
        executedCommands: cleanCmds,
        sshAccountUsed: execRes.sshAccountLabel
      };
    });
  }

  async _execEnableWithFallback(olt, creds, items = []) {
    const cmds = [];
    const seenEnable = new Set();
    for (const it of items) {
      if (!it?.iface || !it?.serial) continue;
      const cmd = `gpon enable-onu serial ${it.serial} interface ${it.iface}`;
      if (!isBlockedCommand(cmd) && !seenEnable.has(cmd)) {
        seenEnable.add(cmd);
        cmds.push({ cmd, iface: it.iface, serial: it.serial });
      }
    }
    if (cmds.length === 0) return { executed: [], raw: '', fallbackIfaces: [], unsupportedIfaces: [] };

    const cliErrRe = /%\s*(?:Unknown command|There is no matched command|Invalid input|Incomplete command|Command authorization failed|Privilege|Access denied|Not authorized)/i;
    const privExec = await this._execWriteWithPrivilegeFallback(
      olt,
      creds,
      cmds.map((c) => c.cmd),
      { requirePrivilegedPrompt: true, skipCliRejectCheck: true, perCommandTimeoutMs: 18000, interCommandDelayMs: 250 }
    );
    const { raw, byCommand, credsUsed, sshAccountLabel } = privExec;

    const executed = cmds.map((c) => c.cmd);
    const fallbackIfaces = [];
    const unsupportedIfaces = [];
    const seenFb = new Set();
    let blAfterEnable = [];
    try {
      const blCheck = await this._execReadWithFallback(olt, credsUsed || creds, ['show gpon blacklist'], {
        priority: 'user',
        perCommandTimeoutMs: 12000
      });
      blAfterEnable = parseBlacklist(blCheck?.byCommand?.['show gpon blacklist'] || '');
    } catch {}

    const stillBlacklisted = (ifc, ser) => {
      const serLow = String(ser || '').toLowerCase();
      const ifcLow = String(ifc || '').toLowerCase();
      return blAfterEnable.some((b) => {
        if (String(b.serial || '').toLowerCase() !== serLow) return false;
        const s = String(b.slot || '').trim();
        const bIfc = (s.startsWith('gpon') ? `${s}/${b.port}` : `gpon${s}/${b.port}`).toLowerCase();
        return !ifcLow || bIfc === ifcLow;
      });
    };

    for (const c of cmds) {
      const out = String(byCommand?.[c.cmd] || '');
      if ((cliErrRe.test(out) || stillBlacklisted(c.iface, c.serial)) && !seenFb.has(c.iface)) {
        seenFb.add(c.iface);
        fallbackIfaces.push(c.iface);
      }
    }

    let fbRaw = '';
    if (fallbackIfaces.length > 0) {
      const fbCmds = fallbackIfaces.map((ifc) => `gpon enable-all-onus ${ifc}`).filter((c) => !isBlockedCommand(c));
      if (fbCmds.length > 0) {
        const fbRes = await this._execWriteWithPrivilegeFallback(olt, credsUsed || creds, fbCmds, {
          requirePrivilegedPrompt: true,
          skipCliRejectCheck: true,
          perCommandTimeoutMs: 20000,
          interCommandDelayMs: 300
        });
        fbRaw = fbRes.raw || '';
        for (const fc of fbCmds) {
          executed.push(fc);
          const out = String(fbRes.byCommand?.[fc] || '');
          if (cliErrRe.test(out)) {
            unsupportedIfaces.push(fc.replace(/^gpon enable-all-onus\s+/i, '').trim());
          }
        }
      }
    }

    return {
      executed,
      raw: `${raw || ''}\n${fbRaw || ''}`.trim(),
      fallbackIfaces,
      unsupportedIfaces,
      credsUsed: credsUsed || creds,
      sshAccountLabel: sshAccountLabel || creds.username
    };
  }

  async enableOnuSerial(olt, { iface, serial, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^gpon\d+\/\d+$/i.test(iface || '')) return { ok: false, reason: 'Interface GPON inválida.' };
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) return { ok: false, reason: 'Serial de ONU inválido.' };

    const cmd = `gpon enable-onu serial ${serial} interface ${iface}`;
    if (isBlockedCommand(cmd)) return { ok: false, reason: `Comando bloqueado: ${cmd}` };

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Reabilitando serial ${serial} em ${iface} (LOS Fixa)...`);
      const enRes = await this._execEnableWithFallback(olt, creds, [{ iface, serial }]);
      const effectiveCreds = enRes.credsUsed || creds;
      await new Promise((r) => setTimeout(r, 1200));
      const { byCommand } = await this._execReadWithFallback(
        olt,
        effectiveCreds,
        ['show gpon blacklist', `show gpon onu ${serial} summary`],
        { priority: 'user', perCommandTimeoutMs: 12000 }
      );
      if (st.summary && byCommand['show gpon blacklist'] !== undefined) {
        st.summary.blacklist = parseBlacklist(byCommand['show gpon blacklist']);
        this.onuTracker.observeUnconfAndBlacklist(olt, { blacklist: st.summary.blacklist });
        this.cache.setOltSummary(olt.id, st.summary);
      }
      const postRefresh = await this._postWriteRefreshInLock(olt, st, effectiveCreds, [iface]);
      this.addTaskLog(
        'ok',
        olt.name,
        olt.host,
        `[${enRes.sshAccountLabel || creds.username}] Reabilitação executada para ${serial} em ${iface}${enRes.fallbackIfaces.length ? ' (fallback enable-all-onus)' : ''}.`
      );
      return {
        ok: true,
        raw: enRes.raw,
        fallbackUsed: enRes.fallbackIfaces.length > 0,
        unsupportedFirmware: enRes.unsupportedIfaces.length > 0,
        summaryText: byCommand[`show gpon onu ${serial} summary`] || '',
        postRefresh,
        executedCommands: enRes.executed,
        sshAccountUsed: enRes.sshAccountLabel || creds.username
      };
    });
  }

  async enableAllOnusOnPort(olt, { iface, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^gpon\d+\/\d+$/i.test(iface || '')) return { ok: false, reason: 'Interface GPON inválida.' };
    const cmd = `gpon enable-all-onus ${iface}`;
    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Reabilitando todas ONUs da porta ${iface}...`);
      const { raw } = await this.sshPool.execCommands(olt, creds, [cmd], {
        readOnly: false,
        perCommandTimeoutMs: 18000
      });
      await new Promise((r) => setTimeout(r, 1200));
      const postRefresh = await this._postWriteRefreshInLock(olt, st, creds, [iface]);
      this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] gpon enable-all-onus concluído em ${iface}.`);
      return { ok: true, raw, postRefresh, executedCommands: [cmd], sshAccountUsed: creds.username };
    });
  }

  async refreshOnuStatusOmci(olt, { serial, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) return { ok: false, reason: 'Serial de ONU inválido.' };
    const cmd = `gpon onu ${serial} update-status`;
    return this._runWithLock(olt, async () => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Forçando atualização de status OMCI da ONU ${serial}...`);
      const execRes = await this._execWriteWithPrivilegeFallback(olt, creds, [cmd, `show gpon onu ${serial} summary`], {
        requirePrivilegedPrompt: true,
        perCommandTimeoutMs: 14000,
        interCommandDelayMs: 600
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${execRes.sshAccountLabel}] Status atualizado para ${serial}.`);
      return { ok: true, raw: execRes.raw, executedCommands: [cmd], sshAccountUsed: execRes.sshAccountLabel };
    });
  }

  async removeDuplicateOnuAcrossOlts(
    serial,
    { keepOltId = '', keepIface = '', targets = null, saveConfig = true, actorCreds = null } = {}
  ) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) {
      return { ok: false, reason: 'Serial de ONU inválido.' };
    }
    const allOlts = this.getOlts();
    const oltMap = new Map(allOlts.map((o) => [o.id, o]));
    let candidateList = [];
    if (Array.isArray(targets) && targets.length > 0) {
      candidateList = targets
        .map((t) => ({
          oltId: String(t.oltId || '').trim(),
          iface: String(t.iface || '').trim()
        }))
        .filter((t) => t.oltId && /^gpon\d+\/\d+$/i.test(t.iface));
    } else {
      const card = this.onuTracker.searchBySerial(serial, {
        olts: allOlts,
        states: this.getStatesMap()
      });
      const locs = card?.provisionedLocations || [];
      let effKeepOlt = keepOltId;
      let effKeepIface = keepIface;
      if (!effKeepOlt && locs.length > 1) {
        const activeLoc = locs.find((l) => /^ACTIVE/i.test(l.status || ''));
        if (activeLoc) {
          effKeepOlt = activeLoc.oltId;
          effKeepIface = activeLoc.iface;
        }
      }
      candidateList = locs
        .filter((l) => !(effKeepOlt && l.oltId === effKeepOlt && (!effKeepIface || l.iface === effKeepIface)))
        .map((l) => ({ oltId: l.oltId, iface: l.iface }));
    }

    const filtered = candidateList.filter(
      (t) => !(keepOltId && t.oltId === keepOltId && (!keepIface || t.iface === keepIface)) && oltMap.has(t.oltId)
    );
    const uniqKey = new Set();
    const uniqueTargets = [];
    for (const t of filtered) {
      const k = `${t.oltId}:${t.iface.toLowerCase()}`;
      if (!uniqKey.has(k)) {
        uniqKey.add(k);
        uniqueTargets.push(t);
      }
    }

    if (uniqueTargets.length === 0) {
      return { ok: true, removedCount: 0, removed: [], errors: [], executedCommands: [], sshAccountUsed: creds.username };
    }

    const removed = [];
    const errors = [];
    const executedCommands = [];
    await Promise.all(
      uniqueTargets.map(async (t) => {
        const olt = oltMap.get(t.oltId);
        if (!olt) return;
        try {
          const res = await this.removeOnu(olt, { iface: t.iface, serial, saveConfig, actorCreds: creds });
          if (Array.isArray(res?.executedCommands)) {
            executedCommands.push(`[${olt.name}] ${res.executedCommands.join(' ; ')}`);
          }
          if (res?.ok) {
            removed.push({ oltId: olt.id, oltName: olt.name, iface: t.iface });
          } else {
            errors.push({ oltId: olt.id, oltName: olt.name, iface: t.iface, reason: res?.reason || 'Falha' });
          }
        } catch (err) {
          errors.push({
            oltId: olt.id,
            oltName: olt.name,
            iface: t.iface,
            reason: err instanceof Error ? err.message : String(err)
          });
        }
      })
    );

    return {
      ok: errors.length === 0 || removed.length > 0,
      removedCount: removed.length,
      removed,
      errors,
      executedCommands,
      sshAccountUsed: creds.username
    };
  }

  async deduplicateAllKeepingActive({
    saveConfig = true,
    dryRun = false,
    oltIdFilter = '',
    actorCreds = null
  } = {}) {
    const creds = dryRun ? null : this._requireActorCreds(actorCreds);
    const allOlts = this.getOlts();
    const oltMap = new Map(allOlts.map((o) => [o.id, o]));
    const cleanOltFilter = String(oltIdFilter || '').trim();
    const { states } = this.getSnapshot();

    // Agrupar todas as ocorrências por serial (ponDetails prioritário sobre onuIndex)
    const locMap = new Map();
    for (const olt of allOlts) {
      const st = states?.[olt.id];
      if (!st) continue;
      const seenHere = new Set();
      for (const [iface, det] of Object.entries(st.ponDetails || {})) {
        for (const u of det.onus || []) {
          const ser = String(u.serial || '').trim();
          const sKey = ser.toLowerCase();
          if (!sKey) continue;
          const locKey = `${olt.id}:${iface}:${sKey}`;
          if (seenHere.has(locKey)) continue;
          seenHere.add(locKey);
          if (!locMap.has(sKey)) locMap.set(sKey, []);
          locMap.get(sKey).push({
            oltId: olt.id,
            oltName: olt.name,
            iface,
            serial: ser,
            alias: String(u.alias || '').trim(),
            status: String(u.status || '').trim(),
            isActive: /^ACTIVE/i.test(u.status || '') && !/INACTIVE|INVALID/i.test(u.status || ''),
            rx: u.powerLevelDbm ?? null
          });
        }
      }
      for (const idx of st.summary?.onuIndex || []) {
        const ser = String(idx.serial || '').trim();
        const sKey = ser.toLowerCase();
        if (!sKey) continue;
        const locKey = `${olt.id}:${idx.iface}:${sKey}`;
        if (seenHere.has(locKey)) continue;
        seenHere.add(locKey);
        if (!locMap.has(sKey)) locMap.set(sKey, []);
        locMap.get(sKey).push({
          oltId: olt.id,
          oltName: olt.name,
          iface: idx.iface,
          serial: ser,
          alias: String(idx.alias || '').trim(),
          status: 'ÍNDICE',
          isActive: false,
          rx: null
        });
      }
    }

    const plan = [];
    const skipped = [];
    for (const [, locs] of locMap.entries()) {
      const distinctLocs = new Map();
      for (const l of locs) {
        const k = `${l.oltId}:${l.iface.toLowerCase()}`;
        if (!distinctLocs.has(k)) distinctLocs.set(k, l);
      }
      const uniqueLocs = Array.from(distinctLocs.values());
      if (uniqueLocs.length < 2) continue;
      if (cleanOltFilter && cleanOltFilter !== 'ALL' && !uniqueLocs.some((l) => l.oltId === cleanOltFilter)) {
        continue;
      }
      const activeLocs = uniqueLocs.filter((l) => l.isActive);
      if (activeLocs.length !== 1) {
        skipped.push({
          serial: uniqueLocs[0].serial,
          reason:
            activeLocs.length === 0
              ? 'Nenhuma das ocorrências está ATIVA (ambíguo)'
              : `${activeLocs.length} ocorrências ATIVAS simultâneas (requer revisão manual)`,
          locations: uniqueLocs
        });
        continue;
      }
      const keep = activeLocs[0];
      const removeTargets = uniqueLocs.filter(
        (l) => !(l.oltId === keep.oltId && l.iface.toLowerCase() === keep.iface.toLowerCase())
      );
      if (removeTargets.length > 0) {
        plan.push({
          serial: keep.serial,
          keep,
          removeTargets
        });
      }
    }

    const totalRemovals = plan.reduce((acc, p) => acc + p.removeTargets.length, 0);
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        eligibleCount: plan.length,
        totalRemovals,
        skippedCount: skipped.length,
        plan,
        skipped
      };
    }

    if (totalRemovals === 0) {
      return {
        ok: true,
        dryRun: false,
        processedSerials: 0,
        removedCount: 0,
        skippedCount: skipped.length,
        savedOlts: [],
        removed: [],
        skipped,
        errors: [],
        executedCommands: [],
        sshAccountUsed: creds.username
      };
    }

    const byOlt = new Map();
    for (const item of plan) {
      for (const t of item.removeTargets) {
        if (!byOlt.has(t.oltId)) byOlt.set(t.oltId, []);
        byOlt.get(t.oltId).push({ serial: item.serial, iface: t.iface, keep: item.keep });
      }
    }

    const removed = [];
    const errors = [];
    const savedOlts = [];
    const executedCommands = [];

    await Promise.all(
      Array.from(byOlt.entries()).map(async ([oId, list]) => {
        const olt = oltMap.get(oId);
        if (!olt) return;
        let removedHere = 0;
        for (const t of list) {
          try {
            const res = await this.removeOnu(olt, {
              iface: t.iface,
              serial: t.serial,
              saveConfig: false,
              actorCreds: creds
            });
            if (Array.isArray(res?.executedCommands)) {
              executedCommands.push(`[${olt.name}] ${res.executedCommands.join(' ; ')}`);
            }
            if (res?.ok) {
              removedHere += 1;
              removed.push({ oltId: olt.id, oltName: olt.name, iface: t.iface, serial: t.serial, keptAt: `${t.keep.oltName} ${t.keep.iface}` });
            } else {
              errors.push({ oltId: olt.id, oltName: olt.name, iface: t.iface, serial: t.serial, reason: res?.reason || 'Falha' });
            }
          } catch (err) {
            errors.push({
              oltId: olt.id,
              oltName: olt.name,
              iface: t.iface,
              serial: t.serial,
              reason: err instanceof Error ? err.message : String(err)
            });
          }
        }
        if (saveConfig && removedHere > 0) {
          try {
            await this.saveStartupConfig(olt, { actorCreds: creds });
            savedOlts.push(olt.name);
            executedCommands.push(`[${olt.name}] copy running-config startup-config`);
          } catch {}
        }
        this.emitState(true, { oltId: olt.id });
      })
    );

    return {
      ok: errors.length === 0 || removed.length > 0,
      dryRun: false,
      processedSerials: plan.length,
      removedCount: removed.length,
      skippedCount: skipped.length,
      savedOlts,
      removed,
      skipped,
      errors,
      executedCommands,
      sshAccountUsed: creds.username
    };
  }

  async clearBlacklistBatch(items = [], { actorCreds = null } = {}) {
    const creds = this._requireActorCreds(actorCreds);
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, reason: 'Nenhum item de blacklist informado.' };
    }
    const allOlts = this.getOlts();
    const oltMap = new Map(allOlts.map((o) => [o.id, o]));
    const byOlt = new Map();
    for (const raw of items) {
      const oltId = String(raw?.oltId || '').trim();
      const serial = String(raw?.serial || '').trim();
      let iface = String(raw?.iface || '').trim();
      if (!iface && raw?.slot && raw?.port) {
        const s = String(raw.slot).trim();
        iface = s.startsWith('gpon') ? `${s}/${raw.port}` : `gpon${s}/${raw.port}`;
      }
      if (!oltMap.has(oltId) || !/^gpon\d+\/\d+$/i.test(iface) || !/^[a-zA-Z0-9_-]{4,24}$/.test(serial)) {
        continue;
      }
      if (!byOlt.has(oltId)) byOlt.set(oltId, []);
      const list = byOlt.get(oltId);
      if (!list.some((x) => x.serial.toLowerCase() === serial.toLowerCase() && x.iface.toLowerCase() === iface.toLowerCase())) {
        list.push({ oltId, iface, serial });
      }
    }

    if (byOlt.size === 0) {
      return { ok: true, clearedCount: 0, cleared: [], errors: [], executedCommands: [], sshAccountUsed: creds.username };
    }

    const cleared = [];
    const errors = [];
    const executedCommands = [];
    await Promise.all(
      Array.from(byOlt.entries()).map(async ([oltId, oltItems]) => {
        const olt = oltMap.get(oltId);
        if (!olt) return;
        try {
          await this._runWithLock(olt, async (st) => {
            this.addTaskLog(
              'info',
              olt.name,
              olt.host,
              `[${creds.username}] Limpando ${oltItems.length} ONU(s) da Blacklist (${oltItems.map((x) => x.serial).slice(0, 4).join(', ')})...`
            );
            const enRes = await this._execEnableWithFallback(olt, creds, oltItems);
            if (enRes.executed.length > 0) {
              executedCommands.push(`[${olt.name}] ${enRes.executed.join(' ; ')}`);
            }
            if (enRes.unsupportedIfaces.length > 0) {
              errors.push({
                oltId: olt.id,
                oltName: olt.name,
                reason: `Firmware não suporta gpon enable-onu / enable-all-onus em ${enRes.unsupportedIfaces.join(', ')}`
              });
            }
            await new Promise((r) => setTimeout(r, 900));
            const { byCommand } = await this._execReadWithFallback(olt, enRes.credsUsed || creds, ['show gpon blacklist'], {
              priority: 'user',
              perCommandTimeoutMs: 12000
            });
            if (byCommand['show gpon blacklist'] !== undefined) {
              const nextBl = parseBlacklist(byCommand['show gpon blacklist']);
              if (st.summary) {
                st.summary.blacklist = nextBl;
                this.cache.setOltSummary(olt.id, st.summary);
              }
              this.onuTracker.observeUnconfAndBlacklist(olt, { blacklist: nextBl });
            }
            for (const it of oltItems) {
              delete this.onuTracker.blacklist[`${olt.id}:${it.serial.toLowerCase()}`];
              cleared.push({
                oltId: olt.id,
                oltName: olt.name,
                iface: it.iface,
                serial: it.serial,
                fallbackUsed: enRes.fallbackIfaces.includes(it.iface)
              });
            }
            this.onuTracker.scheduleSave();
            this.emitState(true);
            this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] Blacklist limpa para ${oltItems.length} ONU(s) em ${olt.name}.`);
          });
        } catch (err) {
          errors.push({
            oltId: olt.id,
            oltName: olt.name,
            reason: err instanceof Error ? err.message : String(err)
          });
        }
      })
    );

    return {
      ok: errors.length === 0 || cleared.length > 0,
      clearedCount: cleared.length,
      cleared,
      errors,
      executedCommands,
      sshAccountUsed: creds.username
    };
  }

  async clearBlacklistAcrossOlts(serial, { targets = null, actorCreds = null } = {}) {
    const creds = this._requireActorCreds(actorCreds);
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(serial || '')) {
      return { ok: false, reason: 'Serial de ONU inválido.' };
    }
    let items = [];
    if (Array.isArray(targets) && targets.length > 0) {
      items = targets.map((t) => ({
        oltId: t.oltId,
        iface: t.iface,
        slot: t.slot,
        port: t.port,
        serial
      }));
    } else {
      const allOlts = this.getOlts();
      const allStates = this.getStatesMap();
      const card = this.onuTracker.searchBySerial(serial, { olts: allOlts, states: allStates });
      for (const b of card?.blacklist || []) {
        const s = String(b.slot || '').trim();
        const iface = s.startsWith('gpon') ? `${s}/${b.port}` : `gpon${s}/${b.port}`;
        items.push({ oltId: b.oltId, iface, serial });
      }
    }
    if (items.length === 0) {
      return { ok: true, clearedCount: 0, cleared: [], errors: [], executedCommands: [], sshAccountUsed: creds.username };
    }
    return this.clearBlacklistBatch(items, { actorCreds: creds });
  }

  async resolveLosFixaWorkflow(
    serial,
    { actorCreds = null, saveConfig = true, waitMaxSec = 42, targetOltIds = null, onProgress = null } = {}
  ) {
    const creds = this._requireActorCreds(actorCreds);
    const cleanSerial = String(serial || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(cleanSerial)) {
      return { ok: false, reason: 'Serial de ONU inválido.' };
    }
    const sLow = cleanSerial.toLowerCase();
    const t0 = Date.now();
    const emitStep = (phase, status, message, extra = {}) => {
      if (typeof onProgress === 'function') {
        try {
          onProgress({
            serial: cleanSerial,
            phase,
            status,
            message,
            elapsedMs: Date.now() - t0,
            ...extra
          });
        } catch {}
      }
    };

    const steps = [];
    const errors = [];
    const executedCommands = [];
    const allOlts = this.getOlts();
    const filterSet = Array.isArray(targetOltIds) && targetOltIds.length > 0 ? new Set(targetOltIds) : null;
    const candidateOlts = allOlts.filter((o) => {
      if (filterSet && !filterSet.has(o.id)) return false;
      const st = this.ensureState(o);
      if (st.status === 'offline' && st.sshPortOpen === false) return false;
      return true;
    });

    // Fase 1: Varredura global ao vivo antes de alterar qualquer OLT
    emitStep('locate', 'running', `Varrendo ${candidateOlts.length} OLT(s) ao vivo para localizar cadastros e blacklists de ${cleanSerial}...`);
    await this.locateOnuAcrossOlts(cleanSerial, null, { actorCreds: creds });
    let card = this.onuTracker.searchBySerial(cleanSerial, { olts: allOlts, states: this.getStatesMap() });

    // Captura metadados anteriores (alias + profiles) para sugerir ao final no provisionamento
    let previousConfig = null;
    const allLocs = card?.provisionedLocations || [];
    const trackedRec = this.onuTracker.onus?.[sLow] || null;
    const firstValidLoc =
      allLocs.find((l) => l.alias || l.flowProfile) ||
      allLocs[0] ||
      (trackedRec ? { oltId: trackedRec.oltId, oltName: trackedRec.oltName, iface: trackedRec.iface, alias: trackedRec.alias, flowProfile: trackedRec.flowProfile, vlanProfiles: trackedRec.vlanProfiles, ethernetProfiles: trackedRec.ethernetProfiles } : null);
    if (firstValidLoc) {
      const vlanMap = { ...(firstValidLoc.vlanProfiles || trackedRec?.vlanProfiles || {}) };
      const ethMap = { ...(firstValidLoc.ethernetProfiles || trackedRec?.ethernetProfiles || {}) };
      const firstUni = Object.keys(vlanMap)[0] || Object.keys(ethMap)[0] || '1';
      previousConfig = {
        oltId: firstValidLoc.oltId || '',
        oltName: firstValidLoc.oltName || '',
        iface: firstValidLoc.iface || '',
        alias: String(firstValidLoc.alias || trackedRec?.alias || '').trim(),
        flowProfile: String(firstValidLoc.flowProfile || trackedRec?.flowProfile || '').trim(),
        vlanProfile: String(vlanMap[firstUni] || Object.values(vlanMap)[0] || '').trim(),
        uniPort: firstUni,
        ethernetProfile: String(ethMap[firstUni] || Object.values(ethMap)[0] || 'auto-on').trim(),
        mgmtIp: String(trackedRec?.iphost || '').trim()
      };
      if (!previousConfig.flowProfile && previousConfig.oltId && previousConfig.iface) {
        const prevOlt = allOlts.find((o) => o.id === previousConfig.oltId);
        if (prevOlt) {
          try {
            const cfgCmd = `show gpon onu ${cleanSerial}`;
            const { byCommand } = await this._runWithLock(prevOlt, () =>
              this.sshPool.execCommands(prevOlt, creds, [cfgCmd], {
                readOnly: true,
                priority: 'user',
                perCommandTimeoutMs: 12000
              })
            );
            const diagCfg = parseOnuDiagnostic({ summaryText: '', configText: byCommand?.[cfgCmd] || '' })?.config;
            if (diagCfg) {
              if (diagCfg.flowProfile) previousConfig.flowProfile = diagCfg.flowProfile;
              const dv = diagCfg.vlanProfiles || {};
              const de = diagCfg.ethernetProfiles || {};
              const dUni = Object.keys(dv)[0] || Object.keys(de)[0] || previousConfig.uniPort;
              if (dUni) previousConfig.uniPort = dUni;
              if (!previousConfig.vlanProfile && (dv[dUni] || Object.values(dv)[0])) {
                previousConfig.vlanProfile = String(dv[dUni] || Object.values(dv)[0] || '').trim();
              }
              if (de[dUni] || Object.values(de)[0]) {
                previousConfig.ethernetProfile = String(de[dUni] || Object.values(de)[0] || 'auto-on').trim();
              }
              if (!previousConfig.mgmtIp && diagCfg.iphost) previousConfig.mgmtIp = diagCfg.iphost;
            }
          } catch {}
        }
      }
    }
    steps.push({
      phase: 'locate',
      status: 'done',
      message: `Encontrada em ${allLocs.length} cadastro(s), ${(card?.blacklist || []).length} blacklist(s) e ${(card?.unconfigured || []).length} desprov.`
    });

    // Fase 2: Remover de TODAS as OLTs onde constar cadastro provisionado (ativo/inativo/inválido)
    const touchedOltIds = new Set();
    let removedFrom = [];
    const removalTargets = [];
    const seenRemKey = new Set();
    for (const loc of allLocs) {
      if (!loc?.oltId || !loc?.iface) continue;
      if (filterSet && !filterSet.has(loc.oltId)) continue;
      const rk = `${loc.oltId}:${loc.iface.toLowerCase()}`;
      if (!seenRemKey.has(rk)) {
        seenRemKey.add(rk);
        removalTargets.push({ oltId: loc.oltId, iface: loc.iface });
        touchedOltIds.add(loc.oltId);
      }
    }

    if (removalTargets.length > 0) {
      emitStep('remove_all', 'running', `Removendo ${cleanSerial} de ${removalTargets.length} OLT(s)/PON(s)...`);
      const remRes = await this.removeDuplicateOnuAcrossOlts(cleanSerial, {
        keepOltId: '__NONE__',
        keepIface: '',
        targets: removalTargets,
        saveConfig,
        actorCreds: creds
      });
      removedFrom = remRes.removed || [];
      for (const ec of remRes.executedCommands || []) executedCommands.push(ec);
      for (const e of remRes.errors || []) errors.push(e);
      steps.push({
        phase: 'remove_all',
        status: 'done',
        message: `Removida de ${removedFrom.length}/${removalTargets.length} OLT(s)/PON(s).`
      });
    } else {
      steps.push({
        phase: 'remove_all',
        status: 'done',
        message: 'Nenhum cadastro prévio em OLT para remover.'
      });
    }

    // Fase 3: Aguardar breve settle e re-varrer blacklists (no onu aciona remove-action disable-serial) + limpar TODAS
    await new Promise((r) => setTimeout(r, 1200));
    emitStep('clear_blacklist', 'running', `Limpando blacklists e reabilitando serial em todas as OLTs...`);
    const blQueue = [...candidateOlts];
    const blWorkers = Math.max(1, Math.min(this.role === 'backup' ? 1 : 4, blQueue.length));
    const blTargets = [];
    const seenBlKey = new Set();
    await Promise.all(
      Array.from({ length: blWorkers }, async () => {
        while (blQueue.length > 0) {
          const olt = blQueue.shift();
          if (!olt) break;
          try {
            await this._runWithLock(olt, async (st) => {
              const { byCommand } = await this._execReadWithFallback(olt, creds, ['show gpon blacklist'], {
                priority: 'user',
                perCommandTimeoutMs: 12000
              });
              const bl = parseBlacklist(byCommand['show gpon blacklist'] || '');
              if (st.summary) {
                st.summary.blacklist = bl;
                this.cache.setOltSummary(olt.id, st.summary);
              }
              this.onuTracker.observeUnconfAndBlacklist(olt, { blacklist: bl });
              for (const b of bl) {
                if (String(b.serial || '').toLowerCase() !== sLow) continue;
                const s = String(b.slot || '').trim();
                const iface = s.startsWith('gpon') ? `${s}/${b.port}` : `gpon${s}/${b.port}`;
                const k = `${olt.id}:${iface.toLowerCase()}`;
                if (!seenBlKey.has(k)) {
                  seenBlKey.add(k);
                  blTargets.push({ oltId: olt.id, iface, serial: cleanSerial });
                  touchedOltIds.add(olt.id);
                }
              }
            });
          } catch (err) {
            errors.push({ oltId: olt.id, oltName: olt.name, reason: err instanceof Error ? err.message : String(err) });
          }
        }
      })
    );

    let clearedBlacklists = [];
    if (blTargets.length > 0) {
      const clrRes = await this.clearBlacklistBatch(blTargets, { actorCreds: creds });
      clearedBlacklists = clrRes.cleared || [];
      for (const ec of clrRes.executedCommands || []) executedCommands.push(ec);
      for (const e of clrRes.errors || []) errors.push(e);
      steps.push({
        phase: 'clear_blacklist',
        status: 'done',
        message: `Blacklist limpa em ${clearedBlacklists.length}/${blTargets.length} entrada(s) (com fallback automático por firmware).`
      });
    } else {
      steps.push({
        phase: 'clear_blacklist',
        status: 'done',
        message: 'Nenhuma entrada ativa em blacklist encontrada após remoção.'
      });
    }

    // Fase 4: Aguardar e procurar sinal nas OLTs (Ativas e Para Provisionar)
    const maxMs = Math.max(8000, Math.min(90000, Number(waitMaxSec || 42) * 1000));
    const priorityOlts = [
      ...candidateOlts.filter((o) => touchedOltIds.has(o.id)),
      ...candidateOlts.filter((o) => !touchedOltIds.has(o.id))
    ];
    let discovered = null;
    let attempt = 0;
    const scanDeadline = Date.now() + maxMs;

    while (!discovered && (attempt === 0 || Date.now() < scanDeadline)) {
      attempt += 1;
      emitStep(
        'discover_wait',
        'running',
        `Ciclo ${attempt}: procurando ${cleanSerial} em Desprovisionadas e Ativas...`,
        { attempt }
      );
      const scanPool = attempt % 2 === 1 && touchedOltIds.size > 0
        ? candidateOlts.filter((o) => touchedOltIds.has(o.id))
        : priorityOlts;
      const effectivePool = scanPool.length > 0 ? scanPool : priorityOlts;
      const qScan = [...effectivePool];
      const wCnt = Math.max(1, Math.min(this.role === 'backup' ? 1 : 4, qScan.length));

      await Promise.all(
        Array.from({ length: wCnt }, async () => {
          while (qScan.length > 0 && !discovered) {
            const olt = qScan.shift();
            if (!olt) break;
            try {
              await this._runWithLock(olt, async (st) => {
                const { byCommand } = await this._execReadWithFallback(
                  olt,
                  creds,
                  ['show gpon onu unconfigured', `show gpon onu ${cleanSerial} summary`, 'show gpon blacklist'],
                  { priority: 'user', perCommandTimeoutMs: 12000, interCommandDelayMs: 60 }
                );
                const nowIso = new Date().toISOString();
                const unconf = parseUnconfiguredOnus(byCommand['show gpon onu unconfigured'] || '');
                const bl = parseBlacklist(byCommand['show gpon blacklist'] || '');
                if (st.summary) {
                  st.summary.unconfiguredOnus = unconf;
                  st.summary.blacklist = bl;
                  st.summary.unconfCollectedAt = nowIso;
                  this.cache.setOltSummary(olt.id, st.summary);
                }
                this.onuTracker.observeUnconfAndBlacklist(olt, { unconfiguredOnus: unconf, blacklist: bl }, nowIso);

                const hitUnconf = unconf.find((u) => String(u.serial || '').toLowerCase() === sLow);
                if (hitUnconf) {
                  discovered = {
                    foundIn: 'unconfigured',
                    oltId: olt.id,
                    oltName: olt.name,
                    iface: hitUnconf.iface,
                    serial: hitUnconf.serial || cleanSerial,
                    model: hitUnconf.model || previousConfig?.model || '',
                    status: 'UNCONFIGURED',
                    rxDbm: null,
                    rssiDbm: null,
                    discoveredAt: nowIso
                  };
                  return;
                }

                const rawSum = byCommand[`show gpon onu ${cleanSerial} summary`] || '';
                if (rawSum && !/%\s*Unknown command|not found|invalid/i.test(rawSum)) {
                  const parsed = parseOnuDiagnostic({ summaryText: rawSum }).summary;
                  if (parsed.serial && /^ACTIVE/i.test(parsed.status || '')) {
                    discovered = {
                      foundIn: 'active',
                      oltId: olt.id,
                      oltName: olt.name,
                      iface: parsed.iface,
                      serial: parsed.serial,
                      model: parsed.model || previousConfig?.model || '',
                      status: parsed.status,
                      rxDbm: parsed.powerLevelDbm ?? null,
                      rssiDbm: parsed.rssiDbm ?? null,
                      alias: parsed.alias || '',
                      discoveredAt: nowIso
                    };
                    return;
                  }
                }

                // Se por ventura caiu de volta na blacklist durante o discovery, limpa mais uma vez
                const blExtra = bl.filter((b) => String(b.serial || '').toLowerCase() === sLow);
                if (blExtra.length > 0) {
                  const blItems = blExtra.map((b) => {
                    const s = String(b.slot || '').trim();
                    return { oltId: olt.id, iface: s.startsWith('gpon') ? `${s}/${b.port}` : `gpon${s}/${b.port}`, serial: cleanSerial };
                  });
                  const extraRes = await this._execEnableWithFallback(olt, creds, blItems);
                  if (extraRes.executed.length > 0) {
                    executedCommands.push(`[${olt.name} recheck] ${extraRes.executed.join(' ; ')}`);
                  }
                }
              });
            } catch {}
          }
        })
      );

      if (discovered || Date.now() >= scanDeadline) break;
      await new Promise((r) => setTimeout(r, 5500));
    }

    steps.push({
      phase: 'discover_wait',
      status: discovered ? 'done' : 'warn',
      message: discovered
        ? discovered.foundIn === 'unconfigured'
          ? `ONU detectada com sinal para provisionar em ${discovered.oltName} (${discovered.iface}).`
          : `ONU encontrada ACTIVE em ${discovered.oltName} (${discovered.iface}) RX ${discovered.rxDbm ?? '--'} dBm.`
        : `ONU ainda não deu sinal em ${Math.round((Date.now() - t0) / 1000)}s — verifique atenuação/fibra ou refaça a busca.`
    });

    this.onuTracker.scheduleSave();
    this.emitState(true);
    emitStep(
      discovered ? (discovered.foundIn === 'unconfigured' ? 'ready_to_provision' : 'already_active') : 'not_found',
      discovered ? 'done' : 'warn',
      steps[steps.length - 1].message,
      { discovered }
    );

    return {
      ok: true,
      serial: cleanSerial,
      previousConfig,
      removedFrom,
      clearedBlacklists,
      discovered,
      steps,
      errors,
      executedCommands,
      durationMs: Date.now() - t0,
      sshAccountUsed: creds.username
    };
  }

  async sampleDropCausesReadOnly(olt, serials = [], opts = {}) {
    const cleanSerials = Array.from(
      new Set(
        (Array.isArray(serials) ? serials : [])
          .map((s) => String(s || '').trim())
          .filter((s) => /^[a-zA-Z0-9_-]{4,24}$/.test(s))
      )
    ).slice(0, 6);
    if (!olt || cleanSerials.length === 0) {
      return { ok: false, reason: 'Informe a OLT e ao menos um serial válido.' };
    }
    return this._runWithLock(
      olt,
      async () => {
        const creds = this._resolveReadCreds(olt, opts.actorCreds);
        if (!creds?.username || !creds?.password) {
          return {
            ok: false,
            reason: 'Credenciais SSH ausentes. Cadastre a conta dedicada do servidor ou autentique-se com sua conta SSH.'
          };
        }
        const cmds = cleanSerials.map((s) => `show gpon onu ${s} information`);
        let byCommand;
        try {
          const res = await this.sshPool.execCommands(olt, creds, cmds, {
            readOnly: true,
            perCommandTimeoutMs: 14000,
            interCommandDelayMs: 90
          });
          byCommand = res.byCommand;
        } finally {
          if (creds.credSource === 'operator-read') {
            this.sshPool.release(olt.id);
          }
        }
        const causesBySerial = {};
        let dyingGaspCount = 0;
        let opticalAlarmCount = 0;
        for (const s of cleanSerials) {
          const txt = byCommand[`show gpon onu ${s} information`] || '';
          const m = txt.match(/ONU\s+Deactivation\s+Reason\s*:\s*([^\r\n]+)/i);
          const reason = m ? m[1].trim() : 'Unknown';
          causesBySerial[s] = reason;
          if (reason && reason !== 'None' && reason !== 'Unknown') {
            this.onuTracker.setDropDeactivationReason(s, reason);
          }
          if (/dying[\s_-]*gasp|\bdg\b/i.test(reason)) dyingGaspCount++;
          else if (/alarm|los|loam|lofi|lopc|sfi|sd|lcdg/i.test(reason)) opticalAlarmCount++;
        }
        let summaryCause = 'Indeterminado';
        if (dyingGaspCount > 0 && opticalAlarmCount === 0) {
          summaryCause = 'Queda de Energia Elétrica (Dying Gasp)';
        } else if (opticalAlarmCount > 0 && dyingGaspCount === 0) {
          summaryCause = 'Perda de Sinal Óptico / Fibra (LOS / LOAM / ONU Alarm)';
        } else if (opticalAlarmCount > 0 && dyingGaspCount > 0) {
          summaryCause = `Misto (${opticalAlarmCount} LOS/LOAM • ${dyingGaspCount} Dying Gasp)`;
        }
        const out = {
          ok: true,
          causesBySerial,
          dyingGaspCount,
          opticalAlarmCount,
          summaryCause
        };
        const targetIface =
          opts.iface ||
          this.onuTracker?.onus?.[cleanSerials[0]?.toLowerCase()]?.iface ||
          '';
        if (targetIface && this.outageCorrelator) {
          this.outageCorrelator.enrichSampledCause(olt.id, targetIface, out);
        }
        this.emitState(true);
        return out;
      },
      { background: false }
    );
  }

  async _autoSamplePonDrop(olt, iface) {
    try {
      if (!olt || !iface || this.role === 'backup') return null;
      const serials = [];
      const st = this.stateByOlt.get(olt.id);
      const det = st?.ponDetails?.[iface];
      if (Array.isArray(det?.onus)) {
        for (const u of det.onus) {
          if (u?.serial && /inact|inval/i.test(String(u.status || ''))) serials.push(u.serial);
        }
      }
      if (serials.length === 0 && this.onuTracker?.onus) {
        for (const rec of Object.values(this.onuTracker.onus)) {
          if (rec?.oltId === olt.id && rec?.iface === iface && /INACT|INVAL|ACTIVE/i.test(String(rec.status || ''))) {
            serials.push(rec.serial);
          }
          if (serials.length >= 4) break;
        }
      }
      if (serials.length === 0) return null;
      return await this.sampleDropCausesReadOnly(olt, serials.slice(0, 4), { iface });
    } catch {
      return null;
    }
  }

  async batchRemoveOnus(olt, { items, saveConfig = true, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, reason: 'Nenhuma ONU selecionada.' };
    }
    const cmds = ['configure terminal'];
    let lastIface = '';
    for (const it of items) {
      if (!/^gpon\d+\/\d+$/i.test(it.iface || '') || !/^[a-zA-Z0-9_-]{4,24}$/.test(it.serial || '')) {
        return { ok: false, reason: `Item inválido: ${it.iface} ${it.serial}` };
      }
      if (it.iface !== lastIface) {
        cmds.push(`interface ${it.iface}`);
        lastIface = it.iface;
      }
      cmds.push(`no onu ${it.serial}`);
    }
    cmds.push('end');
    if (saveConfig) cmds.push('copy running-config startup-config');

    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Removendo em lote ${items.length} ONUs...`);
      const { raw } = await this.sshPool.execCommands(olt, creds, cmds, {
        readOnly: false,
        perCommandTimeoutMs: 25000,
        interCommandDelayMs: 220
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] Remoção em lote concluída (${items.length} ONUs)`);
      const postRefresh = await this._postWriteRefreshInLock(
        olt,
        st,
        creds,
        items.map((i) => i.iface)
      );
      return { ok: true, raw, postRefresh, executedCommands: cmds, sshAccountUsed: creds.username };
    });
  }

  async execBatchCommands(olt, { commands = [], label = 'Lote CLI', allowPortBounce = false, actorCreds = null }) {
    const creds = this._requireActorCreds(actorCreds);
    return this._runWithLock(olt, async (st) => {
      const cleanCmds = (commands || []).map((c) => String(c || '').trim()).filter(Boolean);
      if (cleanCmds.length === 0) {
        return { ok: false, reason: 'Nenhum comando informado.' };
      }
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Executando ${label} (${cleanCmds.length} comandos)...`);
      const { raw } = await this.sshPool.execCommands(olt, creds, cleanCmds, {
        readOnly: false,
        allowPortBounce: Boolean(allowPortBounce),
        perCommandTimeoutMs: 25000,
        interCommandDelayMs: 200
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] ${label} concluído com sucesso.`);
      let postRefresh = null;
      if (cleanCmds.some((c) => /\bonu\b/i.test(c))) {
        const touchedIfaces = [];
        for (const c of cleanCmds) {
          const m = c.match(/\b(gpon\d+\/\d+)\b/i);
          if (m) touchedIfaces.push(m[1]);
        }
        postRefresh = await this._postWriteRefreshInLock(olt, st, creds, touchedIfaces);
      }
      return { ok: true, raw, postRefresh, executedCommands: cleanCmds, sshAccountUsed: creds.username };
    });
  }

  async restoreOltConfigSection(
    olt,
    { commands = [], iface = '', saveConfig = false, autoBackupBefore = true, actorCreds = null } = {}
  ) {
    const creds = this._requireActorCreds(actorCreds);
    const cleanCmds = (commands || []).map((c) => String(c || '').trim()).filter(Boolean);
    if (cleanCmds.length === 0) {
      return { ok: false, reason: 'Nenhum comando de restauração encontrado para aplicar.' };
    }
    let preBackupFilename = null;
    if (autoBackupBefore) {
      const bkp = await this.backupRunningConfig(olt, { actorCreds: creds });
      preBackupFilename = bkp?.filename || null;
    }
    const execRes = await this.execBatchCommands(olt, {
      commands: cleanCmds,
      label: `Contingência / Restauração${iface ? ` (${iface})` : ''}`,
      allowPortBounce: false,
      actorCreds: creds
    });
    if (saveConfig) {
      await this.saveStartupConfig(olt, { actorCreds: creds });
    }
    let postRefresh = false;
    try {
      if (iface) {
        await this.collectPonPort(olt, iface, { actorCreds: creds });
      } else {
        await this.collectSummary(olt, { actorCreds: creds });
      }
      postRefresh = true;
    } catch {}
    return {
      ok: Boolean(execRes?.ok),
      preBackupFilename,
      executedCommands: execRes?.executedCommands || cleanCmds,
      raw: execRes?.raw || '',
      savedToFlash: Boolean(saveConfig),
      postRefresh,
      sshAccountUsed: creds.username
    };
  }

  async saveStartupConfig(olt, { actorCreds = null } = {}) {
    const creds = this._requireActorCreds(actorCreds);
    const cmd = 'copy running-config startup-config';
    return this._runWithLock(olt, async () => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Gravando running-config em startup-config...`);
      const { raw } = await this.sshPool.execCommands(olt, creds, [cmd], {
        readOnly: false,
        perCommandTimeoutMs: 25000
      });
      this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] Startup-config salvo com sucesso.`);
      return { ok: true, raw, executedCommands: [cmd], sshAccountUsed: creds.username };
    });
  }

  async backupRunningConfig(olt, { actorCreds = null } = {}) {
    const creds = this._requireActorCreds(actorCreds);
    const cmd = 'show running-config';
    return this._runWithLock(olt, async (st) => {
      this.addTaskLog('info', olt.name, olt.host, `[${creds.username}] Coletando backup show running-config...`);
      const { byCommand } = await this.sshPool.execCommands(olt, creds, [cmd], {
        readOnly: true,
        perCommandTimeoutMs: 35000
      });
      const content = byCommand[cmd] || '';
      const meta = saveBackupFile(olt.name, content);
      st.backups = listBackupFiles(olt.name);
      this.addTaskLog('ok', olt.name, olt.host, `[${creds.username}] Backup salvo: ${meta.filename} (${meta.sizeBytes} bytes)`);
      return { ok: true, ...meta, executedCommands: [cmd], sshAccountUsed: creds.username };
    });
  }

  getBackupContent(olt, filename) {
    return readBackupFile(olt.name, filename);
  }

  async backupRunningConfigAuto(olt, actorCreds = null, maxRetain = 15) {
    const creds = this._resolveReadCreds(olt, actorCreds);
    if (!creds?.username || !creds?.password) {
      return { ok: false, reason: 'Credencial SSH indisponível para backup automático.' };
    }
    const cmd = 'show running-config';
    return this._runWithLock(olt, async (st) => {
      const res = await this._execReadWithFallback(olt, creds, [cmd], {
        readOnly: true,
        background: true,
        priority: 'background',
        perCommandTimeoutMs: 35000
      });
      const content = res?.byCommand?.[cmd] || '';
      const meta = saveBackupFile(olt.name, content, { skipIfUnchanged: true, maxRetain });
      st.backups = listBackupFiles(olt.name);
      this.addTaskLog(
        'ok',
        olt.name,
        olt.host,
        meta.skippedDuplicate
          ? `Backup automático ignorado (sem alterações em relação a ${meta.filename}).`
          : `Backup automático salvo: ${meta.filename} (${meta.sizeBytes} bytes)`
      );
      return { ok: true, ...meta, executedCommands: [cmd], sshAccountUsed: res?.credsUsed?.username || creds.username };
    });
  }

  _scheduleBackupTimer(cfg = null) {
    if (this.backupScheduleTimer) {
      clearInterval(this.backupScheduleTimer);
      this.backupScheduleTimer = null;
    }
    if (this.standby || this.role === 'backup') return;
    const c = cfg || (this.getConfig ? this.getConfig() : {}) || {};
    const bcfg = c.backupSchedule || {};
    if (!bcfg.enabled) return;
    const intervalHours = Math.max(1, Math.min(168, Number(bcfg.intervalHours) || 24));
    const maxRetain = Math.max(3, Math.min(100, Number(bcfg.maxRetain) || 15));
    const intervalMs = intervalHours * 3600 * 1000;
    const runSweep = async () => {
      if (this.standby) return;
      for (const olt of this.getOlts()) {
        try {
          await this.backupRunningConfigAuto(olt, null, maxRetain);
        } catch {}
      }
    };
    this.backupScheduleTimer = setInterval(() => void runSweep(), intervalMs);
    if (typeof this.backupScheduleTimer.unref === 'function') this.backupScheduleTimer.unref();
  }

  _scheduleAutoRefresh() {
    if (this.autoRefreshTimer) {
      clearTimeout(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
    }
    const profile = this._getProfileParams();
    const cfg = this.getConfig ? this.getConfig() : {};
    const rawAutoMin = cfg.autoRefreshMin !== undefined ? cfg.autoRefreshMin : cfg.poller?.autoRefreshMin;
    const autoMin = rawAutoMin !== undefined ? Number(rawAutoMin) : 5;
    if (!profile.backgroundPolling || this.standby || !Number.isFinite(autoMin) || autoMin <= 0) {
      this.progressiveSync.nextAutoRefreshAt = null;
      return;
    }
    const effectiveMin = Math.max(profile.autoRefreshMinFloor, autoMin);
    const intervalMs = effectiveMin * 60 * 1000;
    const scheduleNext = (delayMs, deferCount = 0) => {
      if (this.autoRefreshTimer) clearTimeout(this.autoRefreshTimer);
      this.progressiveSync.nextAutoRefreshAt = new Date(Date.now() + delayMs).toISOString();
      this.autoRefreshTimer = setTimeout(async () => {
        if (this.standby) return;
        if (this._isGlobalInteractionActive() && deferCount < 40) {
          scheduleNext(15000, deferCount + 1);
          this.emitState();
          return;
        }
        try {
          if (!this.progressiveSync.active) {
            await this.startProgressiveLoad(false, { periodic: true });
          }
        } finally {
          if (!this.standby) {
            this._scheduleAutoRefresh();
            this.emitState();
          }
        }
      }, delayMs);
    };
    scheduleNext(intervalMs, 0);
  }

  _scheduleUnconfTimer() {
    if (this.unconfTimer) {
      clearTimeout(this.unconfTimer);
      this.unconfTimer = null;
    }
    const profile = this._getProfileParams();
    const cfg = this.getConfig ? this.getConfig() : {};
    const rawSec = cfg.unconfRefreshSec !== undefined ? Number(cfg.unconfRefreshSec) : 25;
    if (!profile.backgroundPolling || this.standby || !Number.isFinite(rawSec) || rawSec <= 0) return;
    const effectiveSec = Math.max(profile.unconfSecFloor, Math.min(3600, rawSec));
    const intervalMs = effectiveSec * 1000;
    this.unconfTimer = setTimeout(async () => {
      if (this.standby) return;
      try {
        await this.refreshUnconfiguredAll({ manual: false });
      } finally {
        if (!this.standby) {
          this._scheduleUnconfTimer();
        }
      }
    }, intervalMs);
  }

  async refreshUnconfiguredAll({ manual = false, oltId = null, actorCreds = null } = {}) {
    if (this.standby && !manual) {
      return { ok: false, reason: 'Sessão em repouso.' };
    }
    const effectiveActorCreds = manual ? actorCreds : null;
    const profile = this._getProfileParams();
    const candidates = this.getOlts().filter((o) => {
      if (oltId && o.id !== oltId) return false;
      const creds = this._resolveReadCreds(o, effectiveActorCreds);
      const st = this.ensureState(o);
      if (!creds.username || !creds.password) return false;
      if (st.status === 'offline' && st.sshPortOpen === false) return false;
      if (this._isOverloadProtected(o)) return false;
      if (!manual && (this.activeSshLocks.has(o.id) || this._isInteractionActive(o.id))) return false;
      return true;
    });

    if (candidates.length === 0) {
      return { ok: true, refreshed: 0, unconfiguredTotal: 0, blacklistTotal: 0 };
    }

    let refreshed = 0;
    let unconfiguredTotal = 0;
    let blacklistTotal = 0;
    const queue = [...candidates];
    const workerCount = Math.max(1, Math.min(profile.unconfWorkers || 1, queue.length));

    const runOlt = async (olt) => {
      const creds = this._resolveReadCreds(olt, effectiveActorCreds);
      const res = await this._runWithLock(
        olt,
        async (st) => {
          let byCommand;
          try {
            const execRes = await this.sshPool.execCommands(
              olt,
              creds,
              ['show gpon onu unconfigured', 'show gpon blacklist', 'show gpon onu summary'],
              {
                readOnly: true,
                background: !manual,
                priority: manual ? 'user' : 'background',
                shouldYield: !manual ? () => this._yieldRequested.has(olt.id) || this._isInteractionActive(olt.id) : null,
                perCommandTimeoutMs: 14000,
                interCommandDelayMs: 50
              }
            );
            byCommand = execRes.byCommand;
          } finally {
            if (!manual || creds.credSource === 'operator-read') {
              this.sshPool.release(olt.id);
            }
          }
          const nowIso = new Date().toISOString();
          const unconf = parseUnconfiguredOnus(byCommand['show gpon onu unconfigured'] || '');
          const bl = parseBlacklist(byCommand['show gpon blacklist'] || '');
          const ponSummary = parsePonSummary(byCommand['show gpon onu summary'] || '');

          const prevPon = new Map((st.summary?.ponSummary || []).map((p) => [p.iface, p]));
          let unconfChangedCount = 0;
          for (const np of ponSummary) {
            const op = prevPon.get(np.iface);
            if (!op || op.act !== np.act || op.ina !== np.ina || op.inv !== np.inv || op.tot !== np.tot) {
              if (!this._snmpChangedPorts.has(olt.id)) this._snmpChangedPorts.set(olt.id, new Set());
              this._snmpChangedPorts.get(olt.id).add(np.iface);
              this._enqueueChangedPortForRefresh(olt.id, np.iface);
              unconfChangedCount++;
            }
          }
          if (unconfChangedCount > 0) this._scheduleGhostDrain();

          if (!st.summary) {
            st.summary = {
              collectedAt: null,
              unconfCollectedAt: nowIso,
              ponSummary,
              unconfiguredOnus: unconf,
              blacklist: bl,
              onuIndex: [],
              sfps: [],
              interfaces: [],
              temperatures: [],
              fans: [],
              flowProfileNames: [],
              vlanProfileNames: []
            };
          } else {
            st.summary = {
              ...st.summary,
              unconfCollectedAt: nowIso,
              ponSummary: ponSummary.length > 0 ? ponSummary : st.summary.ponSummary,
              unconfiguredOnus: unconf,
              blacklist: bl
            };
            if (st.summary.collectedAt) {
              this.cache.setOltSummary(olt.id, st.summary);
            }
          }
          this.progressiveSync.unconfiguredLastAt = nowIso;
          this.onuTracker.observeUnconfAndBlacklist(olt, { unconfiguredOnus: unconf, blacklist: bl }, nowIso);
          if (st.summary.onuIndex?.length) {
            this.onuTracker.observeSummary(olt, st.summary, nowIso);
          }
          try {
            this.onuTracker.flushSync?.();
          } catch {}
          this._evaluateOverload(olt, st, { sshSuccess: true });
          this.emitState(true, { oltId: olt.id });
          return { ok: true, unconfLen: unconf.length, blLen: bl.length };
        },
        { background: !manual }
      );
      if (olt.id !== this._focusOltId) {
        this.sshPool.release(olt.id);
      }
      if (res?.ok) {
        refreshed++;
        unconfiguredTotal += res.unconfLen || 0;
        blacklistTotal += res.blLen || 0;
      }
    };

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length > 0 && !this.standby) {
          const olt = queue.shift();
          if (!olt) break;
          await runOlt(olt);
        }
      })
    );

    this.emitState(manual);
    return { ok: true, refreshed, unconfiguredTotal, blacklistTotal };
  }

  _scheduleSnmpTimer() {
    if (this.snmpTimer) {
      clearTimeout(this.snmpTimer);
      this.snmpTimer = null;
    }
    const profile = this._getProfileParams();
    const cfg = this.getConfig ? this.getConfig() : {};
    if (!profile.backgroundPolling || this.standby || cfg.snmpEnabled === false) return;
    const rawSec = cfg.snmpPollSec !== undefined ? Number(cfg.snmpPollSec) : 15;
    const effectiveSec = Math.max(profile.snmpSecFloor, Number.isFinite(rawSec) ? Math.min(600, rawSec) : 45);
    const intervalMs = effectiveSec * 1000;
    this.snmpTimer = setTimeout(async () => {
      if (this.standby) return;
      try {
        await this.runSnmpSweep({ walkOnus: true });
      } finally {
        if (!this.standby) {
          this._scheduleSnmpTimer();
        }
      }
    }, intervalMs);
  }

  async runSnmpSweep({ walkOnus = true } = {}) {
    if (this.standby) {
      return { ok: false, reason: 'Sessão em repouso.' };
    }
    const cfg = this.getConfig ? this.getConfig() : {};
    if (cfg.snmpEnabled === false) {
      return { ok: false, reason: 'SNMP desativado.' };
    }
    if (this._snmpInFlight) {
      return this._snmpInFlight;
    }
    this.isSnmpRunning = true;
    this._snmpInFlight = (async () => {
      try {
        const olts = this.getOlts();
        const targets = olts.filter((o) => {
          const community = this.resolveSnmpCommunity(o);
          if (!community) return false;
          const st = this.ensureState(o);
          return st.status !== 'offline' || st.pingOk !== false;
        });
        this.progressiveSync.snmpTotalCount = targets.length;
        if (targets.length === 0) {
          this.progressiveSync.snmpOkCount = 0;
          return { ok: true, polled: 0, snmpOkCount: 0 };
        }

        let okCount = 0;
        await Promise.all(
          targets.map(async (olt) => {
            const st = this.ensureState(olt);
            const community = this.resolveSnmpCommunity(olt);
            const snmpT0 = Date.now();
            const res = await this.snmpCollector.pollOlt(olt, community, { walkOnus });
            this._recordLatency('snmpPoll', res?.latencyMs ?? Date.now() - snmpT0);
            const nowIso = new Date().toISOString();
            if (res.ok) {
              okCount++;
              st.snmp = {
                ok: true,
                lastPollAt: nowIso,
                latencyMs: res.latencyMs,
                sysUpTimeStr: res.sysUpTimeStr,
                changedPorts: res.changedIfaces.length,
                error: null
              };
              if (res.changedIfaces.length > 0) {
                if (!this._snmpChangedPorts.has(olt.id)) this._snmpChangedPorts.set(olt.id, new Set());
                const set = this._snmpChangedPorts.get(olt.id);
                for (const iface of res.changedIfaces) {
                  set.add(iface);
                  this._enqueueChangedPortForRefresh(olt.id, iface);
                }
                this._scheduleGhostDrain();
              }
              if (st.summary) {
                if (res.cpuFiveSec !== null) {
                  const prevOneMin = st.summary.cpu?.oneMin ?? null;
                  st.summary.cpu = {
                    ...(st.summary.cpu || {}),
                    fiveSec: res.cpuFiveSec,
                    ...(res.cpuFiveSec < 50 && prevOneMin !== null && prevOneMin > 60
                      ? { oneMin: res.cpuFiveSec }
                      : {})
                  };
                }
                if (res.sysUpTimeStr) st.summary.uptime = res.sysUpTimeStr;
                if (res.memory) st.summary.memory = res.memory;
                if (Array.isArray(res.temperatures) && res.temperatures.length > 0) {
                  st.summary.temperatures = res.temperatures.map((t) => ({
                    sensor: t.sensor,
                    tempC: t.tempC,
                    status: 'OK'
                  }));
                }
                if (res.ponStats && Array.isArray(st.summary.ponSummary)) {
                  st.summary.ponSummary = st.summary.ponSummary.map((p) => {
                    const ps = res.ponStats[p.iface];
                    if (!ps) return p;
                    return { ...p, act: ps.act, ina: ps.ina, inv: ps.inv, tot: ps.tot };
                  });
                  this.onuTracker.observePonSummary(olt, st.summary.ponSummary, nowIso);
                  this.alarmManager?.evaluatePonSummary(olt, st.summary.ponSummary, nowIso, this.onuTracker.ponBaselines);
                  this.outageCorrelator?.evaluatePonSummary(olt, st.summary.ponSummary, this.onuTracker.ponBaselines, nowIso, {
                    source: 'snmp',
                    states: this.getStatesMap(),
                    requestSample: (o, iface) => this._autoSamplePonDrop(o, iface)
                  });
                }
              }
              this._evaluateOverload(olt, st, { freshCpu: res.cpuFiveSec !== null });
              let patchedPonDetails = false;
              if (Array.isArray(res.onuRows) && res.onuRows.length > 0) {
                this.onuTracker.observeSnmpPresence(olt, res.onuRows, nowIso);
                // Patch in-memory ponDetails status immediately (0 extra SSH!) so open PON tables & Ctrl+F stay live
                if (st.ponDetails) {
                  const byKey = new Map();
                  for (const row of res.onuRows) {
                    if (row?.serial && row?.status) {
                      byKey.set(String(row.serial).trim().toLowerCase(), {
                        iface: row.iface,
                        status: String(row.status).toUpperCase()
                      });
                    }
                  }
                  for (const [pIf, det] of Object.entries(st.ponDetails)) {
                    if (!det || !Array.isArray(det.onus)) continue;
                    let changedOnPon = false;
                    for (const u of det.onus) {
                      const hit = u?.serial ? byKey.get(String(u.serial).trim().toLowerCase()) : null;
                      if (hit && hit.status && (!hit.iface || hit.iface === pIf)) {
                        const curSt = String(u.status || '').toUpperCase();
                        if (!curSt.startsWith(hit.status)) {
                          u.status = hit.status;
                          changedOnPon = true;
                        }
                      }
                    }
                    if (changedOnPon) {
                      det.snmpStatusUpdatedAt = nowIso;
                      if (det.stats) {
                        let a = 0, ina = 0, inv = 0;
                        for (const u of det.onus) {
                          const s = String(u.status || '').toUpperCase();
                          if (/INACTIVE/.test(s)) ina++;
                          else if (/INVALID/.test(s)) inv++;
                          else if (/ACTIVE/.test(s)) a++;
                        }
                        det.stats.act = a;
                        det.stats.ina = ina;
                        det.stats.inv = inv;
                      }
                      patchedPonDetails = true;
                    }
                  }
                }
              }
              if (patchedPonDetails || res.changedIfaces.length > 0) {
                this.emitState(true, { oltId: olt.id, includePonDetails: patchedPonDetails });
              }
            } else {
              st.snmp = {
                ...(st.snmp || {}),
                ok: false,
                lastPollAt: nowIso,
                latencyMs: null,
                error: res.error || 'SNMP timeout'
              };
            }
          })
        );
        this.progressiveSync.snmpOkCount = okCount;
        for (const tOlt of targets) {
          this.emitState(false, { oltId: tOlt.id });
        }
        return { ok: true, polled: targets.length, snmpOkCount: okCount };
      } finally {
        this.isSnmpRunning = false;
        this._snmpInFlight = null;
      }
    })();
    return this._snmpInFlight;
  }

  async locateOnuAcrossOlts(query, onProgress = null, opts = {}) {
    const q = String(query || '').trim();
    const filterOltId = opts?.oltId ? String(opts.oltId).trim() : null;
    const actorCreds = opts?.actorCreds || null;
    if (!q) {
      return { ok: false, reason: 'Informe um serial ou identificador.', cards: [] };
    }
    const t0 = Date.now();
    const compactTok = q.replace(/[\s:.-]/g, '').toLowerCase();
    const isSerialToken =
      /^[a-z0-9_-]{6,24}$/i.test(compactTok) &&
      (/^(?:prks|fhtt|hwtt|ztes|alcl|nbel|tptg)/i.test(compactTok) ||
        /^[0-9a-f]{8,16}$/i.test(compactTok) ||
        /^[a-z]{4}[0-9a-f]{4,12}$/i.test(compactTok));

    const olts = this.getOlts().filter((o) => {
      if (filterOltId && o.id !== filterOltId) return false;
      const creds = this._resolveReadCreds(o, actorCreds);
      const st = this.ensureState(o);
      if (!creds.username || !creds.password) return false;
      if (st.status === 'offline' && st.sshPortOpen === false) return false;
      return true;
    });

    const total = olts.length;
    let done = 0;
    const queue = [...olts];
    const maxConc = this.role === 'backup' ? 1 : 4;
    const workerCount = Math.max(1, Math.min(maxConc, queue.length));

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length > 0) {
          const olt = queue.shift();
          if (!olt) break;
          let foundHere = false;
          try {
            const creds = this._resolveReadCreds(olt, actorCreds);
            await this._runWithLock(
              olt,
              async (st) => {
                const cmds = isSerialToken
                  ? [`show gpon onu ${compactTok} summary`, 'show gpon onu unconfigured', 'show gpon blacklist']
                  : ['show gpon onu', 'show gpon onu unconfigured', 'show gpon blacklist'];
                const { byCommand } = await this.sshPool.execCommands(olt, creds, cmds, {
                  readOnly: true,
                  priority: 'user',
                  perCommandTimeoutMs: 12000,
                  interCommandDelayMs: 50
                });
                const nowIso = new Date().toISOString();
                const unconf = parseUnconfiguredOnus(byCommand['show gpon onu unconfigured'] || '');
                const bl = parseBlacklist(byCommand['show gpon blacklist'] || '');
                this.onuTracker.observeUnconfAndBlacklist(olt, { unconfiguredOnus: unconf, blacklist: bl }, nowIso);

                if (!st.summary) {
                  st.summary = {
                    ponSummary: [],
                    onuIndex: [],
                    unconfiguredOnus: unconf,
                    blacklist: bl,
                    collectedAt: nowIso,
                    unconfCollectedAt: nowIso
                  };
                } else {
                  st.summary.unconfiguredOnus = unconf;
                  st.summary.blacklist = bl;
                  st.summary.unconfCollectedAt = nowIso;
                }

                if (isSerialToken) {
                  const rawSum = byCommand[`show gpon onu ${compactTok} summary`] || '';
                  if (rawSum && !/%\s*(?:Unknown command|Invalid input|There is no|No ONU)|not found/i.test(rawSum)) {
                    const parsedDiag = parseOnuDiagnostic({ summaryText: rawSum }).summary;
                    if (parsedDiag.serial) {
                      foundHere = true;
                      let macs = [];
                      if (parsedDiag.iface && /^gpon\d+\/\d+$/i.test(parsedDiag.iface)) {
                        try {
                          const { byCommand: macRes } = await this.sshPool.execCommands(
                            olt,
                            creds,
                            [`show interface ${parsedDiag.iface} onu mac`],
                            { readOnly: true, priority: 'user', perCommandTimeoutMs: 10000 }
                          );
                          macs = parsePortOnuMacs(macRes[`show interface ${parsedDiag.iface} onu mac`] || '').filter(
                            (m) => m.serial.toLowerCase() === parsedDiag.serial.toLowerCase()
                          );
                        } catch {}
                      }
                      this.onuTracker._upsertOnuRecord(
                        olt,
                        parsedDiag.iface,
                        { ...parsedDiag, macs },
                        nowIso,
                        true
                      );
                      this.onuTracker.scheduleSave();
                      if (Array.isArray(st.summary.onuIndex)) {
                        const sKey = parsedDiag.serial.toLowerCase();
                        const idxPos = st.summary.onuIndex.findIndex((x) => String(x.serial || '').toLowerCase() === sKey);
                        const idxRec = {
                          onuIndex: parsedDiag.onuIndex ?? null,
                          iface: parsedDiag.iface || '',
                          serial: parsedDiag.serial,
                          alias: parsedDiag.alias || '',
                          iphost: parsedDiag.iphost || '',
                          iphostCidr: parsedDiag.iphostCidr || '',
                          iphostGw: parsedDiag.iphostGw || '',
                          wanMac: parsedDiag.wanMac || '',
                          flowProfile: '',
                          vlanProfiles: {},
                          ethernetProfiles: {}
                        };
                        if (idxPos >= 0) {
                          st.summary.onuIndex[idxPos] = { ...st.summary.onuIndex[idxPos], ...idxRec };
                        } else {
                          st.summary.onuIndex.push(idxRec);
                        }
                      }
                      if (parsedDiag.iface && st.ponDetails?.[parsedDiag.iface]?.onus) {
                        const det = st.ponDetails[parsedDiag.iface];
                        const idx = det.onus.findIndex(
                          (x) => x.serial.toLowerCase() === parsedDiag.serial.toLowerCase()
                        );
                        if (idx >= 0) {
                          det.onus[idx] = {
                            ...det.onus[idx],
                            status: parsedDiag.status || det.onus[idx].status,
                            powerLevelDbm: parsedDiag.powerLevelDbm ?? det.onus[idx].powerLevelDbm,
                            rssiDbm: parsedDiag.rssiDbm ?? det.onus[idx].rssiDbm,
                            alias: parsedDiag.alias || det.onus[idx].alias,
                            macs: macs.length > 0 ? macs : det.onus[idx].macs
                          };
                        }
                      }
                    }
                  }
                  if (
                    unconf.some((u) => u.serial.toLowerCase() === compactTok) ||
                    bl.some((b) => b.serial.toLowerCase() === compactTok)
                  ) {
                    foundHere = true;
                  }
                } else {
                  const onuIndex = parseOnuConfigs(byCommand['show gpon onu'] || '');
                  if (onuIndex.length > 0) {
                    if (st.summary) st.summary.onuIndex = onuIndex;
                    this.onuTracker.observeSummary(olt, { onuIndex, unconfiguredOnus: unconf, blacklist: bl }, nowIso);
                    const ql = q.toLowerCase();
                    if (
                      onuIndex.some(
                        (u) => u.serial.toLowerCase().includes(ql) || (u.alias || '').toLowerCase().includes(ql)
                      ) ||
                      unconf.some((u) => u.serial.toLowerCase().includes(ql)) ||
                      bl.some((b) => b.serial.toLowerCase().includes(ql))
                    ) {
                      foundHere = true;
                    }
                  }
                }
              },
              { background: false, preserveFocus: true }
            );
          } catch {
          } finally {
            this.sshPool.release(olt.id);
            done++;
            if (onProgress) {
              onProgress({ done, total, oltId: olt.id, oltName: olt.name, foundHere });
            }
          }
        }
      })
    );

    const searchRes = this.onuTracker.search(q, {
      olts: this.getOlts(),
      states: Object.fromEntries(this.stateByOlt),
      limit: 40
    });
    this.emitState(true);
    return {
      ok: true,
      elapsedMs: Date.now() - t0,
      searchedOlts: total,
      ...searchRes
    };
  }

  setFocusedPort(oltId, iface, active = true, actorCreds = null) {
    if (!oltId || !iface || !/^gpon\d+\/\d+$/i.test(iface)) return;
    const key = `${oltId}::${iface}`;
    if (!active) {
      this._focusedPorts.delete(key);
      return;
    }
    const prev = this._focusedPorts.get(key);
    this._focusedPorts.set(key, {
      oltId,
      iface,
      actorCreds: actorCreds?.username && actorCreds?.password ? actorCreds : prev?.actorCreds || null,
      expiresAt: Date.now() + 45000
    });
  }

  _startFocusTimer() {
    if (this.focusPortTimer) {
      clearInterval(this.focusPortTimer);
      this.focusPortTimer = null;
    }
    if (!this._getProfileParams().backgroundPolling) return;
    this.focusPortTimer = setInterval(() => void this._runFocusedPortTick(), 12000);
  }

  async _runFocusedPortTick() {
    const profile = this._getProfileParams();
    if (!profile.backgroundPolling || this.standby || this._isGlobalInteractionActive()) return;
    const now = Date.now();
    for (const [k, rec] of this._focusedPorts.entries()) {
      if (!rec || now > rec.expiresAt) {
        this._focusedPorts.delete(k);
      }
    }
    if (this._focusedPorts.size === 0) return;

    const minAge = profile.focusedPortMinAgeMs || 25000;
    const olts = this.getOlts();
    let best = null;
    for (const rec of this._focusedPorts.values()) {
      const olt = olts.find((o) => o.id === rec.oltId);
      if (!olt) continue;
      const st = this.ensureState(olt);
      if (
        st.status === 'offline' ||
        this.activeSshLocks.has(olt.id) ||
        this._isInteractionActive(olt.id) ||
        this._isOverloadProtected(olt)
      ) {
        continue;
      }
      const creds = this._resolveReadCreds(olt, rec.actorCreds || null);
      if (!creds?.username || !creds?.password) continue;
      const det = st.ponDetails?.[rec.iface];
      const ts = det?.collectedAt ? Date.parse(det.collectedAt) : 0;
      const age = Number.isNaN(ts) ? Infinity : now - ts;
      if (age >= minAge && (!best || age > best.age)) {
        best = { olt, iface: rec.iface, age, actorCreds: rec.actorCreds || null };
      }
    }
    if (!best) return;
    await this.collectPonPort(best.olt, best.iface, {
      background: true,
      force: true,
      silent: true,
      actorCreds: best.actorCreds
    });
  }

  start() {
    this.stop();
    this.standby = false;
    this.standbySince = null;
    const cfg = this.getConfig();
    this.applyConfig(cfg);
    const profile = this._getProfileParams();
    if (!profile.backgroundPolling) {
      this.addTaskLog(
        'info',
        'ParksNM',
        'Backup',
        'Modo Backup (Sob Demanda) ativo — zero coleta automática. Consulte 1 OLT ou 1 porta PON por vez.'
      );
      this.emitState(true);
      return;
    }
    const rawPingSec = cfg.pingIntervalSec !== undefined ? cfg.pingIntervalSec : cfg.poller?.pingIntervalSec;
    const pingMs = Math.max(profile.pingMinSec, rawPingSec || 30) * 1000;
    this.addTaskLog(
      'info',
      'ParksNM',
      'localhost',
      `Monitoramento (${this.role.toUpperCase()}): Ping (${Math.round(pingMs / 1000)}s), SNMP, detector de sobrecarga e atualização automática iniciados.`
    );
    this.runPingSweep().then(() => {
      if (!this.standby) {
        this.runSnmpSweep({ walkOnus: true });
        this.startProgressiveLoad(false);
      }
    });
    this.pingTimer = setInterval(() => this.runPingSweep(), pingMs);
    this._startFocusTimer();
    if (this.role === 'server') {
      this._startCauseAndDeepErrorWorkers();
    }
  }

  _enqueueCauseProbe(oltId, iface, serial) {
    if (!oltId || !serial || this.role === 'backup') return;
    const key = `${oltId}:${String(serial).toLowerCase()}`;
    if (this._causeProbeQueue.size < 80 && !this._causeProbeQueue.has(key)) {
      this._causeProbeQueue.set(key, { oltId, iface: iface || '', serial: String(serial).trim(), queuedAt: Date.now() });
    }
  }

  _startCauseAndDeepErrorWorkers() {
    if (this._causeProbeTimer) clearInterval(this._causeProbeTimer);
    if (this._deepErrorTimer) clearInterval(this._deepErrorTimer);

    // Layer 2: Automatic real drop cause probe (max 4 serials / OLT every 15s)
    this._causeProbeTimer = setInterval(async () => {
      if (this.standby || this._causeProbeQueue.size === 0) return;
      const byOlt = new Map();
      for (const [k, item] of this._causeProbeQueue.entries()) {
        if (!byOlt.has(item.oltId)) byOlt.set(item.oltId, []);
        if (byOlt.get(item.oltId).length < 4) {
          byOlt.get(item.oltId).push({ k, ...item });
        }
      }
      for (const [oltId, items] of byOlt.entries()) {
        const olt = this.getOlts().find((o) => o.id === oltId);
        if (!olt) {
          items.forEach((it) => this._causeProbeQueue.delete(it.k));
          continue;
        }
        const st = this.stateByOlt.get(oltId);
        if (!st || st.sshBusy || this._isOverloadProtected(olt) || (this._userDemandByOlt.get(oltId) || 0) > 0) continue;
        items.forEach((it) => this._causeProbeQueue.delete(it.k));
        try {
          const out = await this.sampleDropCausesReadOnly(olt, items.map((i) => i.serial), { iface: items[0].iface });
          const sql = this._getSqlite();
          if (out?.ok && out.causesBySerial && sql?.available) {
            for (const [ser, reason] of Object.entries(out.causesBySerial)) {
              if (reason && !/^(none|unknown)$/i.test(String(reason))) {
                sql.updateOnuDeepMetadata?.({ serial: ser, lastDropReason: String(reason) });
                this.outageCorrelator?.setDropReason?.(ser, String(reason));
              }
            }
          }
        } catch {}
      }
    }, 15000);
    if (typeof this._causeProbeTimer.unref === 'function') this._causeProbeTimer.unref();

    // Layer 3: Slow rotating deep error & metadata worker (1 ONU / 12s on idle OLT)
    this._deepErrorTimer = setInterval(async () => {
      if (this.standby) return;
      const olts = this.getOlts();
      if (olts.length === 0) return;
      const sql = this._getSqlite();
      if (!sql?.available || !sql.db) return;

      const olt = olts[this._deepCursor % olts.length];
      this._deepCursor = (this._deepCursor + 1) % 100000;
      const st = this.stateByOlt.get(olt.id);
      const cpu = st?.summary?.cpu?.fiveSec ?? 0;
      if (!st || st.status === 'offline' || st.sshBusy || this._isOverloadProtected(olt) || cpu >= 60 || (this._userDemandByOlt.get(olt.id) || 0) > 0) {
        return;
      }

      const cut2h = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
      const cut4h = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
      const cut24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      let pick = null;
      try {
        pick = sql.db.prepare(`
          SELECT i.serial, i.gpon_iface
          FROM onu_inventory i
          LEFT JOIN onu_flaps f ON f.serial_key = i.serial_key
          WHERE i.olt_id = ? AND upper(i.status) LIKE '%ACTIVE%' AND (
            (COALESCE(f.flaps_24h, 0) > 0 AND (i.last_deep_check_at IS NULL OR i.last_deep_check_at < ?))
            OR (i.rx_dbm IS NOT NULL AND i.rx_dbm <= -25.0 AND (i.last_deep_check_at IS NULL OR i.last_deep_check_at < ?))
            OR i.model = ''
            OR i.last_deep_check_at IS NULL
            OR i.last_deep_check_at < ?
          )
          ORDER BY
            CASE
              WHEN COALESCE(f.flaps_24h, 0) > 0 THEN 1
              WHEN i.rx_dbm IS NOT NULL AND i.rx_dbm <= -25.0 THEN 2
              WHEN i.model = '' OR i.last_deep_check_at IS NULL THEN 3
              ELSE 4
            END,
            COALESCE(i.last_deep_check_at, '1970-01-01') ASC
          LIMIT 1
        `).get(olt.id, cut2h, cut4h, cut24h);
      } catch {}
      if (!pick?.serial) return;

      const creds = this._resolveReadCreds(olt);
      if (!creds?.username || !creds?.password) return;
      try {
        const res = await this.sshPool.execCommands(
          olt,
          creds,
          [`show gpon onu ${pick.serial} summary`, `show gpon onu ${pick.serial} performance`],
          { readOnly: true, background: true, priority: 'background', perCommandTimeoutMs: 14000, interCommandDelayMs: 100 }
        );
        const { parseOnuDiagnostic } = require('./parksCli');
        const diag = parseOnuDiagnostic({
          summaryText: res.byCommand[`show gpon onu ${pick.serial} summary`] || '',
          perfText: res.byCommand[`show gpon onu ${pick.serial} performance`] || ''
        });
        const counters = diag?.performance?.counters || [];
        const getNum = (re) => {
          const hit = counters.find((c) => re.test(String(c.name || '').trim()));
          const v = hit ? Number(String(hit.value || '').replace(/[^\d.-]/g, '')) : 0;
          return Number.isFinite(v) ? v : 0;
        };
        const nowIso = new Date().toISOString();
        sql.recordOnuErrorSample?.({
          serial: pick.serial,
          oltId: olt.id,
          iface: pick.gpon_iface,
          bip8Errors: getNum(/^bip8\s+errors$/i),
          fecCorrected: getNum(/^fec\s+bytes\s+corrected$/i),
          fecUncorrected: getNum(/^fec\s+codewords\s+uncorrected$/i),
          ploamCrc: getNum(/^rx\s+ploams\s+with\s+crc\s+error$/i),
          omciCrc: getNum(/^rx\s+omci\s+packets\s+with\s+crc\s+error$/i),
          sampleReason: 'bg_worker',
          sampledAt: nowIso
        });
        sql.updateOnuDeepMetadata?.({
          serial: pick.serial,
          model: diag?.summary?.model || '',
          firmwareVersion: diag?.summary?.firmwareVersion || '',
          distanceM: diag?.summary?.distanceM ?? null,
          lastDeepCheckAt: nowIso
        });
      } catch {
      } finally {
        this.sshPool.release(olt.id);
      }
    }, 12000);
    if (typeof this._deepErrorTimer.unref === 'function') this._deepErrorTimer.unref();
  }

  enterStandby(reason = 'Inatividade') {
    this.standby = true;
    this.standbySince = new Date().toISOString();
    this._syncCancel = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this._causeProbeTimer) {
      clearInterval(this._causeProbeTimer);
      this._causeProbeTimer = null;
    }
    if (this._deepErrorTimer) {
      clearInterval(this._deepErrorTimer);
      this._deepErrorTimer = null;
    }
    if (this.focusPortTimer) {
      clearInterval(this.focusPortTimer);
      this.focusPortTimer = null;
    }
    if (this.autoRefreshTimer) {
      clearTimeout(this.autoRefreshTimer);
      this.autoRefreshTimer = null;
    }
    if (this.unconfTimer) {
      clearTimeout(this.unconfTimer);
      this.unconfTimer = null;
    }
    if (this.snmpTimer) {
      clearTimeout(this.snmpTimer);
      this.snmpTimer = null;
    }
    if (this._emitTimer) {
      clearTimeout(this._emitTimer);
      this._emitTimer = null;
    }
    this._interactions.clear();
    this._yieldRequested.clear();
    this.progressiveSync.interactionPaused = false;
    this.progressiveSync.active = false;
    this.progressiveSync.paused = false;
    this.progressiveSync.phase = 'idle';
    this.progressiveSync.etaSec = null;
    this.progressiveSync.nextAutoRefreshAt = null;
    this.progressiveSync.currentOltName = null;
    this.progressiveSync.currentIface = null;
    this.cache.flushSync();
    this.onuTracker.flushSync();
    this.sshPool.closeAll();
    this.addTaskLog('info', 'ParksNM', 'Repouso', `Sessão em repouso (${reason}) — pulls pausados e conexões SSH encerradas.`);
    this.emitState(true);
    return { ok: true, standby: true };
  }

  resumeFromStandby() {
    if (!this.standby) {
      return { ok: true, standby: false };
    }
    this.standby = false;
    this.standbySince = null;
    this.addTaskLog('ok', 'ParksNM', 'Sessão', 'Sessão reconectada — retomando monitoramento e atualização automática.');
    this.start();
    return { ok: true, standby: false };
  }

  async _waitIfPausedOrUserBusy(oltId) {
    // Pausa só enquanto o usuário usa ESTA OLT (ou em interação/pausa); as demais seguem carregando.
    while (
      !this._syncCancel &&
      !this.standby &&
      (this.progressiveSync.paused ||
        this._isInteractionActive(oltId) ||
        (oltId && (this._userDemandByOlt.get(oltId) || 0) > 0))
    ) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // Cooldown adaptativo por carga da OLT e perfil (Server vs Admin vs Backup)
  _cooldownFor(olt) {
    const st = this.ensureState(olt);
    const cpu = Math.max(st.summary?.cpu?.fiveSec ?? 0, st.summary?.cpu?.oneMin ?? 0);
    let base = 550;
    if (cpu > 60) base = 2200;
    else if (cpu >= 40 || st.overload?.state === 'warn') base = 1200;
    const mult = this._getProfileParams().cooldownMultiplier || 1.0;
    return Math.round(base * mult);
  }

  // Plano inteligente de portas: sem cache > contadores/SNMP mudaram > cache vencido (críticas vencem antes).
  _planPortRefresh(olt, force) {
    const st = this.ensureState(olt);
    const now = Date.now();
    const snmpSet = this._snmpChangedPorts.get(olt.id);
    const snmpFresh = Boolean(
      st.snmp?.ok === true && st.snmp.lastPollAt && now - Date.parse(st.snmp.lastPollAt) < 120000
    );
    const items = [];
    for (const p of (st.summary?.ponSummary || [])) {
      const ex = st.ponDetails?.[p.iface];
      if (p.tot <= 0) {
        // Also refresh stale empty-now PON details older than 25min so ghost caches don't linger for days
        if (ex) {
          const exAge = ex.collectedAt ? now - Date.parse(ex.collectedAt) : Infinity;
          if (Number.isNaN(exAge) || exAge >= 25 * 60 * 1000) {
            items.push({ iface: p.iface, priority: 2, age: exAge });
          }
        }
        continue;
      }
      const ts = ex?.collectedAt ? Date.parse(ex.collectedAt) : NaN;
      const age = Number.isNaN(ts) ? Infinity : now - ts;
      const hasCritical = (ex?.stats?.criticalRx || 0) > 0;
      const changed = ex?.stats
        ? ex.stats.act !== p.act || ex.stats.ina !== p.ina || ex.stats.inv !== p.inv
        : true;
      const snmpChanged = Boolean(snmpSet && snmpSet.has(p.iface));
      const maxAge = hasCritical ? 15 * 60 * 1000 : snmpFresh ? 25 * 60 * 1000 : 20 * 60 * 1000;

      let priority = null;
      if (!ex) priority = 0;
      else if (changed || snmpChanged) priority = 1;
      else if (age >= maxAge) priority = 2;
      else if (force && age >= 3 * 60 * 1000) priority = 3;
      if (priority !== null) items.push({ iface: p.iface, priority, age });
    }
    items.sort((a, b) => a.priority - b.priority || b.age - a.age);
    return items.map((i) => i.iface);
  }

  async startProgressiveLoad(force = false, opts = {}) {
    const profile = this._getProfileParams();
    if (!profile.backgroundPolling) return;
    if (this.standby) {
      if (force && opts?.actorCreds) {
        this.standby = false;
        this.standbySince = null;
      } else {
        return;
      }
    }
    if (force && opts?.actorCreds) {
      this._syncCancel = false;
    }
    if (this.progressiveSync.active) {
      if (!this._syncCancel) return;
      for (let i = 0; i < 50 && this.progressiveSync.active; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (this.progressiveSync.active || this.standby) return;
    }

    const periodic = Boolean(opts && opts.periodic);
    const actorCreds = !periodic && opts?.actorCreds ? opts.actorCreds : null;
    const cfg = this.getConfig ? this.getConfig() : {};
    const rawAutoMin = cfg.autoRefreshMin !== undefined ? cfg.autoRefreshMin : cfg.poller?.autoRefreshMin;
    const autoMin = rawAutoMin !== undefined ? Number(rawAutoMin) : 5;
    const summaryMaxAgeMs = periodic ? Math.max(2, autoMin - 1) * 60 * 1000 : 10 * 60 * 1000;
    const profileMaxAgeMs = 6 * 60 * 60 * 1000;

    const candidates = this.getOlts().filter((o) => {
      const creds = this._resolveReadCreds(o, actorCreds);
      const st = this.ensureState(o);
      if (!creds.username || !creds.password) return false;
      if (st.status === 'offline' && st.sshPortOpen === false) return false;
      return true;
    });

    if (!force) {
      for (const o of candidates) {
        this._hydrateFromShared(o);
      }
    }

    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };
    const cold = shuffle(candidates.filter((o) => !this.ensureState(o).summary));
    const warm = shuffle(candidates.filter((o) => Boolean(this.ensureState(o).summary)));
    const all = [...cold, ...warm];

    if (all.length === 0) {
      this.progressiveSync = {
        ...this.progressiveSync,
        active: false,
        paused: false,
        phase: 'idle',
        currentOltName: null,
        currentIface: null,
        doneCount: 0,
        totalCount: 0,
        percent: 0,
        etaSec: 0
      };
      if (!actorCreds && !this._loggedMissingServerAccount && this.getOlts().length > 0) {
        this._loggedMissingServerAccount = true;
        this.addTaskLog(
          'info',
          'ParksNM',
          'Servidor',
          'Conta SSH dedicada do servidor em branco — coleta automática SSH aguardando cadastro. Ping/SNMP e consultas sob demanda com sua sessão SSH seguem ativos.'
        );
      }
      this.emitState();
      return;
    }

    const progress = new Map();
    const activeLabels = new Map();
    const stage1Done = new Set();
    const stage2Done = new Set();
    const portsPlanByOlt = new Map();
    const estPortsLeftByOlt = new Map();
    for (const o of all) {
      const st = this.ensureState(o);
      const actCount = st.summary ? (st.summary.ponSummary || []).filter((p) => p.tot > 0).length : 8;
      estPortsLeftByOlt.set(o.id, actCount);
    }

    const maxWorkers = periodic ? profile.periodicWorkers : profile.initialWorkers;
    if (maxWorkers <= 0) return;
    const summaryWorkerCount = Math.max(1, Math.min(maxWorkers, all.length));
    const portWorkerCountDefault = Math.max(1, Math.min(maxWorkers, all.length));

    this._syncCancel = false;
    this.progressiveSync = {
      ...this.progressiveSync,
      active: true,
      paused: false,
      interactionPaused: this._isGlobalInteractionActive(),
      phase: 'summaries',
      sharedCacheActive: this.cache.isSharedActive(),
      currentOltName: null,
      currentIface: null,
      doneCount: 0,
      totalCount: Math.max(1, all.length),
      percent: 0,
      etaSec: all.length ? Math.max(1, Math.round((all.length * this._emaSummaryMs) / 1000 / summaryWorkerCount)) : 0,
      startedAt: new Date().toISOString(),
      portsDone: 0,
      portsTotal: 0,
      protectedCount: this._updateProtectedCount()
    };
    this.emitState();

    const computeEtaSec = (phase, portWorkers) => {
      let remSummaries = 0;
      let remPorts = 0;
      for (const o of all) {
        if (this._isOverloadProtected(o)) continue;
        if (!stage1Done.has(o.id)) {
          const st = this.ensureState(o);
          const sumTs = st.summary?.collectedAt ? Date.parse(st.summary.collectedAt) : NaN;
          if (force || Number.isNaN(sumTs) || Date.now() - sumTs >= summaryMaxAgeMs) {
            remSummaries++;
          }
        }
        if (!stage2Done.has(o.id)) {
          remPorts += estPortsLeftByOlt.get(o.id) || 0;
        }
      }
      const sumMs = phase === 'summaries' ? (remSummaries * this._emaSummaryMs) / Math.max(1, summaryWorkerCount) : 0;
      const portMs = (remPorts * this._emaPortMs) / Math.max(1, portWorkers);
      const totalMs = sumMs + portMs;
      return totalMs > 0 ? Math.max(1, Math.round(totalMs / 1000)) : 0;
    };

    const publish = (phase, portWorkers = portWorkerCountDefault) => {
      let sum = 0;
      let done = 0;
      for (const o of all) {
        const v = progress.get(o.id) || 0;
        sum += v;
        if (v >= 1) done++;
      }
      const labels = [...activeLabels.values()];
      const activePhase = phase || this.progressiveSync.phase;
      this.progressiveSync.phase = activePhase;
      this.progressiveSync.interactionPaused = this._isGlobalInteractionActive();
      this.progressiveSync.percent = all.length ? Math.round((sum / all.length) * 100) : 100;
      this.progressiveSync.doneCount = done;
      this.progressiveSync.etaSec = computeEtaSec(activePhase, portWorkers);
      this.progressiveSync.protectedCount = this._updateProtectedCount();
      if (labels.length === 0) {
        this.progressiveSync.currentOltName = null;
        this.progressiveSync.currentIface = null;
      } else if (labels.length === 1) {
        this.progressiveSync.currentOltName = labels[0].name;
        this.progressiveSync.currentIface = labels[0].iface;
      } else {
        this.progressiveSync.currentOltName = `${labels[0].name} +${labels.length - 1}`;
        this.progressiveSync.currentIface = null;
      }
      this.emitState();
    };

    const nextFrom = (queue) => {
      if (queue.length === 0) return null;
      const allowFocus =
        this._focusOltId &&
        !(periodic && (this._isInteractionActive(this._focusOltId) || (this._userDemandByOlt.get(this._focusOltId) || 0) > 0));
      const fi = allowFocus ? queue.findIndex((o) => o.id === this._focusOltId) : -1;
      return queue.splice(fi >= 0 ? fi : 0, 1)[0];
    };

    // Etapa 1 (0% -> 40%): Resumos + índice GPON em paralelo controlado (max 2 workers para preservar VTY)
    const stage1Queue = [...all];
    const yieldCountStage1 = new Map();
    const retryCountStage1 = new Map();
    const runStage1Olt = async (olt) => {
      const st = this.ensureState(olt);
      if (this._isOverloadProtected(olt)) {
        stage1Done.add(olt.id);
        estPortsLeftByOlt.set(olt.id, 0);
        progress.set(olt.id, 0.4);
        return 'done';
      }

      if (!force && periodic && this._isInteractionActive(olt.id)) {
        return 'yielded';
      }

      activeLabels.set(olt.id, { name: olt.name, iface: null });
      if (!progress.has(olt.id)) progress.set(olt.id, 0);
      publish('summaries');

      try {
        await this._waitIfPausedOrUserBusy(olt.id);
        if (this._syncCancel || this.standby || this._isOverloadProtected(olt)) return 'done';

        if (!force) {
          this._hydrateFromShared(olt);
        }

        const sumTs = st.summary?.collectedAt ? Date.parse(st.summary.collectedAt) : NaN;
        const needSummary = force || Number.isNaN(sumTs) || Date.now() - sumTs >= summaryMaxAgeMs;
        if (needSummary) {
          const profTs = st.summary?.profilesCollectedAt ? Date.parse(st.summary.profilesCollectedAt) : NaN;
          const idxTs = st.summary?.onuIndexCollectedAt
            ? Date.parse(st.summary.onuIndexCollectedAt)
            : sumTs;
          const useSubtle =
            periodic &&
            !force &&
            Boolean(st.summary?.onuIndex?.length > 0 && st.summary?.profilesCollectedAt) &&
            !Number.isNaN(idxTs) &&
            Date.now() - idxTs < 30 * 60 * 1000;
          const needFull = !periodic && (force || Number.isNaN(profTs) || Date.now() - profTs >= profileMaxAgeMs);
          const sRes = await this.collectOltSummary(olt, {
            background: true,
            subtle: useSubtle,
            light: !needFull && !useSubtle,
            ...(actorCreds ? { actorCreds } : {})
          });
          if (sRes?.yielded) {
            activeLabels.delete(olt.id);
            return 'yielded';
          }
          if (sRes && !sRes.ok && !st.summary && !this._isOverloadProtected(olt)) {
            activeLabels.delete(olt.id);
            return 'retry';
          }
        }

        const plannedCount = this._isOverloadProtected(olt) ? 0 : this._planPortRefresh(olt, force).length;
        estPortsLeftByOlt.set(olt.id, plannedCount);
        stage1Done.add(olt.id);
        progress.set(olt.id, 0.4);
        activeLabels.delete(olt.id);
        publish('summaries');
        return 'done';
      } finally {
        this.sshPool.release(olt.id);
      }
    };

    const startupBaseJitter = force || periodic ? 0 : Math.floor(Math.random() * 1200);
    await Promise.all(
      Array.from({ length: summaryWorkerCount }, async (_v, idx) => {
        const delayMs = startupBaseJitter + idx * 180;
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        while (!this._syncCancel && !this.standby) {
          const olt = nextFrom(stage1Queue);
          if (!olt) break;
          try {
            const outcome = await runStage1Olt(olt);
            if (outcome === 'yielded') {
              const cnt = (yieldCountStage1.get(olt.id) || 0) + 1;
              yieldCountStage1.set(olt.id, cnt);
              if (cnt < 3 && !this._syncCancel && !this.standby) {
                stage1Queue.push(olt);
                await new Promise((r) => setTimeout(r, 400));
              } else {
                stage1Done.add(olt.id);
                progress.set(olt.id, 0.4);
                activeLabels.delete(olt.id);
              }
            } else if (outcome === 'retry') {
              const tries = (retryCountStage1.get(olt.id) || 0) + 1;
              retryCountStage1.set(olt.id, tries);
              if (tries <= 2 && !this._syncCancel && !this.standby && !this._isOverloadProtected(olt)) {
                const backoff = 2500 + Math.floor(Math.random() * 2500);
                await new Promise((r) => setTimeout(r, backoff));
                stage1Queue.push(olt);
              } else {
                stage1Done.add(olt.id);
                progress.set(olt.id, 0.4);
                activeLabels.delete(olt.id);
              }
            }
          } catch {
            stage1Done.add(olt.id);
            progress.set(olt.id, 0.4);
            activeLabels.delete(olt.id);
          }
        }
      })
    );

    // Etapa 2 (40% -> 100%): Sinais ópticos e MACs em workers paralelos (LPT por qtd de portas, <= 1 VTY/OLT)
    if (!this._syncCancel && !this.standby) {
      let portsTotal = 0;
      for (const o of all) {
        if (this._isOverloadProtected(o)) {
          portsPlanByOlt.set(o.id, []);
          estPortsLeftByOlt.set(o.id, 0);
          continue;
        }
        const plan = this._planPortRefresh(o, force);
        portsPlanByOlt.set(o.id, plan);
        estPortsLeftByOlt.set(o.id, plan.length);
        portsTotal += plan.length;
      }
      this.progressiveSync.portsTotal = portsTotal;
      this.progressiveSync.portsDone = 0;

      // Longest Processing Time (LPT): OLTs com mais PONs iniciam primeiro para eliminar cauda e concluir <= 60s
      const tie = new Map(all.map((o) => [o.id, Math.random()]));
      const stage2Queue = [...all].sort((a, b) => {
        const diff = (portsPlanByOlt.get(b.id)?.length || 0) - (portsPlanByOlt.get(a.id)?.length || 0);
        return diff !== 0 ? diff : (tie.get(a.id) || 0) - (tie.get(b.id) || 0);
      });

      const activePortOlts = stage2Queue.filter((o) => (portsPlanByOlt.get(o.id)?.length || 0) > 0).length;
      const portWorkers = Math.max(1, Math.min(maxWorkers, activePortOlts));
      publish('ports', portWorkers);

      const yieldCountStage2 = new Map();
      const runStage2Olt = async (olt) => {
        try {
          if (!force && periodic && this._isInteractionActive(olt.id)) {
            return 'yielded';
          }
          await this._waitIfPausedOrUserBusy(olt.id);
          if (this._syncCancel || this.standby) return 'done';

          if (!force) {
            this._hydrateFromShared(olt);
          }

          if (this._isOverloadProtected(olt)) {
            estPortsLeftByOlt.set(olt.id, 0);
            stage2Done.add(olt.id);
            progress.set(olt.id, 1);
            activeLabels.delete(olt.id);
            publish('ports', portWorkers);
            return 'done';
          }

          const ports = this._planPortRefresh(olt, force);
          estPortsLeftByOlt.set(olt.id, ports.length);
          if (ports.length === 0) {
            stage2Done.add(olt.id);
            progress.set(olt.id, 1);
            activeLabels.delete(olt.id);
            publish('ports', portWorkers);
            return 'done';
          }

          let yielded = false;
          for (let i = 0; i < ports.length; i++) {
            if (this._syncCancel || this.standby || this._isOverloadProtected(olt)) break;
            if (!force && periodic && this._isInteractionActive(olt.id)) {
              yielded = true;
              break;
            }
            await this._waitIfPausedOrUserBusy(olt.id);
            if (this._syncCancel || this.standby || this._isOverloadProtected(olt)) break;

            activeLabels.set(olt.id, { name: olt.name, iface: ports[i] });
            publish('ports', portWorkers);
            const res = await this.collectPonPort(olt, ports[i], {
              background: true,
              allowCached: !force,
              ...(actorCreds ? { actorCreds } : {})
            });
            if (res?.yielded) {
              yielded = true;
              break;
            }

            estPortsLeftByOlt.set(olt.id, Math.max(0, ports.length - (i + 1)));
            if (!res?.fromCache) {
              this.progressiveSync.portsDone = Math.min(
                this.progressiveSync.portsTotal,
                (this.progressiveSync.portsDone || 0) + 1
              );
            }
            progress.set(olt.id, 0.4 + (0.6 * (i + 1)) / ports.length);
            publish('ports', portWorkers);
            if (i < ports.length - 1 && !this._syncCancel && !this.standby && !res?.fromCache) {
              const baseCd = this._cooldownFor(olt);
              await new Promise((r) => setTimeout(r, periodic ? baseCd * 2 : baseCd));
            }
          }
          if (yielded) {
            activeLabels.delete(olt.id);
            return 'yielded';
          }
          estPortsLeftByOlt.set(olt.id, 0);
          stage2Done.add(olt.id);
          progress.set(olt.id, 1);
          activeLabels.delete(olt.id);
          publish('ports', portWorkers);
          return 'done';
        } catch {
          estPortsLeftByOlt.set(olt.id, 0);
          stage2Done.add(olt.id);
          progress.set(olt.id, 1);
          activeLabels.delete(olt.id);
          return 'done';
        } finally {
          this.sshPool.release(olt.id);
        }
      };

      await Promise.all(
        Array.from({ length: portWorkers }, async (_v, idx) => {
          if (idx > 0) await new Promise((r) => setTimeout(r, idx * 200));
          while (!this._syncCancel && !this.standby) {
            const olt = nextFrom(stage2Queue);
            if (!olt) break;
            const outcome = await runStage2Olt(olt);
            if (outcome === 'yielded') {
              const cnt = (yieldCountStage2.get(olt.id) || 0) + 1;
              yieldCountStage2.set(olt.id, cnt);
              if (cnt < 3 && !this._syncCancel && !this.standby) {
                stage2Queue.push(olt);
                await new Promise((r) => setTimeout(r, 400));
              } else {
                estPortsLeftByOlt.set(olt.id, 0);
                stage2Done.add(olt.id);
                progress.set(olt.id, 1);
                activeLabels.delete(olt.id);
                publish('ports', portWorkers);
              }
            }
          }
        })
      );
    }

    this.progressiveSync.active = false;
    this.progressiveSync.phase = 'idle';
    this.progressiveSync.interactionPaused = this._isGlobalInteractionActive();
    this.progressiveSync.percent = this._syncCancel ? this.progressiveSync.percent : 100;
    this.progressiveSync.etaSec = this._syncCancel ? null : 0;
    if (!this._syncCancel && !this.standby) {
      this.progressiveSync.lastCompletedAt = new Date().toISOString();
    }
    this.progressiveSync.currentOltName = null;
    this.progressiveSync.currentIface = null;
    this._updateProtectedCount();
    this.emitState(true);
  }

  togglePauseProgressive() {
    if (this.standby) {
      return this.resumeFromStandby();
    }
    if (!this.progressiveSync.active) {
      this.startProgressiveLoad(false);
    } else {
      this.progressiveSync.paused = !this.progressiveSync.paused;
      this.emitState(true);
    }
    return this.progressiveSync;
  }

  stop() {
    this._syncCancel = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.focusPortTimer) clearInterval(this.focusPortTimer);
    this.focusPortTimer = null;
    if (this.autoRefreshTimer) clearTimeout(this.autoRefreshTimer);
    this.autoRefreshTimer = null;
    if (this.unconfTimer) clearTimeout(this.unconfTimer);
    this.unconfTimer = null;
    if (this.snmpTimer) clearTimeout(this.snmpTimer);
    this.snmpTimer = null;
    if (this.backupScheduleTimer) clearInterval(this.backupScheduleTimer);
    this.backupScheduleTimer = null;
    if (this._emitTimer) clearTimeout(this._emitTimer);
    this._emitTimer = null;
    if (this._causeProbeTimer) {
      clearInterval(this._causeProbeTimer);
      this._causeProbeTimer = null;
    }
    if (this._deepErrorTimer) {
      clearInterval(this._deepErrorTimer);
      this._deepErrorTimer = null;
    }
    this._interactions.clear();
    this._yieldRequested.clear();
    this.progressiveSync.interactionPaused = false;
    this.cache.flushSync();
    this.onuTracker.flushSync();
    this.sshPool.closeAll();
  }

  getStatesMap() {
    const olts = this.getOlts();
    const states = {};
    for (const olt of olts) {
      states[olt.id] = this.ensureState(olt);
    }
    return states;
  }

  getSnapshot() {
    const olts = this.getOlts();
    const states = this.getStatesMap();
    return {
      states,
      downtimeEvents: this.downtimeEvents,
      taskLogs: this.taskLogs,
      progressiveSync: this.progressiveSync,
      pollingProfile: this.role,
      standby: this.standby,
      standbySince: this.standbySince,
      dropTracker: this.onuTracker.getDropSnapshot(olts, states),
      outageSummary: this.outageCorrelator
        ? {
            activeCount: (this.outageCorrelator.incidents || []).filter((i) => !i.resolvedAt).length,
            activeIncidents: this.outageCorrelator.listIncidents({ activeOnly: true, limit: 40 }),
            totalDropEvents: (this.outageCorrelator.dropEvents || []).length
          }
        : null,
      lastUpdatedAt: new Date().toISOString()
    };
  }

  _flushUpdateEmission() {
    const syncHealth = this.getSyncHealth();
    this.progressiveSync.cacheCoveragePct = syncHealth.cacheCoveragePct;
    this.progressiveSync.cachedPorts = syncHealth.cachedPorts;
    this.progressiveSync.totalPorts = syncHealth.totalPorts;
    this.progressiveSync.snmpCadenceSec = syncHealth.snmpCadenceSec;
    this._snapshotRev += 1;

    const canDelta =
      this.onDelta &&
      !this._dirtyFull &&
      this._dirtyOltIds.size > 0;

    if (canDelta) {
      const olts = this.getOlts();
      const partialStates = {};
      for (const dirtyId of this._dirtyOltIds) {
        const olt = olts.find((o) => o.id === dirtyId);
        if (!olt) continue;
        const st = this.ensureState(olt);
        if (this._dirtyPonOltIds.has(dirtyId)) {
          partialStates[dirtyId] = st;
        } else {
          // Omite ponDetails quando apenas status/ping/SNMP/resumo mudou (evita trafegar milhares de ONUs)
          const { ponDetails: _omitPonDetails, ...lightState } = st;
          partialStates[dirtyId] = lightState;
        }
      }
      this._dirtyOltIds.clear();
      this._dirtyPonOltIds.clear();
      this._dirtyFull = false;
      this._wsDeltaCount += 1;
      this.progressiveSync.wsDeltaCount = this._wsDeltaCount;
      this.onDelta({
        rev: this._snapshotRev,
        states: partialStates,
        downtimeEvents: this.downtimeEvents,
        taskLogs: this.taskLogs,
        progressiveSync: this.progressiveSync,
        outageSummary: this.outageCorrelator
          ? {
              activeCount: (this.outageCorrelator.incidents || []).filter((i) => !i.resolvedAt).length,
              activeIncidents: this.outageCorrelator.listIncidents({ activeOnly: true, limit: 40 }),
              totalDropEvents: (this.outageCorrelator.dropEvents || []).length
            }
          : null,
        lastUpdatedAt: new Date().toISOString()
      });
      return;
    }

    this._dirtyOltIds.clear();
    this._dirtyPonOltIds.clear();
    this._dirtyFull = false;
    this.progressiveSync.wsDeltaCount = this._wsDeltaCount;
    if (this.onUpdate) {
      this.onUpdate(this.getSnapshot());
    }
  }

  emitState(immediate = false, opts = {}) {
    if (!this.onUpdate && !this.onDelta) return;
    if (opts && opts.oltId && !opts.full) {
      this._dirtyOltIds.add(opts.oltId);
      if (opts.includePonDetails) {
        this._dirtyPonOltIds.add(opts.oltId);
      }
    } else {
      this._dirtyFull = true;
    }

    if (immediate) {
      if (this._emitTimer) {
        clearTimeout(this._emitTimer);
        this._emitTimer = null;
      }
      this._flushUpdateEmission();
      return;
    }
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      this._flushUpdateEmission();
    }, 150);
  }
}

module.exports = {
  ParksPoller
};
