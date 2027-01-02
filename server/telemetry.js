const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { redactSecrets, sanitizeTelemetryValue } = require('./redact');

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_BACKUPS = 5;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const UNAUTH_WINDOW_MS = 60 * 1000;
const MAX_UNAUTH_EVENTS_PER_MIN = 20;

function computeFingerprint(component, eventType, src) {
  const norm = redactSecrets(String(src || ''))
    .replace(/0x[0-9a-f]+/gi, '0xADDR')
    .replace(/\b\d{4,}\b/g, '<N>')
    .slice(0, 300);
  return crypto
    .createHash('sha256')
    .update(`${component}|${eventType}|${norm}`)
    .digest('hex')
    .slice(0, 16);
}

function classifyTelemetryCategory(component, eventType) {
  const c = String(component || '').toLowerCase();
  const t = String(eventType || '').toUpperCase();
  if (
    t.includes('CRASH') ||
    t.includes('FAULT') ||
    t.includes('EXCEPTION') ||
    t.includes('REJECTION') ||
    t.includes('ERRORBOUNDARY')
  ) {
    return 'crash';
  }
  if (t.startsWith('UPDATE_') || c === 'updater') return 'update';
  if (t.includes('BOOT') || t.includes('INSTANCE') || t.includes('PORT_FALLBACK') || c === 'splash') return 'boot';
  if (t.startsWith('SSH_') || c === 'ssh') return 'ssh';
  if (t.includes('AUTH') || t.includes('LOGIN') || t.includes('SESSION') || c === 'auth') return 'auth';
  if (c.includes('ui') || c.includes('web') || c === 'react') return 'ui';
  return 'system';
}

class TelemetryCollector {
  constructor({ dataDir, serverRole = 'admin', serverHost = '', appVersion = '3.5.0', onAlert = null }) {
    this.dataDir = dataDir;
    this.telemetryDir = path.join(dataDir, 'telemetry');
    this.eventsFile = path.join(this.telemetryDir, 'server-events.jsonl');
    this.serverRole = serverRole;
    this.serverHost = serverHost || os.hostname();
    this.appVersion = appVersion;
    this.onAlert = typeof onAlert === 'function' ? onAlert : null;
    this.bootId = crypto.randomUUID();
    this.seenIds = new Set();
    this.unauthWindowByIp = new Map();
    this.throttleCache = new Map();
    this.liveErrorTracker = new Map();
    this.alertedFingerprints = new Set();
    this.journaldEnabled =
      process.env.PARKSNM_JOURNALD_LOG !== '0' &&
      (this.serverRole === 'server' || process.env.PARKSNM_JOURNALD_LOG === '1');
    this._pruneOldFiles();
  }

  _ensureDir() {
    if (!fs.existsSync(this.telemetryDir)) {
      fs.mkdirSync(this.telemetryDir, { recursive: true });
    }
  }

  _pruneOldFiles() {
    try {
      if (!fs.existsSync(this.telemetryDir)) return;
      const now = Date.now();
      for (const name of fs.readdirSync(this.telemetryDir)) {
        if (name === 'install-id.txt') continue;
        const full = path.join(this.telemetryDir, name);
        try {
          const st = fs.statSync(full);
          if (st.isFile() && now - st.mtimeMs > RETENTION_MS) {
            fs.unlinkSync(full);
          }
        } catch {}
      }
    } catch {}
  }

  _rotateIfNeeded() {
    try {
      if (!fs.existsSync(this.eventsFile)) return;
      if (fs.statSync(this.eventsFile).size < MAX_LOG_BYTES) return;
      const oldest = `${this.eventsFile}.${MAX_BACKUPS}`;
      if (fs.existsSync(oldest)) {
        fs.unlinkSync(oldest);
      }
      for (let i = MAX_BACKUPS - 1; i >= 1; i -= 1) {
        const src = `${this.eventsFile}.${i}`;
        const dst = `${this.eventsFile}.${i + 1}`;
        if (fs.existsSync(src)) {
          fs.renameSync(src, dst);
        }
      }
      fs.renameSync(this.eventsFile, `${this.eventsFile}.1`);
    } catch {}
  }

