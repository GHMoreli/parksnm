const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getSqliteStore } = require('./sqliteStore');
const { buildCsvString } = require('./csv');
const { classifyCommandsRisk, PARKS_CLI_CATALOG } = require('./parksCommandCatalog');

const DEFAULT_NOC_SCRIPTS = [
  {
    id: 'noc_tpl_pon_diag',
    name: 'Diagnóstico Completo de Porta PON',
    category: 'diagnostico',
    description: 'Consulta resumo das ONUs e telemetria ótica do transceiver SFP na porta GPON informada.',
    variables: ['iface'],
    commands: ['show gpon onu {iface} summary', 'show interface {iface} transceiver'],
    allowPortBounce: false,
    builtIn: true
  },
  {
    id: 'noc_tpl_clear_bl',
    name: 'Limpeza de Blacklist GPON na Porta',
    category: 'recuperacao',
    description: 'Reabilita todas as ONUs bloqueadas em blacklist na interface GPON selecionada.',
    variables: ['iface'],
    commands: ['gpon enable-all-onus {iface}'],
    allowPortBounce: false,
    builtIn: true
  },
  {
    id: 'noc_tpl_save_cfg',
    name: 'Salvar Running-Config em Startup-Config',
    category: 'configuracao',
    description: 'Persiste a configuração em execução na memória flash não-volátil da OLT.',
    variables: [],
    commands: ['copy running-config startup-config'],
    allowPortBounce: false,
    builtIn: true
  }
];

function sanitizeScriptVariable(name, val) {
  const clean = String(val || '').trim();
  if (!clean) return '';
  if (name === 'iface') {
    if (!/^gpon\d+\/\d+$/i.test(clean)) throw new Error(`Variável {iface} inválida: "${clean}"`);
    return clean;
  }
  if (name === 'vlan') {
    if (!/^[a-zA-Z0-9_.-]{1,32}$/.test(clean)) throw new Error(`Variável {vlan} inválida: "${clean}"`);
    return clean;
  }
  if (name === 'serial') {
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(clean)) throw new Error(`Variável {serial} inválida: "${clean}"`);
    return clean;
  }
  if (name === 'alias') {
    if (!/^[a-zA-Z0-9_.-]{1,48}$/.test(clean)) throw new Error(`Variável {alias} inválida: "${clean}"`);
    return clean;
  }
  if (!/^[a-zA-Z0-9_./:-]{1,48}$/.test(clean)) throw new Error(`Variável {${name}} inválida.`);
  return clean;
}

class MaintenanceScheduler {
  constructor({
    dataDir,
    role,
    poller,
    getOlts,
    getConfig,
    saveConfig,
    auditLogger,
    broadcastEvent,
    machineSecret = '',
    voalleCache = null
  }) {
    this.dataDir = dataDir;
    this.role = role;
    this.poller = poller;
    this.getOlts = getOlts;
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.auditLogger = auditLogger;
    this.broadcastEvent = broadcastEvent;
    this.machineSecret = String(machineSecret || '');
    this.voalleCache = voalleCache || null;
    this.jobsFile = path.join(dataDir, 'maintenance-jobs.json');
    this.scriptsFile = path.join(dataDir, 'noc-scripts.json');
    this._sqlite = getSqliteStore(dataDir);
    this.jobs = [];
    this._memScripts = [];
    this._timer = null;
    this._running = false;
    this._load();
    this._ensureDefaultScripts();
  }

  setDependencies({ machineSecret, voalleCache } = {}) {
    if (machineSecret !== undefined) this.machineSecret = String(machineSecret || '');
    if (voalleCache !== undefined) this.voalleCache = voalleCache || null;
  }

  _deriveMaintKey() {
    const base = this.machineSecret || 'parksnm-maint-fallback-secret';
    return crypto.createHash('sha256').update(`maint-creds:${base}`).digest();
  }