  checkUnauthRateLimit(ip, count = 1) {
    const cleanIp = String(ip || 'unknown');
    const now = Date.now();
    let cur = this.unauthWindowByIp.get(cleanIp);
    if (!cur || cur.resetAt <= now) {
      cur = { count: 0, resetAt: now + UNAUTH_WINDOW_MS };
    }
    if (cur.count + count > MAX_UNAUTH_EVENTS_PER_MIN) {
      this.unauthWindowByIp.set(cleanIp, cur);
      return false;
    }
    cur.count += count;
    this.unauthWindowByIp.set(cleanIp, cur);
    return true;
  }

  recordEvent(raw, meta = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const eventId = String(src.eventId || `evt-${crypto.randomBytes(8).toString('hex')}`).slice(0, 64);
    if (this.seenIds.has(eventId)) return null;
    this.seenIds.add(eventId);
    if (this.seenIds.size > 2500) {
      const first = this.seenIds.values().next().value;
      if (first) this.seenIds.delete(first);
    }

    const component = String(src.component || meta.component || 'backend').slice(0, 48);
    const eventType = String(src.eventType || meta.eventType || 'EVENT').slice(0, 64);
    const rawLevel = String(src.level || 'info').toLowerCase();
    const level = ['debug', 'info', 'warn', 'error', 'fatal'].includes(rawLevel) ? rawLevel : 'info';
    const message = redactSecrets(String(src.message || eventType)).slice(0, 1000);
    const data = sanitizeTelemetryValue(src.data && typeof src.data === 'object' ? src.data : {});
    const stackSrc = data?.stack ? String(data.stack) : message;

    const category = classifyTelemetryCategory(component, eventType);
    const fingerprint = String(src.fingerprint || computeFingerprint(component, eventType, stackSrc)).slice(0, 32);
    const entry = {
      schema: 1,
      eventId,
      ts: src.ts && !Number.isNaN(Date.parse(src.ts)) ? new Date(src.ts).toISOString() : new Date().toISOString(),
      tsEpoch: Number(src.tsEpoch) > 0 ? Number(src.tsEpoch) : Number((Date.now() / 1000).toFixed(3)),
      installId: String(src.installId || '').slice(0, 64),
      bootId: String(src.bootId || this.bootId).slice(0, 64),
      nodeId: String(src.nodeId || meta.nodeId || '').slice(0, 80),
      role: String(src.role || meta.role || this.serverRole).slice(0, 24),
      appVersion: String(src.appVersion || this.appVersion).slice(0, 32),
      os: src.os ? redactSecrets(String(src.os)).slice(0, 120) : '',
      hostname: redactSecrets(String(src.hostname || this.serverHost)).slice(0, 80),
      pid: Number.isFinite(Number(src.pid)) ? Number(src.pid) : 0,
      clientIp: String(meta.clientIp || src.clientIp || '').slice(0, 64),
      operatorUser: String(meta.operatorUser || src.operatorUser || '').slice(0, 64),
      category,
      component,
      eventType,
      level,
      fingerprint,
      message,
      data
    };

    try {
      this._ensureDir();
      this._rotateIfNeeded();
      fs.appendFileSync(this.eventsFile, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {}

    if ((level === 'error' || level === 'fatal') && this.onAlert) {
      const stationKey = entry.installId || entry.nodeId || entry.hostname || entry.clientIp;
      if (stationKey) {
        if (!this.liveErrorTracker.has(fingerprint)) {
          this.liveErrorTracker.set(fingerprint, { stations: new Set(), versions: new Set(), firstSeen: entry.ts });
        }
        const tr = this.liveErrorTracker.get(fingerprint);
        tr.stations.add(stationKey);
        if (entry.appVersion) tr.versions.add(entry.appVersion);
        if (
          !this.alertedFingerprints.has(fingerprint) &&
          tr.stations.size >= 2 &&
          tr.versions.size === 1
        ) {
          this.alertedFingerprints.add(fingerprint);
          try {
            this.onAlert({
              fingerprint,
              category,
              component,
              eventType,
              level,
              appVersion: entry.appVersion,
              stationCount: tr.stations.size,
              sampleMessage: message,
              firstSeen: tr.firstSeen,
              lastSeen: entry.ts
            });
          } catch {}
        }
      }
    }
    return entry;
  }

  emitBackend(component, eventType, level = 'info', message = '', data = {}) {
    const entry = this.recordEvent(
      {
        component,
        eventType,
        level,
        message,
        data,
        role: this.serverRole,
        hostname: this.serverHost,
        appVersion: this.appVersion,
        bootId: this.bootId
      },
      { component, eventType }
    );
    if (this.journaldEnabled && entry) {
      try {
        const metaPairs = [];
        for (const [k, v] of Object.entries(entry.data || {})) {
          if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') {
            metaPairs.push(`${k}=${String(v).replace(/\s+/g, '_').slice(0, 80)}`);
          }
          if (metaPairs.length >= 6) break;
        }
        const suffix = metaPairs.length > 0 ? ` ${metaPairs.join(' ')}` : '';
        const line = `[ParksNM] ts=${entry.ts} level=${entry.level.toUpperCase()} component=${entry.component} event=${entry.eventType} msg=${JSON.stringify(entry.message)}${suffix}`;
        if (entry.level === 'warn' || entry.level === 'error' || entry.level === 'fatal') {
          console.error(line);
        } else {
          console.log(line);
        }
      } catch {}
    }
    return entry;
  }

  emitThrottled(throttleKey, windowMs, component, eventType, level, message, data = {}) {
    const now = Date.now();
    const last = this.throttleCache.get(throttleKey) || 0;
    if (now - last < windowMs) return null;
    this.throttleCache.set(throttleKey, now);
    if (this.throttleCache.size > 1000) {
      const oldestKey = this.throttleCache.keys().next().value;
      if (oldestKey) this.throttleCache.delete(oldestKey);
    }
    return this.emitBackend(component, eventType, level, message, data);
  }

  recordSyncCrash(err, source = 'uncaughtException') {
    const msg = err?.message || String(err || 'Erro fatal não tratado');
    const stack = err?.stack || '';
    return this.emitBackend('node-runtime', source.toUpperCase(), 'fatal', msg, { stack });
  }

  _readAllRecent(maxFiles = MAX_BACKUPS + 1) {
    const files = [];
    if (fs.existsSync(this.eventsFile)) files.push(this.eventsFile);
    for (let i = 1; i < maxFiles; i += 1) {
      const bak = `${this.eventsFile}.${i}`;
      if (fs.existsSync(bak)) files.push(bak);
    }
    const items = [];
    for (const f of files) {
      try {
        const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
        for (const ln of lines) {
          const clean = ln.trim();
          if (!clean) continue;
          try {
            const obj = JSON.parse(clean);
            if (obj && typeof obj === 'object') {
              if (!obj.category) obj.category = classifyTelemetryCategory(obj.component, obj.eventType);
              items.push(obj);
            }
          } catch {}
        }
      } catch {}
    }
    items.sort((a, b) => Number(b.tsEpoch || 0) - Number(a.tsEpoch || 0));
    return items;
  }

  query(filters = {}) {
    const roleFilter = String(filters.role || '').trim().toLowerCase();
    const levelFilter = String(filters.level || '').trim().toLowerCase();
    const compFilter = String(filters.component || '').trim().toLowerCase();
    const catFilter = String(filters.category || '').trim().toLowerCase();
    const typeFilter = String(filters.eventType || '').trim().toLowerCase();
    const actorFilter = String(filters.operatorUser || filters.actor || '').trim().toLowerCase();
    const verFilter = String(filters.appVersion || filters.version || '').trim().toLowerCase();
    const hostFilter = String(filters.hostname || '').trim().toLowerCase();
    const nodeFilter = String(filters.nodeId || '').trim();
    const installFilter = String(filters.installId || '').trim();
    const fpFilter = String(filters.fingerprint || '').trim();
    const qFilter = String(filters.q || '').trim().toLowerCase();
    const rawFrom = String(filters.from || '').trim();
    const rawTo = String(filters.to || '').trim();
    const fromMs = rawFrom
      ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? `${rawFrom}T00:00:00` : rawFrom)
      : NaN;
    const toMs = rawTo
      ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? `${rawTo}T23:59:59.999` : rawTo)
      : NaN;
    const maxAllowed = Math.max(1000, Number(filters.maxLimit) || 1000);
    const limit = Math.max(1, Math.min(maxAllowed, Number(filters.limit) || 200));

    const all = this._readAllRecent(MAX_BACKUPS + 1);
    const matched = [];
    const byLevel = {};
    const byRole = {};
    const byCategory = {};
    const fpMap = new Map();
    const fpGlobalVersions = new Map();
    const verStatsMap = new Map();
    const actorsSet = new Set();
    const versionsSet = new Set();
    const componentsSet = new Set();

    for (const ev of all) {
      const evFp = ev.fingerprint || ev.eventType;
      if (ev.appVersion) {
        versionsSet.add(ev.appVersion);
        if (!fpGlobalVersions.has(evFp)) fpGlobalVersions.set(evFp, new Set());
        fpGlobalVersions.get(evFp).add(ev.appVersion);
        if (!verStatsMap.has(ev.appVersion)) {
          verStatsMap.set(ev.appVersion, {
            version: ev.appVersion,
            stations: new Set(),
            crashStations: new Set(),
            crashEvents: 0,
            updateApplied: 0,
            updateFailed: 0,
            errorEvents: 0
          });
        }
        const vs = verStatsMap.get(ev.appVersion);
        const stKey = ev.installId || ev.nodeId || ev.hostname;
        if (stKey) vs.stations.add(stKey);
        if (ev.category === 'crash' || ev.level === 'fatal') {
          vs.crashEvents += 1;
          if (stKey) vs.crashStations.add(stKey);
        }
        if (ev.level === 'error' || ev.level === 'fatal') vs.errorEvents += 1;
        if (ev.eventType === 'UPDATE_APPLIED') vs.updateApplied += 1;
        if (ev.eventType === 'UPDATE_FAILED' || ev.eventType === 'UPDATE_PRECHECK_FAILED' || ev.eventType === 'UPDATE_VERIFY_FAILED') {
          vs.updateFailed += 1;
        }
      }
      if (ev.operatorUser) actorsSet.add(ev.operatorUser);
      if (ev.component) componentsSet.add(ev.component);

      if (roleFilter && String(ev.role || '').toLowerCase() !== roleFilter) continue;
      if (levelFilter && String(ev.level || '').toLowerCase() !== levelFilter) continue;
      if (compFilter && String(ev.component || '').toLowerCase() !== compFilter) continue;
      if (catFilter && String(ev.category || '').toLowerCase() !== catFilter) continue;
      if (typeFilter && String(ev.eventType || '').toLowerCase() !== typeFilter) continue;
      if (actorFilter && String(ev.operatorUser || '').toLowerCase() !== actorFilter) continue;
      if (verFilter && String(ev.appVersion || '').toLowerCase() !== verFilter) continue;
      if (hostFilter && String(ev.hostname || '').toLowerCase() !== hostFilter) continue;
      if (nodeFilter && ev.nodeId !== nodeFilter) continue;
      if (installFilter && ev.installId !== installFilter) continue;
      if (fpFilter && ev.fingerprint !== fpFilter) continue;
      if (!Number.isNaN(fromMs) || !Number.isNaN(toMs)) {
        const ms = Date.parse(ev.ts || '');
        if (!Number.isNaN(fromMs) && ms < fromMs) continue;
        if (!Number.isNaN(toMs) && ms > toMs) continue;
      }
      if (qFilter) {
        const hay = `${ev.message || ''} ${ev.eventType || ''} ${ev.hostname || ''} ${ev.component || ''} ${ev.operatorUser || ''} ${ev.appVersion || ''}`.toLowerCase();
        if (!hay.includes(qFilter)) continue;
      }

      const lv = String(ev.level || 'info');
      const rl = String(ev.role || 'unknown');
      const ct = String(ev.category || 'system');
      byLevel[lv] = (byLevel[lv] || 0) + 1;
      byRole[rl] = (byRole[rl] || 0) + 1;
      byCategory[ct] = (byCategory[ct] || 0) + 1;

      if (!fpMap.has(evFp)) {
        fpMap.set(evFp, {
          fingerprint: evFp,
          category: ct,
          component: ev.component,
          eventType: ev.eventType,
          level: ev.level,
          count: 0,
          stations: new Set(),
          versions: new Set(),
          firstSeen: ev.ts,
          lastSeen: ev.ts,
          sampleMessage: ev.message
        });
      }
      const g = fpMap.get(evFp);
      g.count += 1;
      if (ev.ts && (!g.firstSeen || ev.ts < g.firstSeen)) g.firstSeen = ev.ts;
      if (ev.ts && (!g.lastSeen || ev.ts > g.lastSeen)) g.lastSeen = ev.ts;
      if (ev.installId || ev.nodeId || ev.hostname) {
        g.stations.add(ev.hostname || ev.nodeId || ev.installId);
      }
      if (ev.appVersion) g.versions.add(ev.appVersion);

      if (matched.length < limit) {
        matched.push(ev);
      }
    }