  _encryptCreds(actorCreds) {
    if (!actorCreds?.username || !actorCreds?.password) return null;
    try {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this._deriveMaintKey(), iv);
      const plain = JSON.stringify({ username: String(actorCreds.username), password: String(actorCreds.password) });
      const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
    } catch {
      return null;
    }
  }

  _decryptCreds(blob) {
    if (!blob || typeof blob !== 'string') return null;
    try {
      const parts = blob.split('.');
      if (parts.length !== 3) return null;
      const iv = Buffer.from(parts[0], 'base64');
      const tag = Buffer.from(parts[1], 'base64');
      const data = Buffer.from(parts[2], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this._deriveMaintKey(), iv);
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(dec);
      if (parsed?.username && parsed?.password) {
        return { username: String(parsed.username), password: String(parsed.password), credSource: 'operator' };
      }
      return null;
    } catch {
      return null;
    }
  }

  _ensureDefaultScripts() {
    try {
      const existing = this.listScripts();
      if (existing.length > 0) return;
      for (const tpl of DEFAULT_NOC_SCRIPTS) {
        this.saveScript(tpl, 'sistema');
      }
    } catch {}
  }

  listScripts() {
    if (this._sqlite?.available && typeof this._sqlite.listNocScripts === 'function') {
      return this._sqlite.listNocScripts();
    }
    try {
      if (this._memScripts.length === 0 && fs.existsSync(this.scriptsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.scriptsFile, 'utf8'));
        if (Array.isArray(parsed)) this._memScripts = parsed;
      }
    } catch {}
    return [...this._memScripts];
  }

  saveScript(input = {}, actorUser = 'noc') {
    const name = String(input.name || '').trim().slice(0, 120);
    if (!name) throw new Error('Informe o nome do script NOC.');
    const commands = (Array.isArray(input.commands)
      ? input.commands
      : typeof input.commandsText === 'string'
      ? input.commandsText.split(/\r?\n/)
      : []
    )
      .map((c) => String(c || '').trim())
      .filter(Boolean);
    if (commands.length === 0) throw new Error('Informe ao menos 1 comando CLI.');
    const risk = classifyCommandsRisk(commands, { allowPortBounce: Boolean(input.allowPortBounce) });
    if (risk.riskLevel === 'blocked' || risk.blockedCommands.length > 0) {
      throw new Error(`Script contém comando bloqueado: ${risk.blockedCommands.join(', ')}`);
    }
    const detectedVars = [];
    for (const v of ['iface', 'vlan', 'serial', 'alias']) {
      if (commands.some((line) => line.includes(`{${v}}`))) detectedVars.push(v);
    }
    const nowIso = new Date().toISOString();
    const id = String(input.id || `noc-${crypto.randomBytes(4).toString('hex')}`).trim();
    const existing = this.listScripts().find((s) => s.id === id);
    const script = {
      id,
      name,
      category: String(input.category || 'manutencao').trim() || 'manutencao',
      description: String(input.description || '').trim().slice(0, 300),
      commands,
      variables: Array.isArray(input.variables) && input.variables.length > 0 ? input.variables : detectedVars,
      allowPortBounce: Boolean(input.allowPortBounce),
      riskLevel: risk.riskLevel,
      builtIn: Boolean(input.builtIn || existing?.builtIn),
      createdBy: existing?.createdBy || String(actorUser || 'noc'),
      updatedBy: String(actorUser || 'noc'),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    };
    if (this._sqlite?.available && typeof this._sqlite.upsertNocScript === 'function') {
      this._sqlite.upsertNocScript(script);
    } else {
      const idx = this._memScripts.findIndex((s) => s.id === id);
      if (idx >= 0) this._memScripts[idx] = script;
      else this._memScripts.unshift(script);
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
        fs.writeFileSync(this.scriptsFile, JSON.stringify(this._memScripts, null, 2), 'utf8');
      } catch {}
    }
    return script;
  }

  deleteScript(id, actorUser = 'noc') {
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, message: 'ID inválido.' };
    if (this._sqlite?.available && typeof this._sqlite.deleteNocScript === 'function') {
      this._sqlite.deleteNocScript(cleanId);
    } else {
      this._memScripts = this._memScripts.filter((s) => s.id !== cleanId);
      try {
        fs.writeFileSync(this.scriptsFile, JSON.stringify(this._memScripts, null, 2), 'utf8');
      } catch {}
    }
    this.auditLogger?.record({
      category: 'maintenance',
      action: 'NOC_SCRIPT_DELETED',
      status: 'ok',
      actorUser,
      summary: `Script NOC "${cleanId}" removido`
    });
    return { ok: true };
  }

  previewScript({ scriptId = '', commands = [], variables = {}, allowPortBounce = false } = {}) {
    let baseCmds = Array.isArray(commands) ? commands.map((c) => String(c || '').trim()).filter(Boolean) : [];
    let tpl = null;
    if (scriptId) {
      tpl = this.listScripts().find((s) => s.id === String(scriptId).trim()) || null;
      if (!tpl && baseCmds.length === 0) throw new Error(`Script NOC não encontrado: ${scriptId}`);
      if (tpl && baseCmds.length === 0) baseCmds = [...tpl.commands];
    }
    if (baseCmds.length === 0) throw new Error('Informe comandos ou selecione um script.');
    const vars = variables && typeof variables === 'object' ? variables : {};
    const safeVars = {};
    for (const k of ['iface', 'vlan', 'serial', 'alias']) {
      if (vars[k] !== undefined && String(vars[k]).trim() !== '') {
        safeVars[k] = sanitizeScriptVariable(k, vars[k]);
      }
    }
    const missingVars = [];
    const rendered = baseCmds.map((line) =>
      String(line).replace(/\{(iface|vlan|serial|alias)\}/g, (_m, k) => {
        if (!safeVars[k]) {
          if (!missingVars.includes(k)) missingVars.push(k);
          return `{${k}}`;
        }
        return safeVars[k];
      })
    );
    const effBounce = Boolean(allowPortBounce || tpl?.allowPortBounce);
    const risk = classifyCommandsRisk(rendered, { allowPortBounce: effBounce });
    return {
      ok: risk.riskLevel !== 'blocked' && risk.blockedCommands.length === 0,
      commands: rendered,
      missingVars,
      variables: safeVars,
      allowPortBounce: effBounce,
      risk
    };
  }

  sanitizeJob(job) {
    if (!job || typeof job !== 'object') return job;
    const payload = job.payload && typeof job.payload === 'object' ? { ...job.payload } : {};
    delete payload._encActorCreds;
    return { ...job, payload };
  }

  _load() {
    try {
      if (this._sqlite?.available) {
        const rows = this._sqlite._stmts.allMaint.all();
        const loaded = [];
        for (const r of rows) {
          try {
            const j = JSON.parse(r.job_json);
            if (j && typeof j === 'object') loaded.push(j);
          } catch {}
        }
        this.jobs = loaded;
        if (this.jobs.length > 0) return;
      }
      if (fs.existsSync(this.jobsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.jobsFile, 'utf8'));
        if (Array.isArray(parsed)) this.jobs = parsed.slice(0, 500);
      }
    } catch {
      this.jobs = [];
    }
  }

  _persist(job) {
    try {
      if (this._sqlite?.available) {
        if (job) {
          this._sqlite._stmts.upsertMaint.run(
            job.id,
            JSON.stringify(job),
            job.status,
            job.scheduledAt,
            job.updatedAt || new Date().toISOString()
          );
        }
        return;
      }
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.jobsFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.jobs.slice(0, 400), null, 2), 'utf8');
      fs.renameSync(tmp, this.jobsFile);
    } catch {}
  }

  schedule({ kind, title, scheduledAt, payload = {}, createdBy = 'admin', actorCreds = null }) {
    const validKinds = new Set([
      'olt_backup',
      'onu_reboot',
      'presets_bulk',
      'cli_script_mass',
      'deduplicate_active_mass'
    ]);
    if (!validKinds.has(kind)) {
      throw new Error(
        'Tipo de tarefa de manutenção inválido (use olt_backup, onu_reboot, presets_bulk, cli_script_mass ou deduplicate_active_mass).'
      );
    }
    const cleanPayload = { ...(payload && typeof payload === 'object' ? payload : {}) };
    const recurrence = ['once', 'daily', 'weekly'].includes(String(cleanPayload.recurrence || '').toLowerCase())
      ? String(cleanPayload.recurrence).toLowerCase()
      : 'once';
    cleanPayload.recurrence = recurrence;
    cleanPayload.muteAlerts = cleanPayload.muteAlerts !== false;
    cleanPayload.prePostCheck = cleanPayload.prePostCheck !== false;
    cleanPayload.windowMinutes = Math.max(5, Math.min(360, Number(cleanPayload.windowMinutes) || 30));

    if (kind === 'cli_script_mass') {
      let cmds = Array.isArray(cleanPayload.commands)
        ? cleanPayload.commands.map((c) => String(c || '').trim()).filter(Boolean)
        : [];
      if (cleanPayload.scriptId && cmds.length === 0) {
        const preview = this.previewScript({
          scriptId: cleanPayload.scriptId,
          variables: {
            iface: cleanPayload.iface || '',
            vlan: cleanPayload.vlan || '',
            serial: cleanPayload.serial || '',
            alias: cleanPayload.alias || ''
          },
          allowPortBounce: Boolean(cleanPayload.allowPortBounce)
        });
        if (preview.missingVars.length > 0) {
          throw new Error(`Preencha a(s) variável(is) obrigatória(s): ${preview.missingVars.join(', ')}`);
        }
        cmds = preview.commands;
        if (preview.allowPortBounce) cleanPayload.allowPortBounce = true;
      } else if (cleanPayload.catalogId && cmds.length === 0) {
        const item = PARKS_CLI_CATALOG.find((c) => c.id === String(cleanPayload.catalogId).trim());
        if (!item) throw new Error(`Template CLI não encontrado: ${cleanPayload.catalogId}`);
        cmds = item.commands.map((line) =>
          String(line)
            .replace(/\{iface\}/g, String(cleanPayload.iface || '').trim())
            .replace(/\{serial\}/g, String(cleanPayload.serial || '').trim())
        );
        if (item.allowPortBounce) cleanPayload.allowPortBounce = true;
      }
      if (cleanPayload.variables && typeof cleanPayload.variables === 'object' && cmds.length > 0) {
        const p2 = this.previewScript({
          commands: cmds,
          variables: cleanPayload.variables,
          allowPortBounce: Boolean(cleanPayload.allowPortBounce)
        });
        cmds = p2.commands;
      }
      if (cmds.length === 0) {
        throw new Error('Informe ao menos 1 comando CLI ou selecione um template para manutenção em massa.');
      }
      const risk = classifyCommandsRisk(cmds, { allowPortBounce: Boolean(cleanPayload.allowPortBounce) });
      if (risk.riskLevel === 'blocked' || risk.blockedCommands.length > 0) {
        throw new Error(`Comando bloqueado por segurança: ${risk.blockedCommands.join(', ')}`);
      }
      cleanPayload.commands = cmds;
      cleanPayload.riskLevel = risk.riskLevel;
    }
    const schedMs = scheduledAt ? Date.parse(scheduledAt) : Date.now();
    if (Number.isNaN(schedMs)) {
      throw new Error('Data/hora de agendamento inválida.');
    }
    const nowIso = new Date().toISOString();
    const encCreds = this._encryptCreds(actorCreds);
    const job = {
      id: `mnt-${crypto.randomBytes(5).toString('hex')}`,
      kind,
      title: String(title || kind).trim().slice(0, 140),
      scheduledAt: new Date(schedMs).toISOString(),
      status: 'pending',
      createdBy: String(createdBy || 'admin'),
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      finishedAt: null,
      summary: '',
      executionLogs: [],
      prePostReport: null,
      payload: {
        ...cleanPayload,
        ...(actorCreds?.username ? { _actorUsername: actorCreds.username } : {}),
        ...(encCreds ? { _encActorCreds: encCreds } : {})
      }
    };
    this._transientCreds = this._transientCreds || new Map();
    if (actorCreds?.username && actorCreds?.password) {
      this._transientCreds.set(job.id, actorCreds);
    }
    this.jobs.unshift(job);
    if (this.jobs.length > 500) this.jobs.length = 500;
    this._persist(job);
    const safeJob = this.sanitizeJob(job);
    this.broadcastEvent?.({ type: 'maintenance-updated', job: safeJob });
    return safeJob;
  }

  cancel(id, actorUser = 'admin') {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return { ok: false, message: 'Tarefa não encontrada.' };
    if (job.status !== 'pending') {
      return { ok: false, message: `Não é possível cancelar tarefa no estado "${job.status}".` };
    }
    job.status = 'cancelled';
    job.updatedAt = new Date().toISOString();
    job.finishedAt = job.updatedAt;
    job.summary = `Cancelado por ${actorUser}`;
    this._transientCreds?.delete(id);
    this._persist(job);
    this.auditLogger?.record({
      category: 'maintenance',
      action: 'MAINT_JOB_CANCELLED',
      status: 'ok',
      actorUser,
      summary: `Manutenção "${job.title}" (${job.id}) cancelada`
    });
    this.broadcastEvent?.({ type: 'maintenance-updated', job: this.sanitizeJob(job) });
    return { ok: true, job: this.sanitizeJob(job) };
  }

  _collectActiveOnusSnapshot(targetOlts = [], filterIface = '') {
    const map = new Map();
    const cleanIface = String(filterIface || '').trim().toLowerCase();
    const targetIds = new Set(targetOlts.map((o) => o.id));
    const states = this.poller?.states || {};
    for (const olt of targetOlts) {
      const st = states[olt.id];
      if (!st) continue;
      for (const [ifcKey, detail] of Object.entries(st.ponDetails || {})) {
        if (cleanIface && ifcKey.toLowerCase() !== cleanIface) continue;
        for (const onu of detail?.onus || []) {
          if (!/^ACTIVE/i.test(String(onu?.status || ''))) continue;
          const sLow = String(onu.serial || '').trim().toLowerCase();
          if (!sLow) continue;
          map.set(`${olt.id}:${sLow}`, {
            serial: onu.serial,
            alias: onu.alias || '',
            oltId: olt.id,
            oltName: olt.name || olt.id,
            iface: onu.iface || ifcKey,
            rxDbm: onu.signal?.rxDbm ?? null
          });
        }
      }
    }
    const trackerOnus = this.poller?.onuTracker?.onus || {};
    for (const rec of Object.values(trackerOnus)) {
      if (!rec || !targetIds.has(rec.oltId)) continue;
      if (cleanIface && String(rec.iface || '').toLowerCase() !== cleanIface) continue;
      if (!/^ACTIVE/i.test(String(rec.lastStatus || ''))) continue;
      const sLow = String(rec.serial || '').trim().toLowerCase();
      if (!sLow) continue;
      const k = `${rec.oltId}:${sLow}`;
      if (!map.has(k)) {
        map.set(k, {
          serial: rec.serial,
          alias: rec.alias || '',
          oltId: rec.oltId,
          oltName: rec.oltName || rec.oltId,
          iface: rec.iface || '',
          rxDbm: rec.lastRxDbm ?? null
        });
      }
    }
    return map;
  }

  _buildPrePostReport(preMap, postMap) {
    if (!preMap || preMap.size === 0) {
      return {
        collectedAt: new Date().toISOString(),
        preActiveCount: 0,
        postActiveCount: postMap ? postMap.size : 0,
        returnedCount: 0,
        missingCount: 0,
        missingOnus: []
      };
    }
    const missingOnus = [];
    let returnedCount = 0;
    for (const [key, item] of preMap.entries()) {
      if (postMap && postMap.has(key)) {
        returnedCount += 1;
      } else {
        const vHit = this.voalleCache?.lookupBySerialOrAlias?.(item.serial, item.alias) || null;
        missingOnus.push({
          serial: item.serial,
          alias: item.alias || '',
          oltId: item.oltId,
          oltName: item.oltName,
          iface: item.iface,
          prevRxDbm: item.rxDbm ?? null,
          voalleClientName: vHit?.clientName || '',
          voalleContractId: vHit?.contractId || '',
          voalleContractStatus: vHit?.contractStatusNorm || vHit?.contractStatus || '',
          voalleCto: vHit?.cto || ''
        });
      }
    }
    return {
      collectedAt: new Date().toISOString(),
      preActiveCount: preMap.size,
      postActiveCount: postMap ? postMap.size : 0,
      returnedCount,
      missingCount: missingOnus.length,
      missingOnus: missingOnus.slice(0, 300)
    };
  }

  isScopeMuted(oltId, iface = '') {
    const cleanOlt = String(oltId || '').trim();
    if (!cleanOlt) return false;
    const cleanIface = String(iface || '').trim().toLowerCase();
    const now = Date.now();
    for (const j of this.jobs) {
      if (!j || j.status === 'cancelled') continue;
      if (j.payload?.muteAlerts === false) continue;
      const winMin = Math.max(5, Math.min(360, Number(j.payload?.windowMinutes) || 30));
      const startMs = Date.parse(j.startedAt || j.scheduledAt || '');
      const endMs = Number.isFinite(startMs) ? startMs + winMin * 60 * 1000 : 0;
      const activeByWindow = j.status === 'running' || (Number.isFinite(startMs) && now >= startMs && now <= endMs);
      if (!activeByWindow) continue;
      const targetIds = Array.isArray(j.payload?.oltIds) && j.payload.oltIds.length > 0
        ? j.payload.oltIds
        : j.payload?.oltId
        ? [j.payload.oltId]
        : [];
      if (targetIds.length > 0 && !targetIds.includes(cleanOlt)) continue;
      const jobIface = String(j.payload?.iface || '').trim().toLowerCase();
      if (jobIface && cleanIface && jobIface !== cleanIface) continue;
      return true;
    }
    return false;
  }

  listActiveMutedScopes() {
    const out = [];
    const now = Date.now();
    for (const j of this.jobs) {
      if (!j || j.status === 'cancelled' || j.payload?.muteAlerts === false) continue;
      const winMin = Math.max(5, Math.min(360, Number(j.payload?.windowMinutes) || 30));
      const startMs = Date.parse(j.startedAt || j.scheduledAt || '');
      const endMs = Number.isFinite(startMs) ? startMs + winMin * 60 * 1000 : 0;
      if (j.status === 'running' || (Number.isFinite(startMs) && now >= startMs && now <= endMs)) {
        out.push({
          jobId: j.id,
          title: j.title,
          oltIds: Array.isArray(j.payload?.oltIds) ? j.payload.oltIds : j.payload?.oltId ? [j.payload.oltId] : [],
          iface: j.payload?.iface || '',
          untilIso: new Date(endMs || now + winMin * 60 * 1000).toISOString()
        });
      }
    }
    return out;
  }

  getJobReport(id) {
    const job = this.jobs.find((j) => j.id === String(id || '').trim());
    if (!job) return null;
    return {
      ok: true,
      job: this.sanitizeJob(job),
      executionLogs: Array.isArray(job.executionLogs) ? job.executionLogs : [],
      prePostReport: job.prePostReport || null
    };
  }

  async runNow(id, actorUser = 'admin', actorCreds = null) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return { ok: false, message: 'Tarefa não encontrada.' };
    if (job.status !== 'pending') {
      return { ok: false, message: `Tarefa já está no estado "${job.status}".` };
    }
    this._transientCreds = this._transientCreds || new Map();
    if (actorCreds?.username && actorCreds?.password) {
      this._transientCreds.set(job.id, actorCreds);
    }
    job.scheduledAt = new Date().toISOString();
    job.updatedBy = actorUser || job.createdBy;
    await this._executeJob(job);
    const safeJob = this.sanitizeJob(job);
    return { ok: job.status === 'completed', job: safeJob };
  }

  _scheduleNextRecurrence(finishedJob) {
    const rec = String(finishedJob?.payload?.recurrence || 'once').toLowerCase();
    if (rec !== 'daily' && rec !== 'weekly') return;
    const baseMs = Date.parse(finishedJob.scheduledAt || '') || Date.now();
    const deltaMs = rec === 'weekly' ? 7 * 24 * 3600 * 1000 : 24 * 3600 * 1000;
    let nextMs = baseMs + deltaMs;
    while (nextMs <= Date.now()) nextMs += deltaMs;
    const nowIso = new Date().toISOString();
    const nextJob = {
      id: `mnt-${crypto.randomBytes(5).toString('hex')}`,
      kind: finishedJob.kind,
      title: finishedJob.title,
      scheduledAt: new Date(nextMs).toISOString(),
      status: 'pending',
      createdBy: finishedJob.createdBy || 'sistema',
      createdAt: nowIso,
      updatedAt: nowIso,
      startedAt: null,
      finishedAt: null,
      summary: '',
      executionLogs: [],
      prePostReport: null,
      payload: { ...(finishedJob.payload || {}) }
    };
    this.jobs.unshift(nextJob);
    if (this.jobs.length > 500) this.jobs.length = 500;
    this._persist(nextJob);
    this.broadcastEvent?.({ type: 'maintenance-updated', job: this.sanitizeJob(nextJob) });
  }

  async _executeJob(job) {
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    job.updatedAt = job.startedAt;
    job.executionLogs = [];
    job.prePostReport = null;
    this._persist(job);
    this.broadcastEvent?.({ type: 'maintenance-updated', job: this.sanitizeJob(job) });

    const olts = this.getOlts ? this.getOlts() : [];
    const creds = this._transientCreds?.get(job.id) || this._decryptCreds(job.payload?._encActorCreds) || null;
    const execLogs = [];
    let preMap = null;
    let targetOltsForPost = [];
    const wantPrePost =
      job.payload?.prePostCheck !== false &&
      (job.kind === 'cli_script_mass' || job.kind === 'onu_reboot' || job.kind === 'deduplicate_active_mass');

    try {
      let summary = '';
      if (job.kind === 'olt_backup') {
        const targetIds = Array.isArray(job.payload?.oltIds) && job.payload.oltIds.length > 0
          ? new Set(job.payload.oltIds)
          : null;
        const targets = targetIds ? olts.filter((o) => targetIds.has(o.id)) : olts;
        let okCount = 0;
        let errCount = 0;
        for (const olt of targets) {
          const r = await this.poller.backupRunningConfigAuto(olt, creds);
          execLogs.push({
            oltId: olt.id,
            oltName: olt.name,
            ok: Boolean(r?.ok),
            executedAt: new Date().toISOString(),
            output: r?.ok ? `Backup salvo (${r.filename || 'ok'})` : '',
            error: r?.ok ? '' : r?.reason || 'Falha no backup'
          });
          if (r?.ok) okCount += 1;
          else errCount += 1;
        }
        summary = `Backups: ${okCount} concluído(s), ${errCount} falha(s).`;
      } else if (job.kind === 'onu_reboot') {
        const targetIds =
          Array.isArray(job.payload?.oltIds) && job.payload.oltIds.length > 0
            ? new Set(job.payload.oltIds)
            : job.payload?.oltId
            ? new Set([job.payload.oltId])
            : null;
        const targetOlts = targetIds ? olts.filter((o) => targetIds.has(o.id)) : olts;
        const serials = Array.isArray(job.payload?.serials)
          ? job.payload.serials.map((s) => String(s || '').trim()).filter(Boolean)
          : [];
        if (targetOlts.length === 0 || serials.length === 0) throw new Error('OLT ou lista de seriais ausente.');
        targetOltsForPost = targetOlts;
        if (wantPrePost) preMap = this._collectActiveOnusSnapshot(targetOlts, job.payload?.iface || '');
        const verb = job.payload?.rebootVerb === 'reboot' ? 'reboot' : 'reset';
        const cmds = serials.map((s) => `gpon onu ${s} ${verb}`);
        let okCount = 0;
        let errCount = 0;
        for (const olt of targetOlts) {
          try {
            const r = await this.poller.execBatchCommands(olt, {
              commands: cmds,
              label: `Reboot agendado (${serials.length} ONU)`,
              actorCreds: creds || this.poller.resolveCreds(olt)
            });
            execLogs.push({
              oltId: olt.id,
              oltName: olt.name,
              ok: r?.ok !== false,
              executedAt: new Date().toISOString(),
              output: String(r?.raw || '').slice(0, 12288),
              error: ''
            });
            okCount += 1;
          } catch (e) {
            execLogs.push({
              oltId: olt.id,
              oltName: olt.name,
              ok: false,
              executedAt: new Date().toISOString(),
              output: '',
              error: e instanceof Error ? e.message : String(e)
            });
            errCount += 1;
          }
        }
        summary = `Reboot de ${serials.length} ONU(s) enviado em ${okCount} OLT(s)${errCount ? `, ${errCount} falha(s)` : ''}.`;
      } else if (job.kind === 'cli_script_mass') {
        const targetIds =
          Array.isArray(job.payload?.oltIds) && job.payload.oltIds.length > 0
            ? new Set(job.payload.oltIds)
            : null;
        const targets = targetIds ? olts.filter((o) => targetIds.has(o.id)) : olts;
        if (targets.length === 0) throw new Error('Nenhuma OLT selecionada.');
        targetOltsForPost = targets;
        if (wantPrePost) preMap = this._collectActiveOnusSnapshot(targets, job.payload?.iface || '');
        const rawCmds = Array.isArray(job.payload?.commands) ? job.payload.commands.filter(Boolean) : [];
        if (rawCmds.length === 0) throw new Error('Lista de comandos CLI vazia.');
        const effCmds = [...rawCmds];
        if (job.payload?.saveStartup && !effCmds.some((c) => /copy\s+running-config\s+startup-config/i.test(c))) {
          effCmds.push('copy running-config startup-config');
        }
        const batchRisk = classifyCommandsRisk(effCmds, {
          allowPortBounce: Boolean(job.payload?.allowPortBounce),
          batchMode: true,
          allowUnknownInBatch: Boolean(job.payload?.allowUnknownInBatch)
        });
        if (batchRisk.blockedCommands.length > 0 || (batchRisk.securityClass === 'desconhecida' && !job.payload?.allowUnknownInBatch)) {
          throw new Error(batchRisk.impactSummary || `Script bloqueado (${batchRisk.securityClass}): comandos fora do catálogo homologado ou proibidos.`);
        }
        let okCount = 0;
        let errCount = 0;
        for (const olt of targets) {
          const effCreds = creds || this.poller.resolveCreds(olt);
          if (!effCreds?.username || !effCreds?.password) {
            errCount += 1;
            execLogs.push({
              oltId: olt.id,
              oltName: olt.name,
              ok: false,
              executedAt: new Date().toISOString(),
              output: '',
              error: 'Credencial SSH ausente para esta OLT'
            });
            continue;
          }
          try {
            if (job.payload?.autoBackupBefore && typeof this.poller.backupRunningConfig === 'function') {
              await this.poller.backupRunningConfig(olt, { actorCreds: effCreds }).catch(() => {});
            }
            const r = await this.poller.execBatchCommands(olt, {
              commands: effCmds,
              label: job.title || 'Script em Massa',
              allowPortBounce: Boolean(job.payload?.allowPortBounce),
              actorCreds: effCreds
            });
            execLogs.push({
              oltId: olt.id,
              oltName: olt.name,
              ok: r?.ok !== false,
              executedAt: new Date().toISOString(),
              output: String(r?.raw || '').slice(0, 12288),
              error: r?.ok === false ? r?.reason || 'Falha na OLT' : ''
            });
            if (r?.ok !== false) okCount += 1;
            else errCount += 1;
          } catch (e) {
            execLogs.push({
              oltId: olt.id,
              oltName: olt.name,
              ok: false,
              executedAt: new Date().toISOString(),
              output: '',
              error: e instanceof Error ? e.message : String(e)
            });
            errCount += 1;
          }
        }
        summary = `Script CLI (${effCmds.length} cmd) aplicado em ${okCount}/${targets.length} OLT(s)${errCount ? ` (${errCount} falha(s))` : ''}.`;
      } else if (job.kind === 'deduplicate_active_mass') {
        targetOltsForPost = job.payload?.oltId ? olts.filter((o) => o.id === job.payload.oltId) : olts;
        if (wantPrePost) preMap = this._collectActiveOnusSnapshot(targetOltsForPost, '');
        const out = await this.poller.deduplicateAllKeepingActive({
          saveConfig: job.payload?.saveConfig !== false,
          dryRun: false,
          oltIdFilter: job.payload?.oltId || '',
          actorCreds: creds
        });
        execLogs.push({
          oltId: job.payload?.oltId || 'all',
          oltName: job.payload?.oltId || 'Todas as OLTs',
          ok: out?.ok !== false,
          executedAt: new Date().toISOString(),
          output: (out?.executedCommands || []).join('\n').slice(0, 12288),
          error: (out?.errors || []).map((e) => e.reason || JSON.stringify(e)).join('; ')
        });
        summary = `Desduplicação em massa: ${out?.removedCount || 0} removida(s), ${out?.skippedCount || 0} pulada(s).`;
      } else if (job.kind === 'presets_bulk') {
        const cfg = this.getConfig();
        const patch = job.payload?.patch && typeof job.payload.patch === 'object' ? job.payload.patch : {};
        const targetIds = new Set(Array.isArray(job.payload?.presetIds) ? job.payload.presetIds : []);
        const nextPresets = (cfg.presets || []).map((p) => {
          if (targetIds.size > 0 && !targetIds.has(p.id)) return p;
          return { ...p, ...patch };
        });
        this.saveConfig({ ...cfg, presetsCustomized: true, presets: nextPresets });
        summary = `Padrões atualizados em janela agendada (${targetIds.size || nextPresets.length} item(ns)).`;
      }

      if (wantPrePost && targetOltsForPost.length > 0) {
        const cleanIface = String(job.payload?.iface || '').trim();
        const stabWaitMs =
          job.kind === 'presets_bulk'
            ? 0
            : Math.max(0, Math.min(120000, Number(job.payload?.stabilizationWaitMs ?? 45000)));
        if (stabWaitMs > 0) {
          await new Promise((r) => setTimeout(r, stabWaitMs));
        }
        for (const olt of targetOltsForPost) {
          const effCreds = creds || this.poller.resolveCreds(olt);
          try {
            if (cleanIface && typeof this.poller.collectPonPort === 'function') {
              await this.poller.collectPonPort(olt, cleanIface, { force: true, actorCreds: effCreds });
            } else if (typeof this.poller.collectOltSummary === 'function') {
              await this.poller.collectOltSummary(olt, { force: true, actorCreds: effCreds });
            }
          } catch {}
        }
        const postMap = this._collectActiveOnusSnapshot(targetOltsForPost, cleanIface);
        job.prePostReport = this._buildPrePostReport(preMap, postMap);
        job.prePostReport.stabilizationWaitMs = stabWaitMs;
        job.prePostReport.prePostDiff = {
          preActiveCount: job.prePostReport.preActiveCount,
          postActiveCount: job.prePostReport.postActiveCount,
          returnedCount: job.prePostReport.returnedCount,
          missingCount: job.prePostReport.missingCount,
          missingSerials: Array.isArray(job.prePostReport.missingOnus)
            ? job.prePostReport.missingOnus.map((x) => x.serial)
            : []
        };
        if (job.prePostReport.missingCount > 0) {
          summary += ` | Pós-check: ${job.prePostReport.missingCount} ONU(s) não retornaram`;
        } else if (job.prePostReport.preActiveCount > 0) {
          summary += ` | Pós-check: 100% ONUs retornaram (${job.prePostReport.returnedCount}/${job.prePostReport.preActiveCount})`;
        }
      }

      job.executionLogs = execLogs;
      job.status = 'completed';
      job.summary = summary;
    } catch (err) {
      job.executionLogs = execLogs;
      job.status = 'failed';
      job.summary = err instanceof Error ? err.message : String(err);
    } finally {
      job.finishedAt = new Date().toISOString();
      job.updatedAt = job.finishedAt;
      this._transientCreds?.delete(job.id);
      this._persist(job);
      this.auditLogger?.record({
        category: 'maintenance',
        action: 'MAINT_JOB_EXECUTED',
        status: job.status === 'completed' ? 'ok' : 'error',
        actorUser: job.createdBy || 'sistema',
        summary: `Janela de manutenção [${job.kind}] ${job.title}: ${job.summary}`
      });
      this._scheduleNextRecurrence(job);
      this.broadcastEvent?.({ type: 'maintenance-updated', job: this.sanitizeJob(job) });
    }
  }

  async tick() {
    if (this.role === 'backup' || this.poller?.standby || this._running) return;
    this._running = true;
    try {
      const now = Date.now();
      const due = this.jobs.filter((j) => j.status === 'pending' && Date.parse(j.scheduledAt) <= now);
      for (const job of due) {
        await this._executeJob(job);
      }
    } finally {
      this._running = false;
    }
  }

  start() {
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => void this.tick(), 15000);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  listJobs(limit = 200) {
    return this.jobs.slice(0, Math.max(1, Math.min(500, Number(limit) || 200))).map((j) => this.sanitizeJob(j));
  }

  exportCsv() {
    const headers = [
      'ID_Tarefa',
      'Tipo',
      'Titulo',
      'Status',
      'Agendado_Para_ISO',
      'Inicio_ISO',
      'Fim_ISO',
      'Criado_Por',
      'Resultado'
    ];
    const rows = this.jobs.map((j) => [
      j.id,
      j.kind,
      j.title,
      j.status,
      j.scheduledAt,
      j.startedAt || '',
      j.finishedAt || '',
      j.createdBy,
      j.summary
    ]);
    return buildCsvString(headers, rows, { includeBom: true });
  }
}

module.exports = { MaintenanceScheduler };