    const groups = Array.from(fpMap.values())
      .map((g) => {
        const allVers = fpGlobalVersions.get(g.fingerprint) || g.versions;
        const verList = Array.from(allVers);
        const isNewInCurrentVersion =
          (g.level === 'error' || g.level === 'fatal' || g.level === 'warn') &&
          verList.length === 1 &&
          verList[0] === this.appVersion;
        return {
          fingerprint: g.fingerprint,
          category: g.category,
          component: g.component,
          eventType: g.eventType,
          level: g.level,
          count: g.count,
          stationCount: g.stations.size,
          versions: verList,
          isNewInCurrentVersion,
          firstSeen: g.firstSeen,
          lastSeen: g.lastSeen,
          sampleMessage: g.sampleMessage
        };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 80);

    const versionHealth = Array.from(verStatsMap.values())
      .map((v) => ({
        version: v.version,
        stationCount: v.stations.size,
        crashStationCount: v.crashStations.size,
        crashEvents: v.crashEvents,
        errorEvents: v.errorEvents,
        updateApplied: v.updateApplied,
        updateFailed: v.updateFailed,
        crashFreePct:
          v.stations.size > 0
            ? Number((((v.stations.size - v.crashStations.size) / v.stations.size) * 100).toFixed(1))
            : 100
      }))
      .sort((a, b) => b.version.localeCompare(a.version));

    return {
      ok: true,
      total: all.length,
      matchedCount: matched.length,
      events: matched,
      stats: { byLevel, byRole, byCategory },
      groups,
      versionHealth,
      facets: {
        actors: Array.from(actorsSet).sort(),
        versions: Array.from(versionsSet).sort().reverse(),
        components: Array.from(componentsSet).sort(),
        categories: ['crash', 'update', 'boot', 'ssh', 'auth', 'ui', 'system']
      }
    };
  }

  exportEventsCsv(filters = {}) {
    const { buildCsvString } = require('./csv');
    const qRes = this.query({ ...filters, limit: 50000, maxLimit: 50000 });
    const headers = [
      'DataHora_ISO',
      'Severidade',
      'Categoria',
      'Componente',
      'Tipo_Evento',
      'Assinatura_Fingerprint',
      'Versao_App',
      'Edicao_Role',
      'Hostname_Estacao',
      'IP_Estacao',
      'Operador',
      'Node_ID',
      'Install_ID',
      'Boot_ID',
      'PID',
      'SO',
      'Mensagem',
      'Dados_JSON'
    ];
    const rows = qRes.events.map((e) => [
      e.ts,
      e.level,
      e.category,
      e.component,
      e.eventType,
      e.fingerprint,
      e.appVersion,
      e.role,
      e.hostname,
      e.clientIp,
      e.operatorUser,
      e.nodeId,
      e.installId,
      e.bootId,
      e.pid || '',
      e.os,
      e.message,
      e.data && Object.keys(e.data).length > 0 ? JSON.stringify(e.data) : ''
    ]);
    return buildCsvString(headers, rows, { includeBom: true });
  }

  exportGroupsCsv(filters = {}) {
    const { buildCsvString } = require('./csv');
    const qRes = this.query({ ...filters, limit: 50000, maxLimit: 50000 });
    const headers = [
      'Assinatura_Fingerprint',
      'Novo_Na_Versao_Atual',
      'Severidade',
      'Categoria',
      'Componente',
      'Tipo_Evento',
      'Ocorrencias',
      'Estacoes_Afetadas',
      'Versoes',
      'Primeira_Ocorrencia_ISO',
      'Ultima_Ocorrencia_ISO',
      'Mensagem_Exemplo'
    ];
    const rows = qRes.groups.map((g) => [
      g.fingerprint,
      g.isNewInCurrentVersion ? 'SIM' : 'NAO',
      g.level,
      g.category,
      g.component,
      g.eventType,
      g.count,
      g.stationCount,
      Array.isArray(g.versions) ? g.versions.join(' | ') : '',
      g.firstSeen,
      g.lastSeen,
      g.sampleMessage
    ]);
    return buildCsvString(headers, rows, { includeBom: true });
  }

  exportBundle({ serverInfo = {}, nodes = [], limit = 600 } = {}) {
    const qRes = this.query({ limit });
    return {
      schema: 1,
      generatedAt: new Date().toISOString(),
      serverInfo: sanitizeTelemetryValue(serverInfo),
      nodes: sanitizeTelemetryValue(nodes),
      stats: qRes.stats,
      groups: qRes.groups,
      events: qRes.events
    };
  }
}

module.exports = { TelemetryCollector };
