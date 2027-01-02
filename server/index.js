const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const dgram = require('dgram');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const v8 = require('v8');
const { execFile } = require('child_process');
const express = require('express');
const cors = require('cors');
const { WebSocketServer } = require('ws');
const { Client: SshClient } = require('ssh2');

const {
  DATA_DIR,
  DEFAULT_CLUSTER,
  DEFAULT_PRESETS,
  DEFAULT_ACCESS_CONTROL,
  DEFAULT_NETWORK,
  DEFAULT_ALARMS,
  DEFAULT_BACKUP_SCHEDULE,
  normalizeClusterConfig,
  normalizeReleaseRepoConfig,
  normalizeAuditConfig,
  normalizePreset,
  normalizeAccessControlConfig,
  normalizeAccessProfileName,
  deriveDefaultOltAlias,
  normalizeNetworkConfig,
  normalizeAlarmsConfig,
  normalizeBackupScheduleConfig,
  hashPortalPassword,
  verifyPortalPassword,
  loadConfig,
  loadConfigIfChanged,
  createManualConfigBackup,
  restoreConfigBackup,
  saveConfig,
  listConfigBackups,
  sanitizeConfigForClient,
  loadLayout,
  saveLayout,
  getMachineSecret,
  deriveKey,
  encryptSecret,
  decryptSecret
} = require('./store');
const { listBackupFiles } = require('./cache');
const { getSqliteStore, getNodeSqliteRequirementStatus } = require('./sqliteStore');
const { loadTlsOptions } = require('./tls');
const { writeCsvStream, buildCsvString, makeExportFilename } = require('./csv');
const { AuditLogger } = require('./auditLog');
const { TelemetryCollector } = require('./telemetry');
const { AlarmManager } = require('./alarms');
const { OutageCorrelator } = require('./outageCorrelator');
const { analyzeNetworkAnomalies } = require('./anomalyEngine');
const { MaintenanceScheduler } = require('./maintenance');
const { redactUrlSecrets } = require('./redact');
const {
  OperatorAuthManager,
  sanitizeOperator,
  extractClientIp,
  isPrivilegedRole,
  hasNocPrivilege,
  hasServerAdminPrivilege,
  PARKS_SSH_ALGORITHMS
} = require('./auth');
const { ClusterSyncManager, decryptPassiveVault } = require('./clusterSync');
const { getCurrentManifest, registerReleaseRoutes } = require('./releases');
const { isBlockedCommand, PARKS_MACROS } = require('./parksCli');
const {
  PARKS_CLI_CATALOG,
  classifyCommandsRisk,
  extractBackupRestorePlan
} = require('./parksCommandCatalog');
const { ParksPoller } = require('./poller');
const {
  hasVoalleSync,
  hasHubSync,
  VoalleCacheManager,
  correlateVoalleWithParks,
  VoalleBrowserBridge,
  VoalleSyncWorker,
  HubClient,
  HubSyncWorker
} = require('./optionalConnectors');
const { ApiKeyManager } = require('./apiKeys');
const { NetworkAnalyzer } = require('./networkAnalyzer');

const PORT = parseInt(process.env.UNM_PORT || '18200', 10);
const DIST_DIR = process.env.UNM_DIST_DIR || path.join(__dirname, '..', 'web', 'dist');
const APP_VERSION = (() => {
  try {
    const verPaths = [
      path.join(__dirname, '..', 'VERSION'),
      path.join(path.dirname(process.execPath), 'VERSION'),
      path.join(path.dirname(process.execPath), '_internal', 'VERSION')
    ];
    for (const vp of verPaths) {
      if (fs.existsSync(vp)) {
        const raw = fs.readFileSync(vp, 'utf8').trim();
        if (/^\d+\.\d+\.\d+/.test(raw)) return raw;
      }
    }
  } catch {}
  return '3.5.0';
})();
const APP_BUILD_ID = (() => {
  try {
    const bidPaths = [
      path.join(__dirname, '..', 'BUILD_ID'),
      path.join(path.dirname(process.execPath), 'BUILD_ID'),
      path.join(path.dirname(process.execPath), '_internal', 'BUILD_ID')
    ];
    for (const bp of bidPaths) {
      if (fs.existsSync(bp)) {
        const raw = fs.readFileSync(bp, 'utf8').trim();
        if (raw) return raw.slice(0, 64);
      }
    }
  } catch {}
  return APP_VERSION;
})();
const SERVER_BEACON_MAGIC = 'PARKSNM_SRV_BEACON_V1';
const ADMIN_ANNOUNCE_MAGIC = 'PARKSNM_ADM_ANNOUNCE_V1';
const RAW_ROLE = String(process.env.UNM_ROLE || process.env.PARKSNM_ROLE || 'admin').trim().toLowerCase();
const ROLE = RAW_ROLE === 'server' ? 'server' : RAW_ROLE === 'backup' ? 'backup' : 'admin';
const INSTANCE_ID = crypto.randomUUID();
const BIND_HOST = ROLE === 'backup' ? '127.0.0.1' : process.env.UNM_HOST || '0.0.0.0';
let config = loadConfig();
const DISCOVERY_DISABLED =
  process.env.UNM_DISABLE_DISCOVERY === '1' ||
  Boolean(config?.network?.disableDiscovery) ||
  parseInt(process.env.UNM_DISCOVERY_PORT || '18201', 10) <= 0;
const SERVING_LAN = (ROLE === 'server' || ROLE === 'admin') && BIND_HOST === '0.0.0.0' && !DISCOVERY_DISABLED;
const TIER = ROLE === 'server' ? 1 : ROLE === 'admin' ? 2 : 3;
const DISCOVERY_PORT = parseInt(process.env.UNM_DISCOVERY_PORT || '18201', 10);
const CTL_AUTH_FILE = path.join(DATA_DIR, '.ctl-auth.json');
const CTL_TOKEN = crypto.randomBytes(24).toString('hex');

let vaultKeySession = null;
let mirroredPassiveCreds = null;
let detectedPrimaryServerUrl = '';
let detectedPrimaryServerTs = 0;

function refreshMirroredPassiveCreds() {
  if (ROLE === 'backup') {
    mirroredPassiveCreds = null;
    return;
  }
  const enc = String(config.clusterPassiveVault || '').trim();
  const token = String(config.releaseRepo?.clusterUpdateToken || '').trim();
  if (enc && token) {
    mirroredPassiveCreds = decryptPassiveVault(enc, token);
  } else {
    mirroredPassiveCreds = null;
  }
}

refreshMirroredPassiveCreds();

function tryAutoUnlock() {
  if (!config.vaultCheck) {
    vaultKeySession = null;
    return true;
  }
  if (config.autoUnlockWrap && config.vaultSalt) {
    const machineKey = deriveKey(getMachineSecret(), config.vaultSalt);
    const masterPwd = decryptSecret(config.autoUnlockWrap, machineKey);
    if (masterPwd) {
      const candidateKey = deriveKey(masterPwd, config.vaultSalt);
      if (decryptSecret(config.vaultCheck, candidateKey) === 'PARKSNM_OK') {
        vaultKeySession = candidateKey;
        return true;
      }
    }
  }
  return false;
}

tryAutoUnlock();

function isVaultUnlocked() {
  if (!config.vaultCheck) return true;
  return Boolean(vaultKeySession && decryptSecret(config.vaultCheck, vaultKeySession) === 'PARKSNM_OK');
}

function getVaultMeta() {
  return {
    name: config.cityName || 'Rede Unificada',
    unlocked: isVaultUnlocked(),
    needsCustomMaster: Boolean(config.vaultCheck && !isVaultUnlocked())
  };
}

const app = express();
app.disable('x-powered-by');
if (process.env.UNM_TRUST_PROXY === '1' || config?.network?.trustProxy) {
  app.set('trust proxy', 1);
}
const httpApiLatenciesMs = [];
function recordHttpApiLatency(ms) {
  if (!Number.isFinite(ms) || ms < 0) return;
  httpApiLatenciesMs.push(ms);
  if (httpApiLatenciesMs.length > 400) {
    httpApiLatenciesMs.splice(0, httpApiLatenciesMs.length - 400);
  }
}
function computeLatencyPercentiles(arr = []) {
  const s = arr.slice().sort((a, b) => a - b);
  if (s.length === 0) return { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  const pick = (q) => Number(s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(2));
  return { count: s.length, p50Ms: pick(0.5), p95Ms: pick(0.95), p99Ms: pick(0.99) };
}
app.use(
  cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true);
      if (/^https?:\/\/(127\.0\.0\.1|localhost|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i.test(origin)) {
        return cb(null, true);
      }
      return cb(null, false);
    }
  })
);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: ws: wss:; frame-ancestors 'self'; object-src 'none'");
  if (SERVER_TLS_ACTIVE || req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  const t0 = performance.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api/')) {
      recordHttpApiLatency(performance.now() - t0);
    }
  });
  next();
});
app.use(express.json({ limit: '6mb' }));
const apiKeyManager = new ApiKeyManager({ sqliteStore: getSqliteStore(DATA_DIR) });
// Hard-block scoped integration API keys from any internal/admin/SSH/CLI route outside /api/v1/*
app.use((req, res, next) => {
  const rawKey = apiKeyManager.extractRawKey(req);
  if (rawKey && !req.path.startsWith('/api/v1/')) {
    return res.status(403).json({
      ok: false,
      error: 'API keys (/api/v1/*) não possuem permissão para rotas operacionais internas ou SSH/CLI.'
    });
  }
  return next();
});
app.use('/api', (req, res, next) => {
  const origJson = res.json.bind(res);
  res.json = (data) => {
    if (res.headersSent) return res;
    const jsonStr = JSON.stringify(data);
    const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
    if (!/\bgzip\b/.test(ae) || Buffer.byteLength(jsonStr, 'utf8') < 2048) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.send(jsonStr);
    }
    try {
      const gz = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 6 });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(gz.length));
      return res.end(gz);
    } catch {
      return origJson(data);
    }
  };
  next();
});

function getCombinedOlts() {
  const unlocked = isVaultUnlocked();
  return (config.customOlts || []).map((c) => {
    const plainPwd = decryptSecret(c.password || '', vaultKeySession);
    return {
      id: c.id,
      name: c.name,
      alias: c.alias || '',
      domain: config.cityName || 'Rede Unificada',
      originGroup: c.originGroup || 'Rede Unificada',
      host: (c.host || '').trim(),
      port: parseInt(c.port || '22', 10) || 22,
      protocol: 'SSH2',
      username: c.username || '',
      _decryptedPassword: unlocked ? plainPwd : '',
      hasEncryptedPassword: Boolean(c.password),
      passwordLocked: Boolean(!unlocked && (c.password || config.universalPassword)),
      notes: c.notes || '',
      source: 'custom'
    };
  });
}

function resolveCreds(olt) {
  const unlocked = isVaultUnlocked();
  const ov = (config.oltOverrides && config.oltOverrides[olt.id]) || {};
  const ovPass = unlocked ? decryptSecret(ov.customPassword || '', vaultKeySession) : '';
  const oltPass = unlocked ? olt._decryptedPassword || '' : '';
  const uniPass = unlocked ? decryptSecret(config.universalPassword || '', vaultKeySession) : '';

  const mOv = mirroredPassiveCreds?.overrides?.[olt.id] || {};
  const mOltPass = mirroredPassiveCreds?.oltPasswords?.[olt.id] || '';
  const mUniUser = mirroredPassiveCreds?.universalUsername || '';
  const mUniPass = mirroredPassiveCreds?.universalPassword || '';

  const username =
    ov.customUsername ||
    olt.username ||
    config.universalUsername ||
    mOv.customUsername ||
    mUniUser ||
    '';
  const password =
    ovPass ||
    oltPass ||
    uniPass ||
    mOv.customPassword ||
    mOltPass ||
    mUniPass ||
    '';

  let credSource = 'none';
  if (ov.customUsername || ov.customPassword) credSource = 'override';
  else if (olt._decryptedPassword || olt.hasEncryptedPassword) credSource = 'custom';
  else if (config.universalUsername && config.universalPassword) credSource = 'universal';
  else if (mOv.customPassword || mOltPass || mUniPass) credSource = 'mirrored-passive';

  return { username, password, credSource };
}

function getPublicOlts(hasOperatorSession = false) {
  const city = config.cityName || 'Rede Unificada';
  return getCombinedOlts().map((o) => {
    const ov = config.oltOverrides?.[o.id] || {};
    const creds = resolveCreds(o);
    const alias = String(ov.alias || o.alias || deriveDefaultOltAlias(o.name, o.originGroup) || o.name).trim();
    const displayName = alias && alias.toUpperCase() !== String(o.name || '').toUpperCase() ? `${alias} (${o.name})` : o.name;
    return {
      id: o.id,
      name: o.name,
      alias,
      displayName,
      city,
      originGroup: o.originGroup || '',
      host: o.host,
      port: o.port,
      username: creds.username,
      hasPassword: Boolean(creds.password || hasOperatorSession),
      credSource: creds.credSource,
      passwordLocked: Boolean(o.passwordLocked),
      hasCustomSnmpCommunity: Boolean(ov.customSnmpCommunity),
      source: 'custom',
      notes: ov.notes !== undefined ? ov.notes : o.notes || ''
    };
  });
}

function resolveSnmpCommunity(olt) {
  const ov = (config.oltOverrides && olt && config.oltOverrides[olt.id]) || {};
  if (isVaultUnlocked()) {
    const ovComm = decryptSecret(ov.customSnmpCommunity || '', vaultKeySession);
    if (ovComm) return ovComm;
    const globalComm = decryptSecret(config.snmpCommunity || '', vaultKeySession);
    if (globalComm) return globalComm;
  }
  const mOvComm = mirroredPassiveCreds?.overrides?.[olt?.id]?.customSnmpCommunity || '';
  if (mOvComm) return mOvComm;
  return mirroredPassiveCreds?.snmpCommunity || '';
}

function getPassiveSecretsPayload() {
  if (!isVaultUnlocked()) return null;
  const uniPass = decryptSecret(config.universalPassword || '', vaultKeySession);
  const snmpComm = decryptSecret(config.snmpCommunity || '', vaultKeySession);
  const oltPasswords = {};
  for (const o of config.customOlts || []) {
    const p = decryptSecret(o.password || '', vaultKeySession);
    if (p) oltPasswords[o.id] = p;
  }
  const overrides = {};
  for (const [id, ov] of Object.entries(config.oltOverrides || {})) {
    const cp = decryptSecret(ov.customPassword || '', vaultKeySession);
    const cs = decryptSecret(ov.customSnmpCommunity || '', vaultKeySession);
    if (ov.customUsername || cp || cs) {
      overrides[id] = {
        customUsername: ov.customUsername || '',
        customPassword: cp || '',
        customSnmpCommunity: cs || ''
      };
    }
  }
  return {
    universalUsername: config.universalUsername || '',
    universalPassword: uniPass || '',
    snmpCommunity: snmpComm || '',
    oltPasswords,
    overrides
  };
}

function _createHttpOrHttpsServer() {
  try {
    const tlsOpts = loadTlsOptions(DATA_DIR, config?.network || {});
    if (tlsOpts.enabled && tlsOpts.cert && tlsOpts.key) {
      return {
        srv: https.createServer(
          {
            cert: tlsOpts.cert,
            key: tlsOpts.key
          },
          app
        ),
        tls: true,
        certPem: tlsOpts.certPem || String(tlsOpts.cert || '')
      };
    }
  } catch (err) {
    console.error(`[ParksNM][WARN] Falha ao inicializar TLS nativo: ${err?.message || err}`);
  }
  return { srv: http.createServer(app), tls: false, certPem: '' };
}

const { srv: server, tls: SERVER_TLS_ACTIVE, certPem: SERVER_TLS_CERT_PEM } = _createHttpOrHttpsServer();
const eventWss = new WebSocketServer({ noServer: true });
const sshWss = new WebSocketServer({ noServer: true });
const activeSshSessions = new Set();

let wsEventSeq = 0;
let snapshotSeq = 0;
let _lastCpuSample = { usage: process.cpuUsage(), tsNs: process.hrtime.bigint() };
const _cpuCount = Math.max(1, (os.cpus() || []).length);

function sampleProcessCpuPct() {
  const nowNs = process.hrtime.bigint();
  const curUsage = process.cpuUsage();
  const elapsedUs = Number(nowNs - _lastCpuSample.tsNs) / 1000;
  if (elapsedUs >= 500000) {
    const dUser = curUsage.user - _lastCpuSample.usage.user;
    const dSys = curUsage.system - _lastCpuSample.usage.system;
    const pct = Math.max(0, Math.min(100 * _cpuCount, ((dUser + dSys) / elapsedUs) * 100));
    _lastCpuSample = { usage: curUsage, tsNs: nowNs, lastPct: Number(pct.toFixed(1)) };
  }
  return _lastCpuSample.lastPct ?? 0;
}

const sseClients = new Set();
let sseEventSeq = 0;

function broadcastSseEvent(eventName, payload) {
  if (sseClients.size === 0) return;
  sseEventSeq += 1;
  const frame = `id: ${sseEventSeq}\nevent: ${eventName}\ndata: ${JSON.stringify({ ...payload, eventId: sseEventSeq, serverTs: new Date().toISOString() })}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(frame);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

function broadcastEvent(payload) {
  if (payload && typeof payload === 'object') {
    if (payload.type === 'outage-incident') {
      const inc = payload.incident;
      const evType =
        payload.action === 'resolved' || inc?.resolvedAt
          ? 'massive.resolved'
          : inc?.manuallyConfirmed
          ? 'massive.confirmed'
          : 'massive.possible';
      broadcastSseEvent(evType, { incident: inc });
    } else if (payload.type === 'manual-notes-updated' || payload.type === 'annotations-delta') {
      broadcastSseEvent('annotation.updated', { note: payload.note || payload.annotation || null, deletedId: payload.deletedId || null });
    }
  }
  if (eventWss.clients.size === 0) return;
  const enriched =
    payload && typeof payload === 'object'
      ? {
          ...payload,
          seq: payload.seq ?? ++wsEventSeq,
          serverTs: payload.serverTs || new Date().toISOString()
        }
      : payload;
  const msg = JSON.stringify(enriched);
  for (const client of eventWss.clients) {
    if (client.readyState === 1) client.send(msg);
  }
}

function pushWsToNode(targetNodeId, targetIp = '', payload = {}) {
  const cleanNode = String(targetNodeId || '').trim();
  const cleanIp = String(targetIp || '').trim();
  const msg = JSON.stringify(payload);
  let delivered = 0;
  for (const client of eventWss.clients) {
    if (client.readyState !== 1) continue;
    const meta = client._parksnm || {};
    const matchNode = Boolean(cleanNode && meta.nodeId === cleanNode);
    const matchIp = Boolean(!meta.nodeId && cleanIp && meta.clientIp === cleanIp);
    if (matchNode || matchIp) {
      try {
        client.send(msg);
        delivered += 1;
      } catch {}
    }
  }
  return delivered;
}

function disconnectNodeSsh(targetNodeId, targetIp = '', reason = 'Repouso', matchToken = '') {
  const cleanNode = String(targetNodeId || '').trim();
  const cleanIp = String(targetIp || '').trim();
  const cleanTok = String(matchToken || '').trim();
  let closed = 0;
  for (const sess of Array.from(activeSshSessions)) {
    const matched = cleanTok
      ? sess.sessionToken === cleanTok
      : Boolean(
          (cleanNode && sess.nodeId === cleanNode) ||
            (!sess.nodeId && cleanIp && sess.clientIp === cleanIp)
        );
    if (!matched) continue;
    try {
      if (sess.ws.readyState === 1) {
        sess.ws.send(
          JSON.stringify({
            type: 'output',
            data: `\r\n\x1b[33m[ParksNM] Sessão encerrada (${reason}) — conexão SSH liberada.\x1b[0m\r\n`
          })
        );
        sess.ws.close();
      }
    } catch {}
    try {
      sess.conn.end();
    } catch {}
    activeSshSessions.delete(sess);
    closed += 1;
  }
  return closed;
}

const auditLogger = new AuditLogger({
  dataDir: DATA_DIR,
  getRetentionDays: () => config.audit?.retentionDays || 30,
  serverRole: ROLE,
  serverHost: os.hostname(),
  onEntry: (entry) => broadcastEvent({ type: 'audit-entry', entry })
});
auditLogger.startCleanupTimer();

const telemetryCollector = new TelemetryCollector({
  dataDir: DATA_DIR,
  serverRole: ROLE,
  serverHost: os.hostname(),
  appVersion: APP_VERSION,
  onAlert: (alert) => broadcastEvent({ type: 'telemetry-alert', alert })
});

const alarmManager = new AlarmManager({
  dataDir: DATA_DIR,
  getConfig: () => config,
  saveConfig: (nextCfg) => {
    config = nextCfg;
    saveConfig(nextCfg);
    broadcastInventory();
  },
  decryptSecret,
  getVaultKey: () => vaultKeySession,
  onAlarm: (ev) => broadcastEvent({ type: 'alarm-event', alarm: ev })
});

const outageCorrelator = new OutageCorrelator({
  dataDir: DATA_DIR,
  getOlts: () => getCombinedOlts(),
  getConfig: () => config,
  onIncident: (payload) => {
    broadcastEvent({ type: 'outage-incident', ...payload });
    try {
      broadcastEvent({
        type: 'outage-radar-delta',
        outageRadar: outageCorrelator.getRadar({
          olts: getCombinedOlts(),
          maintenanceScheduler: typeof maintenanceScheduler !== 'undefined' ? maintenanceScheduler : null
        })
      });
    } catch {}
  }
});

const poller = new ParksPoller({
  getOlts: () => getCombinedOlts(),
  getConfig: () => config,
  resolveCreds,
  resolveSnmpCommunity,
  alarmManager,
  outageCorrelator,
  dataDir: DATA_DIR,
  sqliteStore: getSqliteStore(DATA_DIR),
  role: ROLE,
  onUpdate: (snapshot) => {
    snapshotSeq += 1;
    broadcastEvent({ type: 'snapshot', snapshotSeq, data: snapshot });
  },
  onDelta: (delta) => {
    snapshotSeq += 1;
    broadcastEvent({ type: 'snapshot-delta', snapshotSeq, data: delta });
  }
});

function getInternalServerHealth() {
  const mem = process.memoryUsage();
  const heapStats = v8.getHeapStatistics();
  const sql = getSqliteStore(DATA_DIR);
  const stHealth = sql?.getHealthSummary ? sql.getHealthSummary() : {};
  const syncHealth = poller.getSyncHealth ? poller.getSyncHealth() : {};
  const voalleWorker =
    typeof voalleSyncWorker !== 'undefined' && voalleSyncWorker?.getStatus ? voalleSyncWorker.getStatus() : null;
  const hubWorker =
    typeof hubSyncWorker !== 'undefined' && hubSyncWorker?.getStatus ? hubSyncWorker.getStatus() : null;
  const autonomous =
    typeof networkAnalyzer !== 'undefined' && networkAnalyzer?.getSummary ? networkAnalyzer.getSummary() : null;
  const sshPool = typeof poller?.sshPool?.getStats === 'function' ? poller.sshPool.getStats() : null;
  const pollerPerf = typeof poller?.getLatencyStats === 'function' ? poller.getLatencyStats() : {};
  const repLagSec =
    typeof clusterSync?.getReplicationLagSec === 'function'
      ? clusterSync.getReplicationLagSec()
      : null;
  return {
    ok: true,
    hostname: os.hostname(),
    role: ROLE,
    version: APP_VERSION,
    buildId: APP_BUILD_ID,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    cpuPct: sampleProcessCpuPct(),
    loadAvg1m: Number((os.loadavg()?.[0] || 0).toFixed(2)),
    integrations: {
      voalleSync: Boolean(hasVoalleSync),
      hubSync: Boolean(hasHubSync)
    },
    memory: {
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
      heapLimitMb: Math.round(((heapStats.heap_size_limit || 0) / (1024 * 1024)) * 10) / 10,
      externalMb: Math.round((mem.external / (1024 * 1024)) * 10) / 10
    },
    sqlite: {
      available: Boolean(stHealth.available),
      engine: stHealth.engine || 'json-fallback',
      walActive: Boolean(stHealth.walActive),
      schemaVersion: Number(stHealth.schemaVersion || 0),
      ftsAvailable: Boolean(stHealth.ftsAvailable),
      dbMb: Math.round(((Number(stHealth.dbBytes || 0)) / (1024 * 1024)) * 100) / 100,
      walMb: Math.round(((Number(stHealth.walBytes || 0)) / (1024 * 1024)) * 100) / 100,
      dropEventsCount: Number(stHealth.dropEventsCount || 0)
    },
    stream: {
      wsClients: eventWss.clients.size,
      sseClients: sseClients.size,
      wsEventSeq,
      snapshotSeq,
      wsDeltaCount: Number(syncHealth.wsDeltaCount || 0)
    },
    sshPool,
    latencyMetrics: {
      httpApi: computeLatencyPercentiles(httpApiLatenciesMs),
      sqliteQuery: stHealth.queryLatency || { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 },
      sshCmd: pollerPerf.sshCmd || { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 },
      snmpPoll: pollerPerf.snmpPoll || { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 }
    },
    replicationLagSec: repLagSec,
    voalleWorker,
    hubWorker,
    autonomous,
    collectedAt: new Date().toISOString()
  };
}

const voalleCache =
  hasVoalleSync && VoalleCacheManager
    ? new VoalleCacheManager({
        sqliteStore: getSqliteStore(DATA_DIR),
        dataDir: DATA_DIR
      })
    : null;
const voalleBridge =
  hasVoalleSync && VoalleBrowserBridge
    ? new VoalleBrowserBridge({
        dataDir: DATA_DIR,
        encryptSecret,
        decryptSecret,
        getMachineSecret
      })
    : null;

const maintenanceScheduler = new MaintenanceScheduler({
  dataDir: DATA_DIR,
  role: ROLE,
  getConfig: () => config,
  getOlts: () => getCombinedOlts(),
  poller,
  auditLogger,
  machineSecret: getMachineSecret(),
  voalleCache,
  saveConfig: (nextCfg) => {
    config = nextCfg;
    saveConfig(nextCfg);
    refreshMirroredPassiveCreds();
    broadcastInventory();
  },
  broadcastEvent
});

poller.onuTracker?.setVoalleCache?.(voalleCache);
alarmManager.setVoalleCache?.(voalleCache);
alarmManager.isScopeMutedExternal = (oltId, iface) => maintenanceScheduler.isScopeMuted(oltId, iface);
outageCorrelator.setDependencies?.({
  onuTracker: poller.onuTracker,
  voalleCache,
  alarmManager,
  maintenanceScheduler
});

const voalleSyncWorker =
  hasVoalleSync && VoalleSyncWorker && voalleBridge && voalleCache
    ? new VoalleSyncWorker({
        dataDir: DATA_DIR,
        role: ROLE,
        voalleBridge,
        voalleCache,
        getOnuRecords: () => poller.onuTracker?.onus || {},
        encryptSecret,
        decryptSecret,
        getMachineSecret,
        onStatusChange: (st) => broadcastEvent({ type: 'voalle-worker-status', voalleWorker: st })
      })
    : null;

const hubSyncWorker =
  hasHubSync && HubSyncWorker
    ? new HubSyncWorker({
        dataDir: DATA_DIR,
        role: ROLE,
        sqliteStore: getSqliteStore(DATA_DIR),
        encryptSecret,
        decryptSecret,
        getMachineSecret,
        onStatusChange: (st) => broadcastEvent({ type: 'hub-status-delta', hubWorker: st })
      })
    : null;

const networkAnalyzer = new NetworkAnalyzer({
  sqliteStore: getSqliteStore(DATA_DIR),
  onuTracker: poller.onuTracker,
  outageCorrelator,
  voalleCache,
  getStatesMap: () => poller.getStatesMap(),
  onFindingsUpdated: (ev) => broadcastSseEvent('finding.opened', ev)
});

process.on('uncaughtExceptionMonitor', (err) => {
  telemetryCollector.recordSyncCrash(err, 'uncaughtException');
});
process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason || 'Unhandled Rejection'));
  telemetryCollector.recordSyncCrash(err, 'unhandledRejection');
});

function revokeSessionResources(sessionToken, reason = 'Sessão encerrada') {
  const cleanTok = String(sessionToken || '').trim();
  if (!cleanTok) return;
  try {
    disconnectNodeSsh('', '', reason, cleanTok);
  } catch {}
  for (const client of eventWss.clients) {
    if (client._parksnm?.sessionToken === cleanTok) {
      try {
        if (client.readyState === 1) {
          client.send(JSON.stringify({ type: 'session_revoked', reason }));
        }
        setTimeout(() => {
          try {
            if (client.readyState <= 1) client.close(4001, reason.slice(0, 100));
          } catch {}
        }, 80).unref();
      } catch {}
    }
  }
}

let clusterSync = null;

const operatorAuth = new OperatorAuthManager({
  getConfig: () => config,
  getOlts: () => getCombinedOlts(),
  getOltStates: () => poller.getStatesMap(),
  auditLogger,
  dataDir: DATA_DIR,
  getMachineSecret,
  serverRole: ROLE,
  hasValidClusterToken: (req) => Boolean(clusterSync?._hasValidClusterToken?.(req)),
  onSessionRevoked: (tok, sess, reason) => {
    revokeSessionResources(tok, reason);
    telemetryCollector.emitBackend('auth', 'SESSION_REVOKED', 'info', reason || 'Sessão encerrada', {
      nodeId: sess?.nodeId || '',
      originRole: sess?.originRole || '',
      operatorUser: sess?.username || ''
    });
  },
  onBeforeVerifyOlt: async (olt) => {
    if (poller?.sshPool && olt?.id) {
      await poller.sshPool.closeOltAndWait(olt.id, 500);
    }
  }
});

clusterSync = new ClusterSyncManager({
  dataDir: DATA_DIR,
  appVersion: APP_VERSION,
  role: ROLE,
  getConfig: () => config,
  saveConfig: (nextCfg) => {
    config = nextCfg;
    saveConfig(nextCfg);
    refreshMirroredPassiveCreds();
  },
  loadLayout,
  saveLayout,
  getServerInfo: () => getServerInfo(),
  poller,
  auditLogger,
  operatorAuth,
  disconnectNodeSsh,
  getActiveSshSessions: () => Array.from(activeSshSessions),
  pushWsToNode,
  getPassiveSecretsPayload,
  reloadInventory: (reason) => reloadInventory(reason),
  broadcastEvent
});

const requireOp = (req, res, next) => operatorAuth.requireOperator(req, res, next);
const requireWriteOp = (req, res, next) => operatorAuth.requireWriteAccess(req, res, next);
const requireNocOrAdmin = (req, res, next) => operatorAuth.requireNocOrAdmin(req, res, next);

function auditAction(req, fields = {}) {
  const op = req?.operator || null;
  const fallbackOrigin = ROLE === 'server' ? 'server' : ROLE === 'backup' ? 'backup' : 'admin';
  return auditLogger.record({
    actorUser: op?.username || fields.actorUser || 'sistema',
    actorProfile: op?.profile || fields.actorProfile || '',
    riskLevel: fields.riskLevel || '',
    sshAccountUsed: fields.sshAccountUsed !== undefined ? fields.sshAccountUsed : op?.username || '',
    clientIp: extractClientIp(req) || op?.clientIp || '',
    workstationHost: op?.workstationHost || fields.workstationHost || '',
    workstationUser: op?.workstationUser || fields.workstationUser || '',
    originRole: op?.originRole || fields.originRole || fallbackOrigin,
    ...fields
  });
}

function broadcastInventory() {
  broadcastEvent({
    type: 'inventory',
    data: {
      meta: getVaultMeta(),
      error: null,
      olts: getPublicOlts(operatorAuth.listActiveSessions().length > 0),
      snapshot: poller.getSnapshot(),
      config: sanitizeConfigForClient(config, isVaultUnlocked()),
      serverInfo: getServerInfo()
    }
  });
}

function reloadInventory(reason = 'manual') {
  poller.addTaskLog(
    'ok',
    'ParksNM',
    'Inventário',
    `Sincronização (${reason}): ${getCombinedOlts().length} OLTs na rede unificada`
  );
  broadcastInventory();
  if (ROLE !== 'backup') {
    poller.runPingSweep();
  }
}

function getLocalIpv4List() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const ifaces of Object.values(nets || {})) {
    for (const addr of ifaces || []) {
      if (addr && addr.family === 'IPv4' && !addr.internal && !String(addr.address || '').startsWith('169.254.')) {
        ips.push(addr.address);
      }
    }
  }
  return Array.from(new Set(ips));
}

function getLocalMacList() {
  const nets = os.networkInterfaces();
  const macs = [];
  for (const ifaces of Object.values(nets || {})) {
    for (const addr of ifaces || []) {
      if (!addr || addr.internal) continue;
      const mac = String(addr.mac || '')
        .trim()
        .toUpperCase()
        .replace(/:/g, '-');
      if (mac && mac !== '00-00-00-00-00-00' && /^[0-9A-F]{2}(-[0-9A-F]{2}){5}$/.test(mac)) {
        macs.push(mac);
      }
    }
  }
  return Array.from(new Set(macs));
}

function getPublicServerInfo() {
  return {
    role: ROLE,
    tier: TIER,
    version: APP_VERSION,
    tls: SERVER_TLS_ACTIVE,
    initialized: Boolean(config.initialized),
    downloadsPath: '/downloads',
    webConsoleEnabled: config.webConsole?.enabled !== false,
    integrations: {
      voalleSync: Boolean(hasVoalleSync),
      hubSync: Boolean(hasHubSync)
    }
  };
}

function isRequestAuthenticatedForMetadata(req) {
  if (!req) return false;
  if (operatorAuth.getSessionFromRequest(req)) return true;
  if (clusterSync?._hasValidClusterToken?.(req)) return true;
  if (_isCtlRequestAuthorized(req)) return true;
  return false;
}

function getServerInfo() {
  const manifest = getCurrentManifest(DATA_DIR, APP_VERSION);
  return {
    role: ROLE,
    tier: TIER,
    tls: SERVER_TLS_ACTIVE,
    servingLan: SERVING_LAN,
    pollingProfile: ROLE,
    instanceId: INSTANCE_ID,
    version: APP_VERSION,
    buildId: APP_BUILD_ID,
    initialized: Boolean(config.initialized),
    serverAccountConfigured: Boolean(
      (config.universalUsername && config.universalPassword) ||
        (mirroredPassiveCreds?.universalUsername && mirroredPassiveCreds?.universalPassword)
    ),
    serverAccountUsername: String(
      config.universalUsername || mirroredPassiveCreds?.universalUsername || ''
    ),
    minClientVersion: manifest?.minVersion || null,
    latestReleaseVersion: manifest?.version || APP_VERSION,
    downloadsPath: '/downloads',
    webConsoleEnabled: config.webConsole?.enabled !== false,
    integrations: {
      voalleSync: Boolean(hasVoalleSync),
      hubSync: Boolean(hasHubSync)
    },
    primaryServerActiveUrl: ROLE === 'admin' && detectedPrimaryServerUrl ? detectedPrimaryServerUrl : null,
    repoDisabledByPrimaryServer: Boolean(ROLE === 'admin' && detectedPrimaryServerUrl),
    hostname: os.hostname(),
    macs: getLocalMacList(),
    host: BIND_HOST,
    port: PORT,
    oltsCount: getCombinedOlts().length,
    clientsCount: typeof eventWss !== 'undefined' ? eventWss.clients.size : 0,
    connectedNodesCount: typeof clusterSync !== 'undefined' ? clusterSync.getConnectedNodesCount() : 0,
    revisions: typeof clusterSync !== 'undefined' ? clusterSync.getRevisions() : null,
    syncHealth:
      typeof poller !== 'undefined' && typeof poller.getSyncHealth === 'function'
        ? poller.getSyncHealth()
        : null,
    ips: getLocalIpv4List(),
    cluster: {
      ...DEFAULT_CLUSTER,
      ...(config.cluster || {})
    }
  };
}

function buildDetailedHealthPayload() {
  const mem = process.memoryUsage();
  let storageStats = { engine: 'json-fallback', ok: false };
  try {
    storageStats = getSqliteStore(DATA_DIR).getStats();
  } catch {}
  const snap = poller.getSnapshot();
  const statesArr = Object.values(snap?.states || {});
  const onlineOlts = statesArr.filter((s) => s?.status === 'online' || s?.pingOk).length;
  return {
    ok: true,
    app: 'ParksNM',
    ...getServerInfo(),
    uptimeSec: Math.round(process.uptime()),
    memory: {
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10
    },
    storage: storageStats,
    poller: {
      onlineOlts,
      totalOlts: statesArr.length,
      progressiveActive: Boolean(snap?.progressiveSync?.active),
      lastCompletedAt: snap?.progressiveSync?.lastCompletedAt || null
    },
    ssh: {
      activeWsSessions: activeSshSessions.size,
      pooledSessions: poller?.sshPool?.sessions?.size || 0
    }
  };
}

app.get('/api/tls/cert.pem', (_req, res) => {
  if (!SERVER_TLS_ACTIVE || !SERVER_TLS_CERT_PEM) {
    return res.status(404).json({ ok: false, message: 'TLS nativo não está ativo nesta instância.' });
  }
  res.setHeader('Content-Type', 'application/x-pem-file; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(SERVER_TLS_CERT_PEM);
});

// REST Routes (sanitized public /api/health; detailed diagnostics require session or cluster/ctl token)
app.get('/api/health', (req, res) => {
  if (!isRequestAuthenticatedForMetadata(req)) {
    return res.json({
      ok: true,
      app: 'ParksNM',
      version: APP_VERSION,
      role: ROLE,
      tier: TIER,
      servingLan: SERVING_LAN,
      tls: SERVER_TLS_ACTIVE,
      initialized: Boolean(config.initialized)
    });
  }
  res.json(buildDetailedHealthPayload());
});

app.get('/api/health/details', (req, res) => {
  if (!isRequestAuthenticatedForMetadata(req)) {
    return res.status(401).json({ ok: false, message: 'Autenticação necessária para detalhes operacionais.' });
  }
  res.json(buildDetailedHealthPayload());
});

app.get('/api/server-info', (req, res) => {
  if (!isRequestAuthenticatedForMetadata(req)) {
    return res.status(401).json({ ok: false, message: 'Autenticação necessária para consultar metadados do servidor.' });
  }
  res.json({ ok: true, ...getServerInfo() });
});

app.get('/api/auth/me', (req, res) => {
  const sess = operatorAuth.getSessionFromRequest(req);
  res.json({
    ok: true,
    authenticated: Boolean(sess),
    authRequired: Boolean(config.initialized && !sess),
    operator: sanitizeOperator(sess)
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password, oltId, workstationHost, workstationUser, workstationIp, originRole, nodeId, rememberMe, forceTakeover } = req.body || {};
  const result = await operatorAuth.login({
    req,
    username,
    password,
    oltId: oltId ? String(oltId).trim() : '',
    workstationHost: workstationHost ? String(workstationHost) : '',
    workstationUser: workstationUser ? String(workstationUser) : '',
    workstationIp: workstationIp ? String(workstationIp).trim() : '',
    originRole: originRole ? String(originRole) : 'client',
    nodeId: nodeId ? String(nodeId).trim() : '',
    rememberMe: rememberMe !== false,
    forceTakeover: Boolean(forceTakeover)
  });
  telemetryCollector.emitBackend(
    'auth',
    result.ok ? 'AUTH_LOGIN_OK' : 'AUTH_LOGIN_FAILED',
    result.ok ? 'info' : 'warn',
    result.ok
      ? `Login SSH validado (${result.operator?.username || username})`
      : `Falha no login (${String(username || '').slice(0, 32)}): ${result.message || result.code || 'erro'}`,
    {
      operatorUser: result.operator?.username || String(username || '').slice(0, 32),
      profile: result.operator?.profile || '',
      originRole: result.operator?.originRole || String(originRole || 'client'),
      clientIp: extractClientIp(req),
      code: result.code || ''
    }
  );
  res.status(result.statusCode || (result.ok ? 200 : 401)).json(result);
});

app.post('/api/auth/logout', (req, res) => {
  const tok = operatorAuth.extractToken(req);
  const sess = operatorAuth.getSessionFromToken(tok);
  if (tok) {
    disconnectNodeSsh('', '', 'Logout do operador', tok);
  }
  const nodeId = String(req.body?.nodeId || req.headers['x-parksnm-node-id'] || sess?.nodeId || '').trim();
  if (nodeId) {
    clusterSync.setNodeStandby(nodeId, extractClientIp(req), false, true);
  }
  const out = operatorAuth.logout(tok, req);
  broadcastEvent({ type: 'cluster-nodes-updated', nodes: clusterSync.listNodes() });
  res.json(out);
});

app.get('/api/audit-logs', requireOp, (req, res) => {
  const q = req.query || {};
  res.json(
    auditLogger.query({
      actor: q.actor,
      status: q.status,
      category: q.category,
      olt: q.olt,
      q: q.q,
      from: q.from,
      to: q.to,
      limit: q.limit,
      offset: q.offset
    })
  );
});

app.get('/api/audit-logs/export.csv', requireOp, (req, res) => {
  const q = req.query || {};
  const csv = auditLogger.exportCsv({
    actor: q.actor,
    status: q.status,
    category: q.category,
    olt: q.olt,
    version: q.version,
    q: q.q,
    from: q.from,
    to: q.to
  });
  const fn = makeExportFilename('ParksNM_Auditoria', 'csv');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(csv);
});

app.get('/api/bootstrap', (req, res) => {
  const sess = operatorAuth.getSessionFromRequest(req);
  if (!sess) {
    return res.json({
      authRequired: Boolean(config.initialized),
      setupRequired: !config.initialized,
      meta: config.initialized
        ? { initialized: true, unlocked: isVaultUnlocked(), name: config.cityName || 'Rede Unificada' }
        : { initialized: false, unlocked: false, name: config.cityName || 'Rede Unificada' },
      error: null,
      olts: [],
      oltsForLogin: [],
      snapshot: { states: {}, downtimeEvents: [], taskLogs: [] },
      config: {
        initialized: Boolean(config.initialized),
        cityName: config.cityName || 'Rede Unificada',
        ...(config.initialized ? { audit: config.audit } : {})
      },
      macros: [],
      serverInfo: getPublicServerInfo(),
      operator: null
    });
  }
  res.json({
    authRequired: false,
    meta: getVaultMeta(),
    error: null,
    olts: getPublicOlts(true),
    snapshot: poller.getSnapshot(),
    config: sanitizeConfigForClient(config, isVaultUnlocked()),
    macros: PARKS_MACROS,
    serverInfo: getServerInfo(),
    operator: sanitizeOperator(sess)
  });
});

app.get('/api/cluster/cache-snapshot', (req, res) => {
  if (!isRequestAuthenticatedForMetadata(req)) {
    return res.status(401).json({ ok: false, message: 'Autenticação necessária para snapshot do cluster.' });
  }
  res.json({
    ok: true,
    generatedAt: new Date().toISOString(),
    serverInfo: getServerInfo(),
    cityName: config.cityName || 'Rede Unificada',
    olts: getPublicOlts(true).map(({ id, name, host, port, originGroup, notes }) => ({
      id,
      name,
      host,
      port,
      originGroup,
      notes
    })),
    cache: poller.cache.data || {}
  });
});

app.post('/api/cluster/notify-redirect', (req, res) => {
  const remote = String(req.socket?.remoteAddress || req.ip || '');
  const isLocal = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!isLocal) {
    return res.status(403).json({ ok: false, message: 'Operação permitida apenas localmente.' });
  }
  const targetUrl = String(req.body?.targetUrl || '').trim();
  const reason = String(req.body?.reason || 'primary_restored').trim();
  if (!targetUrl) {
    return res.status(400).json({ ok: false, message: 'Informe targetUrl.' });
  }
  broadcastEvent({ type: 'cluster-redirect', targetUrl, reason });
  res.json({ ok: true, notified: eventWss.clients.size });
});

app.post('/api/sync', requireOp, (_req, res) => {
  reloadInventory('manual');
  res.json({ ok: true, count: getCombinedOlts().length });
});

function mirrorClusterToClientJson(clusterObj, repoObj = null) {
  try {
    const clientPath = path.join(DATA_DIR, 'client.json');
    let cur = {};
    if (fs.existsSync(clientPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(clientPath, 'utf8'));
        if (parsed && typeof parsed === 'object') cur = parsed;
      } catch {}
    }
    const next = {
      ...cur,
      ...(clusterObj && typeof clusterObj === 'object'
        ? {
            primaryServerUrl: typeof clusterObj.primaryServerUrl === 'string' ? clusterObj.primaryServerUrl.trim() : cur.primaryServerUrl || '',
            adminUrl: typeof clusterObj.adminUrl === 'string' && clusterObj.adminUrl.trim() ? clusterObj.adminUrl.trim() : cur.adminUrl || DEFAULT_CLUSTER.adminUrl,
            adminHost: typeof clusterObj.adminHost === 'string' && clusterObj.adminHost.trim() ? clusterObj.adminHost.trim() : cur.adminHost || DEFAULT_CLUSTER.adminHost,
            adminIp: typeof clusterObj.adminIp === 'string' && clusterObj.adminIp.trim() ? clusterObj.adminIp.trim() : cur.adminIp || DEFAULT_CLUSTER.adminIp,
            adminMac: typeof clusterObj.adminMac === 'string' && clusterObj.adminMac.trim() ? clusterObj.adminMac.trim() : cur.adminMac || DEFAULT_CLUSTER.adminMac
          }
        : {}),
      ...(repoObj && typeof repoObj === 'object'
        ? {
            ...(repoObj.customRepoUrl !== undefined ? { customRepoUrl: String(repoObj.customRepoUrl || '').trim().replace(/\/+$/, '') } : {}),
            ...(ROLE !== 'backup' && repoObj.clusterUpdateToken ? { clusterUpdateToken: String(repoObj.clusterUpdateToken) } : {})
          }
        : {})
    };
    const tmp = `${clientPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, clientPath);
  } catch {}
}

if (ROLE !== 'backup') {
  mirrorClusterToClientJson(config.cluster, config.releaseRepo);
}

app.post('/api/setup/first-boot', (req, res) => {
  if (config.initialized) {
    const sess = operatorAuth.getSessionFromRequest(req);
    if (!sess) {
      return res.status(401).json({ ok: false, authRequired: true, message: 'Autenticação SSH pessoal obrigatória.' });
    }
    if (!hasServerAdminPrivilege(sess)) {
      return res.status(403).json({
        ok: false,
        message: 'Apenas Admin ou Servidor podem reconfigurar o assistente do servidor.'
      });
    }
    req.operator = sess;
  }
  const {
    masterPassword,
    autoUnlock = true,
    cityName,
    universalUsername,
    universalPassword,
    snmpCommunity,
    snmpEnabled,
    snmpPollSec,
    unconfRefreshSec,
    primaryServerUrl,
    releasePortalPassword,
    cluster,
    olts
  } = req.body || {};

  const saltHex = crypto.randomBytes(16).toString('hex');
  const pwd = String(masterPassword || '').trim();
  let keyBuf = null;
  let vaultCheck = '';
  let autoUnlockWrap = '';

  if (pwd) {
    keyBuf = deriveKey(pwd, saltHex);
    vaultCheck = encryptSecret('PARKSNM_OK', keyBuf);
    if (autoUnlock !== false) {
      const machineKey = deriveKey(getMachineSecret(), saltHex);
      autoUnlockWrap = encryptSecret(pwd, machineKey);
    }
  }

  vaultKeySession = keyBuf;

  let nextOlts = config.customOlts || [];
  if (Array.isArray(olts) && olts.length > 0) {
    nextOlts = olts
      .filter((o) => o && o.name && o.host)
      .map((o, idx) => ({
        id: o.id || `olt-${Date.now()}-${idx}`,
        name: String(o.name).trim(),
        host: String(o.host).trim(),
        port: parseInt(o.port || '22', 10) || 22,
        originGroup: String(o.originGroup || cityName || 'Rede Unificada').trim(),
        username: o.username ? String(o.username).trim() : '',
        password: o.password ? encryptSecret(String(o.password), keyBuf) : '',
        notes: o.notes ? String(o.notes).trim() : ''
      }));
  }

  config = {
    ...config,
    initialized: true,
    cityName: String(cityName || config.cityName || 'Rede Unificada').trim(),
    universalUsername: String(req.body?.serverAccountUsername ?? universalUsername ?? '').trim(),
    universalPassword: (req.body?.serverAccountPassword || universalPassword)
      ? encryptSecret(String(req.body?.serverAccountPassword || universalPassword), keyBuf)
      : '',
    ...(!(String(req.body?.serverAccountUsername ?? universalUsername ?? '').trim() && (req.body?.serverAccountPassword || universalPassword))
      ? { clusterPassiveVault: '' }
      : {}),
    ...(snmpCommunity && String(snmpCommunity).trim()
      ? { snmpCommunity: encryptSecret(String(snmpCommunity).trim(), keyBuf) }
      : {}),
    ...(snmpEnabled !== undefined ? { snmpEnabled: Boolean(snmpEnabled) } : {}),
    ...(snmpPollSec !== undefined && Number.isFinite(Number(snmpPollSec))
      ? { snmpPollSec: Math.max(15, Math.min(600, Number(snmpPollSec))) }
      : {}),
    ...(unconfRefreshSec !== undefined && Number.isFinite(Number(unconfRefreshSec))
      ? {
          unconfRefreshSec:
            Number(unconfRefreshSec) <= 0 ? 0 : Math.max(60, Math.min(3600, Number(unconfRefreshSec)))
        }
      : {}),
    ...(cluster && typeof cluster === 'object'
      ? {
          cluster: normalizeClusterConfig({
            ...(config.cluster || {}),
            ...cluster,
            ...(primaryServerUrl !== undefined ? { primaryServerUrl: String(primaryServerUrl).trim() } : {})
          })
        }
      : primaryServerUrl !== undefined
      ? {
          cluster: normalizeClusterConfig({
            ...(config.cluster || {}),
            primaryServerUrl: String(primaryServerUrl).trim()
          })
        }
      : {}),
    vaultSalt: saltHex,
    vaultCheck,
    autoUnlockWrap,
    ...(releasePortalPassword && String(releasePortalPassword).trim()
      ? {
          releaseRepo: normalizeReleaseRepoConfig({
            ...(config.releaseRepo || {}),
            ...(() => {
              const h = hashPortalPassword(String(releasePortalPassword).trim());
              return { passwordSalt: h.salt, passwordHash: h.hash };
            })()
          })
        }
      : {}),
    customOlts: nextOlts
  };

  saveConfig(config);
  if (cluster !== undefined || primaryServerUrl !== undefined) {
    mirrorClusterToClientJson(config.cluster);
  }
  poller.applyConfig(config);
  poller.addTaskLog('ok', 'ParksNM', 'Setup', 'Configuração inicial concluída e cofre local criptografado.');
  broadcastInventory();
  if (ROLE !== 'backup') {
    poller.runPingSweep().then(() => poller.startProgressiveLoad(true));
  } else {
    poller.addTaskLog('info', 'ParksNM', 'Backup', 'Modo Backup pronto — abra 1 OLT ou 1 porta PON para consultar sob demanda.');
  }
  res.json({
    ok: true,
    meta: getVaultMeta(),
    config: sanitizeConfigForClient(config, true)
  });
});

app.post('/api/unlock', requireOp, (req, res) => {
  const { masterPassword } = req.body || {};
  if (!masterPassword) {
    return res.status(400).json({ ok: false, message: 'Informe a senha do cofre ParksNM.' });
  }
  if (!config.vaultCheck) {
    return res.json({ ok: true, meta: getVaultMeta() });
  }
  const candidate = deriveKey(String(masterPassword), config.vaultSalt);
  if (decryptSecret(config.vaultCheck, candidate) !== 'PARKSNM_OK') {
    return res.status(401).json({ ok: false, message: 'Senha do cofre incorreta.' });
  }
  vaultKeySession = candidate;
  poller.addTaskLog('ok', 'Cofre', 'ParksNM', `[${req.operator.username}] Cofre criptografado desbloqueado na sessão.`);
  broadcastInventory();
  if (ROLE !== 'backup') {
    poller.runPingSweep().then(() => poller.startProgressiveLoad(false));
  } else {
    poller.addTaskLog('info', 'ParksNM', 'Backup', 'Modo Backup pronto — abra 1 OLT ou 1 porta PON para consultar sob demanda.');
  }
  res.json({ ok: true, meta: getVaultMeta() });
});

app.post('/api/progressive/toggle', requireOp, (_req, res) => {
  if (ROLE === 'backup') {
    return res.json({
      ok: false,
      backupMode: true,
      progressiveSync: poller.progressiveSync,
      message: 'Modo Backup ativo: varredura global desativada. Abra 1 OLT ou 1 porta PON por vez.'
    });
  }
  const state = poller.togglePauseProgressive();
  res.json({ ok: true, progressiveSync: state });
});

app.post('/api/progressive/refresh', requireOp, (req, res) => {
  if (ROLE === 'backup') {
    return res.json({
      ok: false,
      backupMode: true,
      progressiveSync: poller.progressiveSync,
      message: 'Modo Backup ativo: varredura global desativada. Abra 1 OLT ou 1 porta PON por vez.'
    });
  }
  poller.startProgressiveLoad(req.body?.force !== false, { actorCreds: req.actorCreds });
  res.json({ ok: true, progressiveSync: poller.progressiveSync });
});

app.post(['/api/olts/:id/refresh-ports', '/api/olt/:id/refresh-ports'], requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const result = await poller.refreshOltPorts(olt, { actorCreds: req.actorCreds });
  res.json(result);
});

app.post('/api/session/standby', requireOp, (req, res) => {
  const reason = String(req.body?.reason || 'Inatividade').trim() || 'Inatividade';
  const tok = operatorAuth.extractToken(req);
  const nodeId = String(req.body?.nodeId || req.headers['x-parksnm-node-id'] || req.operator?.nodeId || '').trim();
  const ip = extractClientIp(req);

  if (ROLE === 'admin' && SERVING_LAN && !detectedPrimaryServerUrl && /Inatividade/i.test(reason)) {
    return res.json({ ok: true, standby: false, ignored: 'admin_serving_lan', closedSsh: 0 });
  }

  const closedSsh = disconnectNodeSsh(nodeId, ip, reason, tok);
  clusterSync.setNodeStandby(nodeId, ip, true);

  if (ROLE === 'backup' || (req.body?.scope === 'server' && hasServerAdminPrivilege(req.operator))) {
    poller.enterStandby(reason);
    return res.json({ ok: true, standby: true, scope: 'local_engine', closedSsh });
  }
  broadcastEvent({ type: 'cluster-nodes-updated', nodes: clusterSync.listNodes() });
  res.json({ ok: true, standby: true, scope: 'station', closedSsh });
});

app.post('/api/session/resume', requireOp, (req, res) => {
  const nodeId = String(req.body?.nodeId || req.headers['x-parksnm-node-id'] || req.operator?.nodeId || '').trim();
  const ip = extractClientIp(req);
  clusterSync.setNodeStandby(nodeId, ip, false);
  broadcastEvent({ type: 'cluster-nodes-updated', nodes: clusterSync.listNodes() });
  if (poller.standby || ROLE === 'backup' || req.body?.scope === 'server') {
    const out = poller.resumeFromStandby();
    return res.json({ ...out, scope: 'local_engine' });
  }
  res.json({ ok: true, standby: false, scope: 'station' });
});

app.post('/api/focus-port', requireOp, (req, res) => {
  const { oltId, iface, active = true } = req.body || {};
  poller.setFocusedPort(String(oltId || ''), String(iface || ''), active !== false, req.actorCreds);
  res.json({ ok: true });
});

app.post('/api/ping-all', requireOp, async (_req, res) => {
  if (ROLE === 'backup') {
    return res.json({
      ok: false,
      backupMode: true,
      message: 'Modo Backup ativo: use o Ping individual da OLT desejada.'
    });
  }
  poller.addTaskLog('info', 'ParksNM', 'All', 'Verificação ICMP/TCP iniciada.');
  await poller.runPingSweep();
  res.json({ ok: true });
});

app.post('/api/olt/:id/ping', requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  await poller.checkSingleOlt(olt);
  poller.emitState();
  res.json({ ok: true });
});

app.post('/api/olt/:id/collect-summary', requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const result = await poller.collectOltSummary(olt, {
    userDemand: true,
    force: true,
    actorCreds: req.actorCreds
  });
  poller.emitState(true);
  res.json(result);
});

app.post('/api/olt/:id/pon/collect', requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { iface } = req.body || {};
  const result = await poller.collectPonPort(olt, String(iface || ''), {
    userDemand: true,
    force: true,
    actorCreds: req.actorCreds
  });
  poller.emitState(true, { oltId: olt.id });
  res.json(result);
});

app.post('/api/olts/:id/pon/:iface/prefetch', requireOp, (req, res) => {
  const oltId = String(req.params.id || '').trim();
  const iface = decodeURIComponent(String(req.params.iface || '').trim());
  const out = poller.prefetchPonPort(oltId, iface);
  res.status(out.ok ? 200 : 404).json(out);
});

app.post('/api/session/interaction', requireOp, (req, res) => {
  const { key, active = true, scope = 'global', oltId = null } = req.body || {};
  const out = poller.setInteraction({
    key: String(key || 'ui'),
    active: Boolean(active),
    scope: scope === 'olt' ? 'olt' : 'global',
    oltId: oltId ? String(oltId) : null
  });
  res.json(out);
});

app.get('/api/search', requireOp, (req, res) => {
  const q = String(req.query.q || '');
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 40;
  const out = poller.onuTracker.search(q, {
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    limit
  });
  res.json({ ok: true, ...out });
});

app.get('/api/search/serial', requireOp, (req, res) => {
  const serial = String(req.query.serial || '').trim();
  if (!serial) return res.status(400).json({ ok: false, message: 'Informe o serial.' });
  const card = poller.onuTracker.searchBySerial(serial, {
    olts: getCombinedOlts(),
    states: poller.getStatesMap()
  });
  res.json({ ok: true, card });
});

app.post('/api/search/locate', requireOp, async (req, res) => {
  const query = String(req.body?.query || '').trim();
  const oltId = req.body?.oltId ? String(req.body.oltId).trim() : null;
  if (!query) return res.status(400).json({ ok: false, message: 'Informe um identificador para buscar.' });
  if (ROLE === 'backup' && !oltId) {
    const cachedRes = poller.onuTracker.search(query, {
      olts: getCombinedOlts(),
      states: poller.getStatesMap(),
      limit: 40
    });
    return res.json({
      ok: true,
      backupMode: true,
      searchedOlts: 0,
      elapsedMs: 0,
      message: 'Modo Backup: busca restrita ao cache local (selecione 1 OLT para busca SSH direta).',
      ...cachedRes
    });
  }
  const result = await poller.locateOnuAcrossOlts(
    query,
    (p) => {
      broadcastEvent({ type: 'locate-progress', data: p });
    },
    { oltId, actorCreds: req.actorCreds }
  );
  res.json(result);
});

app.post('/api/unconfigured/refresh', requireOp, async (req, res) => {
  const oltId = req.body?.oltId ? String(req.body.oltId).trim() : null;
  if (ROLE === 'backup' && !oltId) {
    return res.json({
      ok: false,
      backupMode: true,
      message: 'No Modo Backup, abra uma OLT específica para atualizar desprovisionadas.'
    });
  }
  const result = await poller.refreshUnconfiguredAll({ manual: true, oltId, actorCreds: req.actorCreds });
  res.json(result);
});

app.post('/api/snmp/autodetect', requireOp, async (req, res) => {
  if (!isVaultUnlocked()) {
    return res.status(403).json({ ok: false, message: 'Desbloqueie o cofre antes de detectar comunidades SNMP.' });
  }
  const olts = getCombinedOlts();
  const states = poller.getStatesMap();
  const pickCreds = (olt) => {
    const srv = resolveCreds(olt);
    if (srv?.username && srv?.password) return srv;
    if (req.actorCreds?.username && req.actorCreds?.password) return req.actorCreds;
    return srv;
  };
  const sshTargets = olts.filter((o) => {
    const creds = pickCreds(o);
    const st = states[o.id];
    return creds.username && creds.password && !(st?.status === 'offline' && st?.sshPortOpen === false);
  });

  const candsByOlt = new Map();
  const allCandidates = new Set();
  const existingGlobal = decryptSecret(config.snmpCommunity || '', vaultKeySession);
  if (existingGlobal) allCandidates.add(existingGlobal);

  const sshQueue = [...sshTargets];
  const sshWorkers = Math.max(1, Math.min(4, sshQueue.length));
  await Promise.all(
    Array.from({ length: sshWorkers }, async () => {
      while (sshQueue.length > 0) {
        const olt = sshQueue.shift();
        if (!olt) break;
        const perOltSet = new Set();
        const exOlt = resolveSnmpCommunity(olt);
        if (exOlt) {
          perOltSet.add(exOlt);
          allCandidates.add(exOlt);
        }
        try {
          const creds = pickCreds(olt);
          const r = await poller._runWithLock(
            olt,
            async () => {
              const { byCommand } = await poller.sshPool.execCommands(olt, creds, ['show running-config'], {
                readOnly: true,
                priority: 'user',
                perCommandTimeoutMs: 22000
              });
              return byCommand['show running-config'] || '';
            },
            { background: false }
          );
          if (typeof r === 'string') {
            for (const rawLine of r.split(/\r?\n/)) {
              const line = rawLine.trim();
              if (/\b(?:rw|read-write)\b/i.test(line)) continue;
              const m =
                line.match(/^snmp-server\s+(?:community\s+)?["']?([^\s"']+)["']?\s+(ro|read-only)(?:\s|$)/i) ||
                line.match(/^snmp-server\s+community\s+["']?([^\s"']+)["']?$/i);
              if (m) {
                perOltSet.add(m[1]);
                allCandidates.add(m[1]);
              }
            }
          }
        } catch {
        } finally {
          poller.sshPool.release(olt.id);
        }
        candsByOlt.set(olt.id, perOltSet);
      }
    })
  );

  const winnerByOlt = new Map();
  const testResults = new Map();
  await Promise.all(
    olts.map(async (olt) => {
      const ordered = [];
      const own = candsByOlt.get(olt.id);
      if (own) for (const c of own) ordered.push(c);
      for (const c of allCandidates) {
        if (!ordered.includes(c)) ordered.push(c);
      }
      if (ordered.length === 0) {
        testResults.set(olt.id, { ok: false, latencyMs: null, error: 'Nenhuma comunidade RO encontrada' });
        return;
      }
      let lastErr = 'SNMP timeout';
      for (const cand of ordered) {
        const tr = await poller.snmpCollector.testOlt(olt, cand);
        if (tr.ok) {
          winnerByOlt.set(olt.id, { comm: cand, tr });
          testResults.set(olt.id, { ok: true, latencyMs: tr.latencyMs, error: null });
          return;
        }
        lastErr = tr.error || lastErr;
      }
      testResults.set(olt.id, { ok: false, latencyMs: null, error: lastErr });
    })
  );

  const counts = new Map();
  for (const w of winnerByOlt.values()) {
    counts.set(w.comm, (counts.get(w.comm) || 0) + 1);
  }
  let primaryComm = '';
  let bestCount = -1;
  for (const [c, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      primaryComm = c;
    }
  }

  if (primaryComm) {
    config.snmpCommunity = encryptSecret(primaryComm, vaultKeySession);
    if (!config.oltOverrides) config.oltOverrides = {};
    for (const olt of olts) {
      const w = winnerByOlt.get(olt.id);
      const curOv = { ...(config.oltOverrides[olt.id] || {}) };
      if (w && w.comm !== primaryComm) {
        curOv.customSnmpCommunity = encryptSecret(w.comm, vaultKeySession);
        config.oltOverrides[olt.id] = curOv;
      } else if (curOv.customSnmpCommunity) {
        delete curOv.customSnmpCommunity;
        config.oltOverrides[olt.id] = curOv;
      }
    }
    saveConfig(config);
    broadcastInventory();
    poller.runSnmpSweep({ walkOnus: true }).catch(() => {});
  }

  const perOlt = olts.map((olt) => {
    const w = winnerByOlt.get(olt.id);
    const r = testResults.get(olt.id) || { ok: false, latencyMs: null, error: 'Não testada' };
    return {
      oltId: olt.id,
      oltName: olt.name,
      ok: Boolean(r.ok),
      latencyMs: r.latencyMs ?? null,
      usedOverride: Boolean(w && primaryComm && w.comm !== primaryComm),
      error: r.error || null
    };
  });

  res.json({
    ok: true,
    detectedCount: winnerByOlt.size,
    totalTested: olts.length,
    perOlt
  });
});

app.post('/api/snmp/test', requireOp, async (req, res) => {
  const { oltId, community } = req.body || {};
  const allOlts = getCombinedOlts();
  const targets = oltId ? allOlts.filter((o) => o.id === String(oltId)) : allOlts;
  const overrideComm = typeof community === 'string' && community.trim() ? community.trim() : '';
  const results = await Promise.all(
    targets.map(async (olt) => {
      const comm = overrideComm || resolveSnmpCommunity(olt);
      const r = await poller.snmpCollector.testOlt(olt, comm);
      return {
        oltId: olt.id,
        oltName: olt.name,
        ok: Boolean(r.ok),
        latencyMs: r.latencyMs ?? null,
        cpuPct: r.cpuPct ?? null,
        sysDescr: r.sysDescr || '',
        error: r.error || null
      };
    })
  );
  res.json({ ok: true, results });
});

async function tryRelayBackupOltRead(req, olt, subPath, payload, localResult) {
  if (ROLE !== 'backup' || !localResult || localResult.ok) return localResult;
  const reason = String(localResult.reason || '');
  const isReachabilityFail =
    /Timeout|handshake|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|Credenciais SSH ausentes/i.test(reason);
  if (!isReachabilityFail) return localResult;

  const isSelfCandidateUrl = (raw) => {
    try {
      const parsed = new URL(raw);
      const host = String(parsed.hostname || '').toLowerCase();
      const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
      return isLoopback && port === Number(PORT);
    } catch {
      return true;
    }
  };

  const candidates = [];
  try {
    const cliFile = path.join(DATA_DIR, 'client.json');
    if (fs.existsSync(cliFile)) {
      const cliCfg = JSON.parse(fs.readFileSync(cliFile, 'utf8'));
      for (const k of ['primaryServerUrl', 'serverUrl', 'adminUrl']) {
        const u = String(cliCfg?.[k] || '').trim().replace(/\/+$/, '');
        if (u && /^https?:\/\//i.test(u) && !isSelfCandidateUrl(u) && !candidates.includes(u)) {
          candidates.push(u);
        }
      }
    }
  } catch {}
  for (const k of ['primaryServerUrl', 'adminUrl']) {
    const u = String(config?.cluster?.[k] || '').trim().replace(/\/+$/, '');
    if (u && /^https?:\/\//i.test(u) && !isSelfCandidateUrl(u) && !candidates.includes(u)) {
      candidates.push(u);
    }
  }

  const creds = req.actorCreds;
  for (const baseUrl of candidates) {
    try {
      const healthCtrl = new AbortController();
      const hTimer = setTimeout(() => healthCtrl.abort(), 1400);
      const clusterTok = String(config?.releaseRepo?.clusterUpdateToken || '').trim();
      const hRes = await fetch(`${baseUrl}/api/health`, {
        signal: healthCtrl.signal,
        headers: clusterTok ? { 'X-ParksNM-Cluster-Token': clusterTok } : {}
      });
      clearTimeout(hTimer);
      if (!hRes.ok) continue;
      const hJson = await hRes.json().catch(() => null);
      if (!hJson || hJson.instanceId === INSTANCE_ID || hJson.role === 'backup') continue;

      if (creds?.username && creds?.password) {
        const loginCtrl = new AbortController();
        const lTimer = setTimeout(() => loginCtrl.abort(), 10000);
        const lRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: creds.username,
            password: creds.password,
            oltId: olt.id,
            workstationHost: os.hostname(),
            workstationUser: req.operator?.workstationUser || '',
            originRole: 'client',
            forceTakeover: true
          }),
          signal: loginCtrl.signal
        });
        clearTimeout(lTimer);
        if (lRes.ok) {
          const lJson = await lRes.json();
          if (lJson?.token) {
            const rCtrl = new AbortController();
            const rTimer = setTimeout(() => rCtrl.abort(), 22000);
            const rRes = await fetch(`${baseUrl}/api/olt/${encodeURIComponent(olt.id)}/${subPath}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-ParksNM-Session': lJson.token,
                ...(lJson.operator?.nodeId ? { 'X-ParksNM-Node-Id': lJson.operator.nodeId } : {})
              },
              body: JSON.stringify(payload || {}),
              signal: rCtrl.signal
            });
            clearTimeout(rTimer);
            if (rRes.ok) {
              const relayed = await rRes.json();
              if (relayed && relayed.ok) {
                return { ...relayed, relayedViaUpstream: baseUrl };
              }
            }
          }
        }
      }
      return {
        ...localResult,
        reason: `${reason} — Esta estação está em Contingência Local sem rota SSH direta para ${olt.host}, mas o servidor (${baseUrl}) está acessível na rede. Clique em reconectar na barra superior.`
      };
    } catch {}
  }

  return {
    ...localResult,
    reason: `${reason} (Estação operando em Contingência Local — verifique se este PC possui rota para a VLAN de gerência ${olt.host} ou conecte-se ao Servidor)`
  };
}

app.post('/api/olt/:id/onu/lookup', requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { serial, iface } = req.body || {};
  let result = await poller.lookupOnuBySerial(olt, String(serial || '').trim(), String(iface || '').trim(), {
    actorCreds: req.actorCreds
  });
  result = await tryRelayBackupOltRead(req, olt, 'onu/lookup', { serial, iface }, result);
  res.json(result);
});

app.post('/api/olt/:id/onu/inspect', requireOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { serial, iface, refreshMacs } = req.body || {};
  const cleanSerial = String(serial || '').trim();
  const cleanIface = String(iface || '').trim();
  let result = await poller.inspectOnu(olt, cleanSerial, cleanIface, {
    refreshMacs: Boolean(refreshMacs),
    actorCreds: req.actorCreds
  });
  result = await tryRelayBackupOltRead(req, olt, 'onu/inspect', { serial, iface, refreshMacs }, result);
  if (result && result.ok && cleanSerial) {
    const detIface = result.diagnostic?.iface || cleanIface;
    const sqlDiag = getSqliteStore(DATA_DIR);
    if (sqlDiag?.available && result.diagnostic?.summary) {
      const ds = result.diagnostic.summary;
      sqlDiag.recordSignalSample?.({
        serial: ds.serial || cleanSerial,
        oltId: olt.id,
        iface: detIface,
        rxDbm: ds.powerLevelDbm ?? null,
        oltRssiDbm: ds.rssiDbm ?? null,
        status: ds.status || '',
        sampleReason: 'diagnostic',
        sampledAt: result.diagnostic.collectedAt || new Date().toISOString()
      });
      const counters = result.diagnostic.performance?.counters || [];
      const getCnt = (re) => {
        const hit = counters.find((c) => re.test(String(c.name || '').trim()));
        const v = hit ? Number(String(hit.value || '').replace(/[^\d.-]/g, '')) : 0;
        return Number.isFinite(v) ? v : 0;
      };
      sqlDiag.recordOnuErrorSample?.({
        serial: ds.serial || cleanSerial,
        oltId: olt.id,
        iface: detIface,
        bip8Errors: getCnt(/^bip8\s+errors$/i),
        fecCorrected: getCnt(/^fec\s+bytes\s+corrected$/i),
        fecUncorrected: getCnt(/^fec\s+codewords\s+uncorrected$/i),
        ploamCrc: getCnt(/^rx\s+ploams\s+with\s+crc\s+error$/i),
        omciCrc: getCnt(/^rx\s+omci\s+packets\s+with\s+crc\s+error$/i),
        sampleReason: 'diagnostic',
        sampledAt: result.diagnostic.collectedAt || new Date().toISOString()
      });
      sqlDiag.updateOnuDeepMetadata?.({
        serial: ds.serial || cleanSerial,
        model: ds.model || '',
        firmwareVersion: ds.firmwareVersion || '',
        distanceM: ds.distanceM ?? null,
        lastDropReason: result.diagnostic.info?.deactivationReason || '',
        lastDeepCheckAt: result.diagnostic.collectedAt || new Date().toISOString()
      });
    }
    result.dropHistory = outageCorrelator.queryDropEvents({ serial: cleanSerial, limit: 15 }).items;
    result.activeIncident =
      outageCorrelator
        .listIncidents({ activeOnly: true, oltId: olt.id, limit: 50 })
        .find((inc) => !inc.iface || !detIface || inc.iface === detIface) || null;
  }
  res.json(result);
});

app.post('/api/olt/:id/onu/provision', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const {
    iface,
    serial,
    alias,
    flowProfile,
    vlanProfile,
    uniPort,
    ethernetProfile,
    mgmtIp,
    mgmtMask,
    mgmtGw,
    isEdit,
    saveConfig: shouldSave
  } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const cleanSerial = String(serial || '').trim();
  const actionName = isEdit ? 'ONU_EDIT' : 'ONU_PROVISION';
  const startedAt = Date.now();
  try {
    const result = await poller.provisionOnu(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      alias: alias ? String(alias).trim() : '',
      flowProfile: flowProfile ? String(flowProfile).trim() : '',
      vlanProfile: vlanProfile ? String(vlanProfile).trim() : '',
      uniPort: uniPort ? String(uniPort).trim() : '1',
      ethernetProfile: ethernetProfile ? String(ethernetProfile).trim() : '',
      mgmtIp: mgmtIp ? String(mgmtIp).trim() : '',
      mgmtMask: mgmtMask ? String(mgmtMask).trim() : '20',
      mgmtGw: mgmtGw ? String(mgmtGw).trim() : '10.1.0.5',
      isEdit: Boolean(isEdit),
      saveConfig: shouldSave !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: actionName,
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `${isEdit ? 'Edição' : 'Provisionamento'} ONU ${cleanSerial} em ${olt.name} (${cleanIface})${alias ? ` • "${String(alias).trim()}"` : ''}`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha na operação',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: actionName,
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Erro ao ${isEdit ? 'editar' : 'provisionar'} ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/onu/replace', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const {
    iface,
    oldSerial,
    newSerial,
    alias,
    flowProfile,
    vlanProfile,
    uniPort,
    ethernetProfile,
    mgmtIp,
    mgmtMask,
    mgmtGw,
    saveConfig: shouldSave
  } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const cleanOld = String(oldSerial || '').trim();
  const cleanNew = String(newSerial || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.replaceOnu(olt, {
      iface: cleanIface,
      oldSerial: cleanOld,
      newSerial: cleanNew,
      alias: alias ? String(alias).trim() : '',
      flowProfile: flowProfile ? String(flowProfile).trim() : '',
      vlanProfile: vlanProfile ? String(vlanProfile).trim() : '',
      uniPort: uniPort ? String(uniPort).trim() : '1',
      ethernetProfile: ethernetProfile ? String(ethernetProfile).trim() : '',
      mgmtIp: mgmtIp ? String(mgmtIp).trim() : '',
      mgmtMask: mgmtMask ? String(mgmtMask).trim() : '20',
      mgmtGw: mgmtGw ? String(mgmtGw).trim() : '10.1.0.5',
      saveConfig: shouldSave !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REPLACE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanNew || cleanOld,
      summary: `Substituição ONU ${cleanOld} -> ${cleanNew} em ${olt.name} (${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha na substituição',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REPLACE',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanNew || cleanOld,
      summary: `Erro ao substituir ONU ${cleanOld} -> ${cleanNew} em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/onu/remove', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { iface, serial, saveConfig: shouldSave } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const cleanSerial = String(serial || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.removeOnu(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      saveConfig: shouldSave !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REMOVE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Remoção de ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha ao remover ONU',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REMOVE',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Erro ao remover ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/onu/apply-preset', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { iface, serial, commands, label } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const cleanSerial = String(serial || '').trim();
  const cleanLabel = String(label || 'Aplicar perfil ONU').trim().slice(0, 120);
  const startedAt = Date.now();
  try {
    const result = await poller.applySingleOnuCommands(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      commands: Array.isArray(commands) ? commands : [],
      label: cleanLabel,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_PRESET_APPLY',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `${cleanLabel} (${cleanSerial} em ${olt.name} ${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha na aplicação',
      durationMs: Date.now() - startedAt
    });
    if (!result?.ok) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_PRESET_APPLY',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Erro em ${cleanLabel} (${cleanSerial})`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});

app.post('/api/olt/:id/onu/enable', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { iface, serial } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const cleanSerial = String(serial || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.enableOnuSerial(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_ENABLE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Reabilitação (LOS/Blacklist) ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha ao reabilitar ONU',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_ENABLE',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `Erro ao reabilitar ONU ${cleanSerial} em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/pon/enable-all', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { iface } = req.body || {};
  const cleanIface = String(iface || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.enableAllOnusOnPort(olt, {
      iface: cleanIface,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'PON_ENABLE_ALL',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      summary: `Reabilitar todas as ONUs em ${olt.name} (${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha em enable-all-onus',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'PON_ENABLE_ALL',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      summary: `Erro ao reabilitar porta ${cleanIface} em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/onu/update-status', requireWriteOp, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { serial } = req.body || {};
  const cleanSerial = String(serial || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.refreshOnuStatusOmci(olt, {
      serial: cleanSerial,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_UPDATE_STATUS',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      serial: cleanSerial,
      summary: `Atualização de status OMCI da ONU ${cleanSerial} em ${olt.name}`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_UPDATE_STATUS',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      serial: cleanSerial,
      summary: `Erro ao atualizar status OMCI de ${cleanSerial} em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/onu/:serial/remove-duplicates', requireWriteOp, async (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const { keepOltId, keepIface, targets, saveConfig: shouldSave } = req.body || {};
  const startedAt = Date.now();
  try {
    const result = await poller.removeDuplicateOnuAcrossOlts(serial, {
      keepOltId: String(keepOltId || '').trim(),
      keepIface: String(keepIface || '').trim(),
      targets: Array.isArray(targets) ? targets : null,
      saveConfig: shouldSave !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REMOVE_DUPLICATES',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      serial,
      summary: `Remoção de duplicidade serial ${serial} (${result?.removedCount || 0} removida(s))`,
      commands: result?.executedCommands || [],
      detail: result?.errors?.length ? JSON.stringify(result.errors) : '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_REMOVE_DUPLICATES',
      status: 'error',
      serial,
      summary: `Erro ao remover duplicidade de ${serial}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/onu/deduplicate-all-active', requireNocOrAdmin, async (req, res) => {
  const { saveConfig: shouldSave = true, dryRun = false, oltIdFilter = '' } = req.body || {};
  const startedAt = Date.now();
  try {
    const result = await poller.deduplicateAllKeepingActive({
      saveConfig: shouldSave !== false,
      dryRun: Boolean(dryRun),
      oltIdFilter: String(oltIdFilter || '').trim(),
      actorCreds: req.actorCreds
    });
    if (!dryRun) {
      auditAction(req, {
        category: 'olt_write',
        action: 'ONU_DEDUPLICATE_ALL_ACTIVE',
        status: result?.ok ? 'ok' : 'error',
        sshAccountUsed: result?.sshAccountUsed || req.operator.username,
        summary: `Desduplicação em massa mantendo ativas: ${result?.removedCount || 0} removida(s), ${result?.skippedCount || 0} pulada(s)`,
        commands: (result?.executedCommands || []).slice(0, 40),
        detail: result?.errors?.length ? JSON.stringify(result.errors) : '',
        durationMs: Date.now() - startedAt
      });
    }
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (!dryRun) {
      auditAction(req, {
        category: 'olt_write',
        action: 'ONU_DEDUPLICATE_ALL_ACTIVE',
        status: 'error',
        summary: 'Erro na desduplicação em massa mantendo ativas',
        detail: reason,
        durationMs: Date.now() - startedAt
      });
    }
    res.status(500).json({ ok: false, reason, message: reason });
  }
});

app.post('/api/onu/:serial/clear-blacklist-all', requireWriteOp, async (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const { targets } = req.body || {};
  const startedAt = Date.now();
  try {
    const result = await poller.clearBlacklistAcrossOlts(serial, {
      targets: Array.isArray(targets) ? targets : null,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'BLACKLIST_CLEAR',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      serial,
      summary: `Limpeza global de Blacklist para ${serial} (${result?.clearedCount || 0} limpa(s))`,
      commands: result?.executedCommands || [],
      detail: result?.errors?.length ? JSON.stringify(result.errors) : '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'BLACKLIST_CLEAR',
      status: 'error',
      serial,
      summary: `Erro ao limpar Blacklist global de ${serial}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/blacklist/clear-batch', requireNocOrAdmin, async (req, res) => {
  const { items } = req.body || {};
  const safeItems = Array.isArray(items) ? items : [];
  const startedAt = Date.now();
  try {
    const result = await poller.clearBlacklistBatch(safeItems, { actorCreds: req.actorCreds });
    auditAction(req, {
      category: 'olt_write',
      action: 'BLACKLIST_CLEAR',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      summary: `Limpeza em lote de Blacklist (${result?.clearedCount || 0}/${safeItems.length} item(ns))`,
      commands: result?.executedCommands || [],
      detail: result?.errors?.length ? JSON.stringify(result.errors) : '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'BLACKLIST_CLEAR',
      status: 'error',
      summary: 'Erro na limpeza em lote de Blacklist',
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/onu/:serial/resolve-los-fixa', requireWriteOp, async (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const { saveConfig: shouldSave, waitMaxSec, targetOltIds } = req.body || {};
  const startedAt = Date.now();
  try {
    const result = await poller.resolveLosFixaWorkflow(serial, {
      actorCreds: req.actorCreds,
      saveConfig: shouldSave !== false,
      waitMaxSec: Number(waitMaxSec) || 42,
      targetOltIds: Array.isArray(targetOltIds) ? targetOltIds : null,
      onProgress: (ev) => broadcastEvent({ type: 'los-fixa-progress', data: ev })
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'LOS_FIXA_RESOLVE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      serial,
      summary: `Resolução completa de LOS Fixa para ${serial}: removida de ${result?.removedFrom?.length || 0} OLT(s), ${result?.clearedBlacklists?.length || 0} blacklist(s) limpa(s)${result?.discovered ? `, encontrada em ${result.discovered.oltName} (${result.discovered.iface})` : ''}`,
      commands: result?.executedCommands || [],
      detail: result?.errors?.length ? JSON.stringify(result.errors) : '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'LOS_FIXA_RESOLVE',
      status: 'error',
      serial,
      summary: `Erro ao resolver LOS Fixa para ${serial}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/onu/batch-remove', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { items, saveConfig: shouldSave } = req.body || {};
  const safeItems = Array.isArray(items) ? items : [];
  const startedAt = Date.now();
  try {
    const result = await poller.batchRemoveOnus(olt, {
      items: safeItems,
      saveConfig: shouldSave !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_BATCH_REMOVE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Remoção em lote (${safeItems.length} ONUs) em ${olt.name}`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'ONU_BATCH_REMOVE',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Erro na remoção em lote em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/batch-exec', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { commands, label, confirmedRisk = false, autoBackupBefore = false, allowPortBounce = false } = req.body || {};
  const list = Array.isArray(commands) ? commands : [];
  const opLabel = String(label || 'Operação em Lote');
  const risk = classifyCommandsRisk(list, { allowPortBounce: Boolean(allowPortBounce) });
  if (risk.riskLevel === 'blocked' || risk.blockedCommands.length > 0) {
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_BATCH_EXEC',
      status: 'blocked',
      riskLevel: 'blocked',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Lote CLI bloqueado por política em ${olt.name}: ${risk.blockedCommands.join(', ')}`,
      commands: list,
      detail: risk.impactSummary
    });
    return res.status(403).json({
      ok: false,
      message: `Comando bloqueado por política de segurança: "${risk.blockedCommands.join(', ')}"`,
      risk
    });
  }
  if (risk.requiresTypedConfirm && !confirmedRisk) {
    return res.status(400).json({
      ok: false,
      requiresRiskConfirmation: true,
      message: `Operação de ALTO RISCO requer confirmação explícita (CONFIRMAR): ${risk.impactSummary}`,
      risk
    });
  }
  const startedAt = Date.now();
  try {
    let preBackupFilename = null;
    if (autoBackupBefore) {
      const bkp = await poller.backupRunningConfig(olt, { actorCreds: req.actorCreds });
      preBackupFilename = bkp?.filename || null;
    }
    const result = await poller.execBatchCommands(olt, {
      commands: list,
      label: opLabel,
      allowPortBounce: Boolean(allowPortBounce),
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_BATCH_EXEC',
      status: result?.ok ? 'ok' : 'error',
      riskLevel: risk.riskLevel,
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `${opLabel} em ${olt.name} (${list.length} comando(s))`,
      commands: result?.executedCommands || list,
      detail: result?.ok ? (preBackupFilename ? `Pre-backup: ${preBackupFilename}` : '') : result?.reason || '',
      durationMs: Date.now() - startedAt
    });
    res.json({ ...result, riskLevel: risk.riskLevel, preBackupFilename });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_BATCH_EXEC',
      status: 'error',
      riskLevel: risk.riskLevel,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Erro em ${opLabel} na OLT ${olt.name}`,
      commands: list,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/tools/ping', requireOp, (req, res) => {
  const host = String(req.body?.host || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(host)) {
    return res.status(400).json({ ok: false, message: 'Host/IP inválido.' });
  }
  const args = process.platform === 'win32' ? ['-n', '4', '-w', '1500', host] : ['-c', '4', '-W', '2', host];
  execFile('ping', args, { windowsHide: true }, (_err, stdout, stderr) => {
    res.json({ ok: true, host, output: String(stdout || stderr || '') });
  });
});

app.post('/api/tools/tracert', requireOp, (req, res) => {
  const host = String(req.body?.host || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(host)) {
    return res.status(400).json({ ok: false, message: 'Host/IP inválido.' });
  }
  const bin = process.platform === 'win32' ? 'tracert' : 'traceroute';
  const args = process.platform === 'win32' ? ['-d', '-h', '12', '-w', '1000', host] : ['-n', '-m', '12', '-w', '1', host];
  execFile(bin, args, { windowsHide: true }, (_err, stdout, stderr) => {
    res.json({ ok: true, host, output: String(stdout || stderr || '') });
  });
});

app.post('/api/tools/onu-script', requireWriteOp, async (req, res) => {
  const { host, port, username, password, commands, allowOnuReload } = req.body || {};
  const targetHost = String(host || '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(targetHost)) {
    return res.status(400).json({ ok: false, message: 'IP da ONU inválido.' });
  }
  const isOltHost = getCombinedOlts().some((o) => o.host.toLowerCase() === targetHost.toLowerCase());
  if (isOltHost) {
    auditAction(req, {
      category: 'onu_script',
      action: 'ONU_SCRIPT',
      status: 'blocked',
      oltHost: targetHost,
      summary: `Executor ONU bloqueado para IP de OLT (${targetHost})`
    });
    return res.status(403).json({
      ok: false,
      message: 'Ação bloqueada: o IP informado pertence a uma OLT. Este executor é exclusivo para ONUs.'
    });
  }
  const list = Array.isArray(commands) ? commands.map((c) => String(c || '').trim()).filter(Boolean) : [];
  if (list.length === 0) {
    return res.status(400).json({ ok: false, message: 'Nenhum comando informado.' });
  }
  const hasOpModeBridge = list.some((c) => /\bopmode\s+bridge\b/i.test(c));
  const reloadAuthorized = Boolean(allowOnuReload) && hasOpModeBridge;
  for (const cmd of list) {
    if (isBlockedCommand(cmd)) {
      if (!(reloadAuthorized && /^reload$/i.test(cmd))) {
        auditAction(req, {
          category: 'onu_script',
          action: 'ONU_SCRIPT',
          status: 'blocked',
          oltHost: targetHost,
          summary: `Script ONU bloqueado (${targetHost}): ${cmd}`,
          commands: list
        });
        return res.status(403).json({
          ok: false,
          message: `Comando bloqueado por política de segurança: "${cmd}"`
        });
      }
    }
  }
  const pseudoOlt = {
    id: `onu-${targetHost}`,
    name: `ONU (${targetHost})`,
    host: targetHost,
    port: parseInt(port || '22', 10) || 22
  };
  const customUser = String(username || '').trim();
  const customPass = String(password || '');
  const creds =
    customUser && customPass
      ? { username: customUser, password: customPass }
      : { username: req.actorCreds.username, password: req.actorCreds.password };
  const startedAt = Date.now();
  try {
    const { raw, reloadDisconnected } = await poller.sshPool.execCommands(pseudoOlt, creds, list, {
      readOnly: false,
      allowOnuReload: reloadAuthorized,
      perCommandTimeoutMs: 18000,
      interCommandDelayMs: 220
    });
    poller.addTaskLog(
      'ok',
      pseudoOlt.name,
      targetHost,
      reloadDisconnected
        ? `[${req.operator.username}] Script ONU executado (${list.length} linhas; ONU reiniciando após reload)`
        : `[${req.operator.username}] Script ONU executado (${list.length} linhas)`
    );
    auditAction(req, {
      category: 'onu_script',
      action: 'ONU_SCRIPT',
      status: 'ok',
      sshAccountUsed: creds.username,
      oltHost: targetHost,
      oltName: pseudoOlt.name,
      summary: `Script ONU executado em ${targetHost} (${list.length} linhas)`,
      commands: list,
      durationMs: Date.now() - startedAt
    });
    res.json({ ok: true, raw, reloadDisconnected: Boolean(reloadDisconnected) });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    poller.addTaskLog('error', pseudoOlt.name, targetHost, `[${req.operator.username}] Falha SSH ONU: ${reason}`);
    auditAction(req, {
      category: 'onu_script',
      action: 'ONU_SCRIPT',
      status: 'error',
      sshAccountUsed: creds.username,
      oltHost: targetHost,
      oltName: pseudoOlt.name,
      summary: `Erro em Script ONU (${targetHost})`,
      commands: list,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/config/save', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const startedAt = Date.now();
  try {
    const result = await poller.saveStartupConfig(olt, { actorCreds: req.actorCreds });
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_SAVE_CONFIG',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Salvar configuração na Flash de ${olt.name}`,
      commands: result?.executedCommands || ['copy running-config startup-config'],
      detail: result?.ok ? '' : result?.reason || '',
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_SAVE_CONFIG',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Erro ao salvar Flash de ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/config/backup', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const startedAt = Date.now();
  try {
    const result = await poller.backupRunningConfig(olt, { actorCreds: req.actorCreds });
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_BACKUP',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Backup running-config de ${olt.name}${result?.filename ? ` (${result.filename})` : ''}`,
      commands: result?.executedCommands || ['show running-config'],
      durationMs: Date.now() - startedAt
    });
    res.json(result);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_BACKUP',
      status: 'error',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Erro ao gerar backup de ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


function computeConfigTextDiff(fromText, toText) {
  const linesA = String(fromText || '').replace(/\r\n/g, '\n').split('\n');
  const linesB = String(toText || '').replace(/\r\n/g, '\n').split('\n');
  const n = linesA.length;
  const m = linesB.length;
  const ops = [];

  if (n * m <= 2500000) {
    const stride = m + 1;
    const dp = new Int32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) {
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = m - 1; j >= 0; j--) {
        if (linesA[i] === linesB[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const a = dp[nextRow + j];
          const b = dp[row + j + 1];
          dp[row + j] = a >= b ? a : b;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (linesA[i] === linesB[j]) {
        ops.push({ type: 'eq', lineA: i + 1, lineB: j + 1, text: linesA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: 'del', lineA: i + 1, text: linesA[i] });
        i++;
      } else {
        ops.push({ type: 'add', lineB: j + 1, text: linesB[j] });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: 'del', lineA: i + 1, text: linesA[i] });
      i++;
    }
    while (j < m) {
      ops.push({ type: 'add', lineB: j + 1, text: linesB[j] });
      j++;
    }
  } else {
    const bSet = new Map();
    linesB.forEach((l, idx) => {
      if (!bSet.has(l)) bSet.set(l, []);
      bSet.get(l).push(idx);
    });
    let j = 0;
    for (let i = 0; i < n; i++) {
      const idxs = bSet.get(linesA[i]);
      const nextJ = idxs ? idxs.find((x) => x >= j) : -1;
      if (nextJ !== undefined && nextJ >= j) {
        while (j < nextJ) {
          ops.push({ type: 'add', lineB: j + 1, text: linesB[j] });
          j++;
        }
        ops.push({ type: 'eq', lineA: i + 1, lineB: j + 1, text: linesA[i] });
        j++;
      } else {
        ops.push({ type: 'del', lineA: i + 1, text: linesA[i] });
      }
    }
    while (j < m) {
      ops.push({ type: 'add', lineB: j + 1, text: linesB[j] });
      j++;
    }
  }

  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  const changedIndices = [];
  ops.forEach((op, idx) => {
    if (op.type === 'add') {
      addedLines += 1;
      changedIndices.push(idx);
    } else if (op.type === 'del') {
      removedLines += 1;
      changedIndices.push(idx);
    } else {
      unchangedLines += 1;
    }
  });

  const keepIdx = new Set();
  for (const idx of changedIndices) {
    for (let k = Math.max(0, idx - 3); k <= Math.min(ops.length - 1, idx + 3); k++) {
      keepIdx.add(k);
    }
  }

  const lines = [];
  let prevKept = -1;
  for (let idx = 0; idx < ops.length; idx++) {
    if (!keepIdx.has(idx)) continue;
    if (prevKept !== -1 && idx > prevKept + 1) {
      lines.push({ type: 'sep', text: `... (${idx - prevKept - 1} linha(s) idêntica(s) omitida(s)) ...` });
    }
    lines.push(ops[idx]);
    prevKept = idx;
    if (lines.length >= 2500) break;
  }

  return {
    addedLines,
    removedLines,
    unchangedLines,
    truncated: lines.length >= 2500,
    lines
  };
}

app.get('/api/olt/:id/config/backups', requireOp, (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const backups = listBackupFiles(olt.name);
  res.json({ ok: true, oltId: olt.id, oltName: olt.name, backups });
});

app.get('/api/olt/:id/config/diff', requireOp, (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const fromName = String(req.query?.from || '').trim();
  const toName = String(req.query?.to || '').trim();
  if (!fromName || !toName) {
    return res.status(400).json({ ok: false, message: 'Informe os parâmetros from e to para comparar backups.' });
  }
  const fromContent = poller.getBackupContent(olt, fromName);
  const toContent = poller.getBackupContent(olt, toName);
  if (fromContent === null || toContent === null) {
    return res.status(404).json({ ok: false, message: 'Um ou ambos os arquivos de backup não foram encontrados.' });
  }
  const diff = computeConfigTextDiff(fromContent, toContent);
  res.json({ ok: true, oltId: olt.id, oltName: olt.name, from: fromName, to: toName, ...diff });
});

app.get('/api/olt/:id/config/backups/:filename', requireOp, (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const content = poller.getBackupContent(olt, req.params.filename);
  if (content === null) return res.status(404).json({ ok: false, message: 'Backup não encontrado.' });
  res.json({ ok: true, filename: req.params.filename, content });
});

app.get('/api/parks/cli-catalog', requireOp, (_req, res) => {
  res.json({ ok: true, catalog: PARKS_CLI_CATALOG });
});

app.post('/api/olt/:id/cli/execute', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const {
    catalogId = '',
    commands = [],
    iface = '',
    serial = '',
    label = '',
    confirmedRisk = false,
    autoBackupBefore = false,
    allowPortBounce = false
  } = req.body || {};

  let rawCommands = Array.isArray(commands) ? commands.map((c) => String(c || '').trim()).filter(Boolean) : [];
  let effectiveAllowBounce = Boolean(allowPortBounce);
  let effectiveLabel = String(label || '').trim();

  if (catalogId) {
    const item = PARKS_CLI_CATALOG.find((c) => c.id === String(catalogId).trim());
    if (!item) return res.status(404).json({ ok: false, message: `Template CLI não encontrado: ${catalogId}` });
    if (item.requiresInterface && !String(iface || '').trim()) {
      return res.status(400).json({ ok: false, message: `Template "${item.title}" exige o parâmetro "iface" (ex.: gpon1/1).` });
    }
    if (item.requiresSerial && !String(serial || '').trim()) {
      return res.status(400).json({ ok: false, message: `Template "${item.title}" exige o parâmetro "serial".` });
    }
    rawCommands = item.commands.map((line) =>
      String(line)
        .replace(/\{iface\}/g, String(iface || '').trim())
        .replace(/\{serial\}/g, String(serial || '').trim())
    );
    effectiveAllowBounce = Boolean(item.allowPortBounce);
    if (!effectiveLabel) effectiveLabel = item.title;
  }

  if (rawCommands.length === 0) {
    return res.status(400).json({ ok: false, message: 'Nenhum comando CLI informado.' });
  }

  const risk = classifyCommandsRisk(rawCommands, { allowPortBounce: effectiveAllowBounce });
  if (risk.riskLevel === 'blocked' || risk.blockedCommands.length > 0) {
    auditAction(req, {
      category: 'olt_write',
      action: 'PARKS_CLI_EXECUTE',
      status: 'blocked',
      riskLevel: 'blocked',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: String(iface || '').trim(),
      serial: String(serial || '').trim(),
      summary: `CLI bloqueado por segurança em ${olt.name}: ${risk.blockedCommands.join(', ')}`,
      commands: rawCommands,
      detail: risk.impactSummary
    });
    return res.status(400).json({ ok: false, message: risk.impactSummary, risk });
  }

  if (risk.requiresTypedConfirm && !confirmedRisk) {
    return res.status(400).json({
      ok: false,
      requiresRiskConfirmation: true,
      message: `Comando de ALTO RISCO requer confirmação explícita (CONFIRMAR): ${risk.impactSummary}`,
      risk,
      commands: rawCommands
    });
  }

  const startedAt = Date.now();
  try {
    let preBackupFilename = null;
    if (autoBackupBefore) {
      const bkp = await poller.backupRunningConfig(olt, { actorCreds: req.actorCreds });
      preBackupFilename = bkp?.filename || null;
    }
    const result = await poller.execBatchCommands(olt, {
      commands: rawCommands,
      label: effectiveLabel || `CLI Parks (${risk.riskLevel})`,
      allowPortBounce: effectiveAllowBounce,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: risk.riskLevel === 'safe' ? 'ssh_diagnostic' : 'olt_write',
      action: 'PARKS_CLI_EXECUTE',
      status: result?.ok ? 'ok' : 'error',
      riskLevel: risk.riskLevel,
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: String(iface || '').trim(),
      serial: String(serial || '').trim(),
      summary: `${effectiveLabel || 'CLI Parks'} em ${olt.name} [${risk.riskLevel}]`,
      commands: result?.executedCommands || rawCommands,
      detail: result?.ok ? (preBackupFilename ? `Pre-backup: ${preBackupFilename}` : '') : result?.reason || '',
      durationMs: Date.now() - startedAt
    });
    res.json({ ...result, risk, preBackupFilename });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'PARKS_CLI_EXECUTE',
      status: 'error',
      riskLevel: risk.riskLevel,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Erro CLI Parks em ${olt.name}`,
      commands: rawCommands,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


app.post('/api/olt/:id/config/restore-preview', requireNocOrAdmin, (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const { filename, scope = 'iface', iface = '', serial = '' } = req.body || {};
  const cleanFile = String(filename || '').trim();
  if (!cleanFile) return res.status(400).json({ ok: false, message: 'Selecione um arquivo de backup.' });
  const content = poller.getBackupContent(olt, cleanFile);
  if (content === null) return res.status(404).json({ ok: false, message: 'Backup não encontrado.' });
  const plan = extractBackupRestorePlan(content, { scope, iface, serial });
  if (!plan.ok) return res.status(400).json(plan);
  res.json({
    ...plan,
    oltId: olt.id,
    oltName: olt.name,
    filename: cleanFile,
    risk: classifyCommandsRisk(plan.commands)
  });
});

app.post('/api/olt/:id/config/restore', requireNocOrAdmin, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const {
    filename,
    scope = 'iface',
    iface = '',
    serial = '',
    saveConfig = false,
    autoBackupBefore = true,
    confirmedRisk = false
  } = req.body || {};
  const cleanFile = String(filename || '').trim();
  if (!cleanFile) return res.status(400).json({ ok: false, message: 'Selecione um arquivo de backup.' });
  const content = poller.getBackupContent(olt, cleanFile);
  if (content === null) return res.status(404).json({ ok: false, message: 'Backup não encontrado.' });
  const plan = extractBackupRestorePlan(content, { scope, iface, serial });
  if (!plan.ok) return res.status(400).json(plan);
  if (!confirmedRisk) {
    return res.status(400).json({
      ok: false,
      requiresRiskConfirmation: true,
      message: `Restauração de backup é operação de ALTO RISCO e exige confirmação explícita (CONFIRMAR).`,
      plan
    });
  }
  const startedAt = Date.now();
  try {
    const result = await poller.restoreOltConfigSection(olt, {
      commands: plan.commands,
      iface: plan.iface,
      saveConfig: Boolean(saveConfig),
      autoBackupBefore: autoBackupBefore !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_CONTINGENCY_RESTORE',
      status: result?.ok ? 'ok' : 'error',
      riskLevel: 'high',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: plan.iface,
      serial: plan.serial || '',
      summary: `Contingência: restauração de ${plan.onuCount} ONU(s) na ${plan.iface} de ${olt.name} via ${cleanFile}`,
      commands: result?.executedCommands || plan.commands,
      detail: result?.preBackupFilename ? `Pre-backup: ${result.preBackupFilename}` : '',
      durationMs: Date.now() - startedAt
    });
    res.json({ ...result, plan });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    auditAction(req, {
      category: 'olt_write',
      action: 'OLT_CONTINGENCY_RESTORE',
      status: 'error',
      riskLevel: 'high',
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: plan.iface,
      serial: plan.serial || '',
      summary: `Falha na restauração de contingência em ${olt.name}`,
      detail: reason,
      durationMs: Date.now() - startedAt
    });
    res.status(500).json({ ok: false, reason, message: reason });
  }
});


// Add / Import / Remove OLTs
app.post('/api/olts', requireAdminOrCtl, (req, res) => {
  const { name, host, port, originGroup, username, password, notes } = req.body || {};
  if (!name || !host) {
    return res.status(400).json({ ok: false, message: 'Nome e IP são obrigatórios.' });
  }
  const newOlt = {
    id: `olt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: String(name).trim(),
    host: String(host).trim(),
    port: parseInt(port || '22', 10) || 22,
    originGroup: originGroup ? String(originGroup).trim() : config.cityName || 'Rede Unificada',
    username: username ? String(username).trim() : '',
    password: password ? encryptSecret(String(password), vaultKeySession) : '',
    notes: notes ? String(notes).trim() : ''
  };
  config.customOlts.push(newOlt);
  saveConfig(config);
  poller.addTaskLog('ok', newOlt.name, newOlt.host, `[${req.operator.username}] Nova OLT adicionada à rede unificada.`);
  auditAction(req, {
    category: 'inventory',
    action: 'OLT_ADD',
    status: 'ok',
    oltId: newOlt.id,
    oltName: newOlt.name,
    oltHost: newOlt.host,
    summary: `Nova OLT adicionada: ${newOlt.name} (${newOlt.host})`
  });
  broadcastInventory();
  if (ROLE !== 'backup') {
    poller.runPingSweep();
  } else {
    poller.checkSingleOlt(newOlt).then(() => poller.emitState());
  }
  res.json({ ok: true, id: newOlt.id });
});

app.post('/api/olts/import', requireAdminOrCtl, (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  let added = 0;
  for (const it of items) {
    if (!it || !it.name || !it.host) continue;
    const host = String(it.host).trim();
    const exists = config.customOlts.find((o) => o.host === host || o.name === String(it.name).trim());
    if (exists) {
      exists.host = host;
      exists.port = parseInt(it.port || exists.port || '22', 10) || 22;
      if (it.originGroup) exists.originGroup = String(it.originGroup).trim();
      if (it.username) exists.username = String(it.username).trim();
      if (it.password) exists.password = encryptSecret(String(it.password), vaultKeySession);
    } else {
      config.customOlts.push({
        id: `olt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: String(it.name).trim(),
        host,
        port: parseInt(it.port || '22', 10) || 22,
        originGroup: String(it.originGroup || config.cityName || 'Rede Unificada').trim(),
        username: it.username ? String(it.username).trim() : '',
        password: it.password ? encryptSecret(String(it.password), vaultKeySession) : '',
        notes: it.notes ? String(it.notes).trim() : ''
      });
      added++;
    }
  }
  saveConfig(config);
  auditAction(req, {
    category: 'inventory',
    action: 'OLT_IMPORT',
    status: 'ok',
    summary: `Importação CSV de OLTs (${items.length} linhas, ${added} novas)`
  });
  broadcastInventory();
  if (ROLE !== 'backup') {
    poller.runPingSweep();
  }
  res.json({ ok: true, added, total: config.customOlts.length });
});

app.delete('/api/olts/:id', requireAdminOrCtl, (req, res) => {
  config = loadConfigIfChanged(config);
  const idx = config.customOlts.findIndex((o) => o.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  }
  const removed = config.customOlts.splice(idx, 1)[0];
  saveConfig(config);
  poller.addTaskLog('info', removed.name, removed.host, `[${req.operator.username}] OLT removida do inventário.`);
  auditAction(req, {
    category: 'inventory',
    action: 'OLT_DELETE',
    status: 'ok',
    oltId: removed.id,
    oltName: removed.name,
    oltHost: removed.host,
    summary: `OLT removida: ${removed.name} (${removed.host})`
  });
  broadcastInventory();
  res.json({ ok: true });
});

app.post('/api/ssh-hosts', requireAdminOrCtl, (req, res) => {
  const { name, host, port, username, password } = req.body || {};
  if (!host) {
    return res.status(400).json({ ok: false, message: 'Host/IP é obrigatório.' });
  }
  const entry = {
    id: `sshhost-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: String(name || host).trim(),
    host: String(host).trim(),
    port: parseInt(port || '22', 10) || 22,
    username: username ? String(username).trim() : '',
    password: password ? encryptSecret(String(password), vaultKeySession) : ''
  };
  config.sshHosts = [...(config.sshHosts || []), entry];
  saveConfig(config);
  auditAction(req, {
    category: 'inventory',
    action: 'SSH_HOST_ADD',
    status: 'ok',
    oltHost: entry.host,
    oltName: entry.name,
    summary: `Host SSH cadastrado: ${entry.name} (${entry.host})`
  });
  broadcastInventory();
  res.json({ ok: true, host: { ...entry, password: undefined, hasPassword: Boolean(password) } });
});

app.delete('/api/ssh-hosts/:id', requireAdminOrCtl, (req, res) => {
  const removed = (config.sshHosts || []).find((h) => h.id === req.params.id);
  config.sshHosts = (config.sshHosts || []).filter((h) => h.id !== req.params.id);
  saveConfig(config);
  auditAction(req, {
    category: 'inventory',
    action: 'SSH_HOST_DELETE',
    status: 'ok',
    oltHost: removed?.host || '',
    oltName: removed?.name || req.params.id,
    summary: `Host SSH removido: ${removed?.name || req.params.id}`
  });
  broadcastInventory();
  res.json({ ok: true });
});

app.put('/api/olt/:id/override', requireAdminOrCtl, (req, res) => {
  const oltId = req.params.id;
  const olt = getCombinedOlts().find((o) => o.id === oltId);
  const {
    alias,
    customUsername,
    customPassword,
    clearCustomPassword,
    customSnmpCommunity,
    clearCustomSnmpCommunity,
    notes
  } = req.body || {};
  config = loadConfigIfChanged(config);
  const existing = config.oltOverrides[oltId] || {};
  config.oltOverrides[oltId] = {
    alias: alias !== undefined ? String(alias || '').trim().slice(0, 64) : existing.alias || '',
    customUsername: customUsername !== undefined ? String(customUsername).trim() : existing.customUsername,
    customPassword: clearCustomPassword
      ? ''
      : customPassword !== undefined && customPassword !== ''
      ? encryptSecret(String(customPassword), vaultKeySession)
      : existing.customPassword,
    customSnmpCommunity: clearCustomSnmpCommunity
      ? ''
      : customSnmpCommunity !== undefined && customSnmpCommunity !== ''
      ? encryptSecret(String(customSnmpCommunity).trim(), vaultKeySession)
      : existing.customSnmpCommunity,
    notes: notes !== undefined ? String(notes) : existing.notes
  };
  saveConfig(config);
  const changedKeys = [];
  if (alias !== undefined) changedKeys.push('alias');
  if (customUsername !== undefined) changedKeys.push('customUsername');
  if (clearCustomPassword || (customPassword !== undefined && customPassword !== '')) changedKeys.push('customPassword');
  if (clearCustomSnmpCommunity || (customSnmpCommunity !== undefined && customSnmpCommunity !== '')) changedKeys.push('customSnmpCommunity');
  if (notes !== undefined) changedKeys.push('notes');
  auditAction(req, {
    category: 'config_change',
    action: 'OLT_OVERRIDE',
    status: 'ok',
    oltId,
    oltName: olt?.name || oltId,
    oltHost: olt?.host || '',
    summary: `Override/Alias de OLT atualizado (${olt?.name || oltId})`,
    detail: changedKeys.length ? `Campos: ${changedKeys.join(', ')}` : ''
  });
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  if (customSnmpCommunity !== undefined || clearCustomSnmpCommunity) {
    poller.runSnmpSweep({ walkOnus: true }).catch(() => {});
  }
  res.json({ ok: true, olts: getPublicOlts(true) });
});

app.put(['/api/olts/aliases', '/api/ctl/olts/aliases'], requireAdminOrCtl, (req, res) => {
  const { aliases = {}, applyDefaults = false } = req.body || {};
  config = loadConfigIfChanged(config);
  config.oltOverrides = config.oltOverrides || {};
  let updatedCount = 0;
  if (applyDefaults) {
    for (const o of config.customOlts || []) {
      const defAlias = deriveDefaultOltAlias(o.name, o.originGroup);
      const prev = config.oltOverrides[o.id] || {};
      config.oltOverrides[o.id] = { ...prev, alias: defAlias };
      updatedCount += 1;
    }
  }
  if (aliases && typeof aliases === 'object') {
    for (const [oltId, rawAlias] of Object.entries(aliases)) {
      const target = (config.customOlts || []).find((o) => o.id === oltId || o.name.toLowerCase() === String(oltId).toLowerCase());
      if (!target) continue;
      const cleanAlias = String(rawAlias || '').trim().slice(0, 64);
      const prev = config.oltOverrides[target.id] || {};
      config.oltOverrides[target.id] = { ...prev, alias: cleanAlias };
      updatedCount += 1;
    }
  }
  saveConfig(config);
  auditAction(req, {
    category: 'config_change',
    action: 'OLT_ALIASES_UPDATE',
    status: 'ok',
    summary: applyDefaults
      ? `Aliases padrão das OLTs aplicados (${updatedCount})`
      : `Aliases de ${updatedCount} OLT(s) atualizados`
  });
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, updatedCount, olts: getPublicOlts(true) });
});

const SERVER_ADMIN_CONFIG_KEYS = new Set([
  'cityName',
  'pingIntervalSec',
  'autoRefreshMin',
  'idleTimeoutMin',
  'unconfRefreshSec',
  'sshTimeoutMs',
  'snmpEnabled',
  'snmpPollSec',
  'snmpCommunity',
  'clearSnmpCommunity',
  'sharedCacheDir',
  'cluster',
  'customRepoUrl',
  'releasePortalPassword',
  'audit',
  'accessControl',
  'backupSchedule',
  'universalUsername',
  'serverAccountUsername',
  'universalPassword',
  'serverAccountPassword',
  'clearUniversalPassword',
  'clearServerAccount'
]);

app.get('/api/config/backups', requireOp, (req, res) => {
  if (!hasServerAdminPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Histórico de configuração restrito ao Admin e Servidor.' });
  }
  res.json({ ok: true, backups: listConfigBackups() });
});

app.post('/api/server/test-ssh', async (req, res) => {
  if (config.initialized) {
    const sess = operatorAuth.getSessionFromRequest(req);
    if (!sess) {
      return res.status(401).json({ ok: false, authRequired: true, message: 'Autenticação SSH pessoal obrigatória.' });
    }
    if (!hasServerAdminPrivilege(sess)) {
      return res.status(403).json({
        ok: false,
        message: 'Apenas Admin ou Servidor podem testar a conta SSH dedicada do servidor.'
      });
    }
    req.operator = sess;
  }
  const user = String(req.body?.username || '').trim();
  const pass = String(req.body?.password || '');
  const oltId = String(req.body?.oltId || '').trim();
  if (!user || !pass) {
    return res.status(400).json({ ok: false, message: 'Informe usuário e senha da conta SSH para testar.' });
  }
  const bodyOlts = Array.isArray(req.body?.olts)
    ? req.body.olts.filter((o) => o && o.host).map((o, idx) => ({
        id: o.id || `setup-olt-${idx}`,
        name: String(o.name || o.host).trim(),
        host: String(o.host).trim(),
        port: parseInt(o.port || '22', 10) || 22
      }))
    : [];
  const combined = getCombinedOlts().filter((o) => o && o.host);
  const allOlts = bodyOlts.length > 0 ? bodyOlts : combined;
  const states = poller.getStatesMap() || {};
  let targets = oltId ? allOlts.filter((o) => o.id === oltId) : [...allOlts];
  targets.sort((a, b) => {
    const score = (s) => (s === 'online' ? 0 : s === 'degraded' ? 1 : 2);
    return score(states[a.id]?.status) - score(states[b.id]?.status);
  });
  targets = targets.slice(0, 3);
  if (targets.length === 0) {
    return res.status(404).json({ ok: false, message: 'Nenhuma OLT cadastrada para testar.' });
  }
  let lastErr = null;
  for (const olt of targets) {
    const r = await operatorAuth.verifySshLoginOnOlt(olt, user, pass, 7000);
    if (r.ok) {
      return res.json({
        ok: true,
        oltName: olt.name,
        oltHost: olt.host,
        message: `Autenticado com sucesso em ${olt.name} (${olt.host}).`
      });
    }
    lastErr = { olt, ...r };
    if (r.kind === 'auth_failed') break;
  }
  res.status(lastErr?.kind === 'auth_failed' ? 401 : 503).json({
    ok: false,
    oltName: lastErr?.olt?.name || '',
    oltHost: lastErr?.olt?.host || '',
    message:
      lastErr?.kind === 'auth_failed'
        ? `Credenciais recusadas pela OLT (${lastErr.olt?.name}).`
        : lastErr?.message || 'Nenhuma OLT acessível para validar o login SSH.'
  });
});

function applyConfigPatch(body) {
  config = loadConfigIfChanged(config);
  const changedKeys = Object.keys(body || {}).filter((k) => body[k] !== undefined);
  const hasSrvUser = body.universalUsername !== undefined || body.serverAccountUsername !== undefined;
  const nextSrvUser = String(
    body.serverAccountUsername !== undefined ? body.serverAccountUsername : body.universalUsername ?? ''
  ).trim();
  const rawSrvPass = body.serverAccountPassword !== undefined ? body.serverAccountPassword : body.universalPassword;
  const hasNewSrvPass = rawSrvPass !== undefined && String(rawSrvPass) !== '';
  const clearServerAccount =
    Boolean(body.clearServerAccount || body.clearUniversalPassword) ||
    (hasSrvUser && !nextSrvUser && !hasNewSrvPass);

  config = {
    ...config,
    ...(body.initialized !== undefined ? { initialized: Boolean(body.initialized) } : {}),
    ...(body.cityName !== undefined ? { cityName: String(body.cityName).trim() || 'Rede Unificada' } : {}),
    ...(body.pingIntervalSec !== undefined ? { pingIntervalSec: Math.max(15, Number(body.pingIntervalSec) || 30) } : {}),
    ...(body.autoRefreshMin !== undefined && Number.isFinite(Number(body.autoRefreshMin))
      ? { autoRefreshMin: Math.min(60, Math.max(0, Number(body.autoRefreshMin))) }
      : {}),
    ...(body.idleTimeoutMin !== undefined && Number.isFinite(Number(body.idleTimeoutMin))
      ? { idleTimeoutMin: Math.min(240, Math.max(0, Number(body.idleTimeoutMin))) }
      : {}),
    ...(body.unconfRefreshSec !== undefined && Number.isFinite(Number(body.unconfRefreshSec))
      ? {
          unconfRefreshSec:
            Number(body.unconfRefreshSec) <= 0 ? 0 : Math.max(60, Math.min(3600, Number(body.unconfRefreshSec)))
        }
      : {}),
    ...(body.snmpEnabled !== undefined ? { snmpEnabled: Boolean(body.snmpEnabled) } : {}),
    ...(body.snmpPollSec !== undefined && Number.isFinite(Number(body.snmpPollSec))
      ? { snmpPollSec: Math.max(15, Math.min(600, Number(body.snmpPollSec))) }
      : {}),
    ...(body.snmpCommunity !== undefined && String(body.snmpCommunity).trim() !== ''
      ? { snmpCommunity: encryptSecret(String(body.snmpCommunity).trim(), vaultKeySession) }
      : {}),
    ...(body.clearSnmpCommunity ? { snmpCommunity: '' } : {}),
    ...(body.sshTimeoutMs !== undefined ? { sshTimeoutMs: Math.max(8000, Number(body.sshTimeoutMs) || 18000) } : {}),
    ...(body.sharedCacheDir !== undefined ? { sharedCacheDir: String(body.sharedCacheDir).trim() } : {}),
    ...(body.customRepoUrl !== undefined || (body.releasePortalPassword !== undefined && String(body.releasePortalPassword).trim() !== '')
      ? {
          releaseRepo: normalizeReleaseRepoConfig({
            ...(config.releaseRepo || {}),
            ...(body.customRepoUrl !== undefined ? { customRepoUrl: String(body.customRepoUrl).trim() } : {}),
            ...(body.releasePortalPassword && String(body.releasePortalPassword).trim()
              ? (() => {
                  const h = hashPortalPassword(String(body.releasePortalPassword).trim());
                  return { passwordSalt: h.salt, passwordHash: h.hash };
                })()
              : {})
          })
        }
      : {}),
    ...(body.audit && typeof body.audit === 'object'
      ? {
          audit: normalizeAuditConfig({
            ...(config.audit || {}),
            ...body.audit
          })
        }
      : {}),
    ...(body.cluster && typeof body.cluster === 'object'
      ? {
          cluster: normalizeClusterConfig({
            ...(config.cluster || {}),
            ...body.cluster
          })
        }
      : {}),
    ...(body.accessControl && typeof body.accessControl === 'object'
      ? {
          accessControl: normalizeAccessControlConfig({
            ...(config.accessControl || DEFAULT_ACCESS_CONTROL),
            ...body.accessControl
          })
        }
      : {}),
    ...(body.network && typeof body.network === 'object'
      ? {
          network: normalizeNetworkConfig({
            ...(config.network || DEFAULT_NETWORK),
            ...body.network
          })
        }
      : {}),
    ...(body.backupSchedule && typeof body.backupSchedule === 'object'
      ? {
          backupSchedule: normalizeBackupScheduleConfig({
            ...(config.backupSchedule || DEFAULT_BACKUP_SCHEDULE),
            ...body.backupSchedule
          })
        }
      : {}),
    ...(body.alarms && typeof body.alarms === 'object'
      ? (() => {
          const prevAlarms = config.alarms || DEFAULT_ALARMS;
          const nextRaw = normalizeAlarmsConfig({ ...prevAlarms, ...body.alarms });
          nextRaw.telegramBotToken = body.alarms.clearTelegramBotToken
            ? ''
            : body.alarms.telegramBotToken && String(body.alarms.telegramBotToken).trim()
            ? encryptSecret(String(body.alarms.telegramBotToken).trim(), vaultKeySession)
            : prevAlarms.telegramBotToken || '';
          nextRaw.webhookUrl = body.alarms.clearWebhookUrl
            ? ''
            : body.alarms.webhookUrl && String(body.alarms.webhookUrl).trim()
            ? encryptSecret(String(body.alarms.webhookUrl).trim(), vaultKeySession)
            : prevAlarms.webhookUrl || '';
          return { alarms: nextRaw };
        })()
      : {}),
    ...(clearServerAccount
      ? { universalUsername: '', universalPassword: '', clusterPassiveVault: '' }
      : {
          ...(hasSrvUser ? { universalUsername: nextSrvUser } : {}),
          ...(hasNewSrvPass ? { universalPassword: encryptSecret(String(rawSrvPass), vaultKeySession) } : {})
        }),
    ...(Array.isArray(body.presets)
      ? {
          presetsCustomized: true,
          presets: body.presets.map((p, idx) => normalizePreset(p, idx)).filter(Boolean)
        }
      : {})
  };
  saveConfig(config);
  refreshMirroredPassiveCreds();
  if ((body.cluster && typeof body.cluster === 'object') || body.customRepoUrl !== undefined) {
    mirrorClusterToClientJson(config.cluster, config.releaseRepo);
  }
  if (body.audit && typeof body.audit === 'object') {
    auditLogger.pruneExpired();
  }
  return changedKeys;
}

app.put(['/api/config', '/api/settings'], requireNocOrAdmin, (req, res) => {
  const body = req.body || {};
  const changedKeys = Object.keys(body).filter((k) => body[k] !== undefined);
  if (!hasServerAdminPrivilege(req.operator) && changedKeys.some((k) => SERVER_ADMIN_CONFIG_KEYS.has(k))) {
    return res.status(403).json({
      ok: false,
      message: 'Permissão negada: apenas Admin ou Servidor podem alterar configurações do servidor.'
    });
  }
  applyConfigPatch(body);
  auditAction(req, {
    category: 'config_change',
    action: 'CONFIG_UPDATE',
    status: 'ok',
    summary: `Configurações do servidor alteradas (${changedKeys.length} campo(s))`,
    detail: changedKeys.length ? `Chaves alteradas: ${changedKeys.join(', ')}` : ''
  });
  poller.start();
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, config: sanitizeConfigForClient(config, isVaultUnlocked()), serverInfo: getServerInfo() });
});

function _isCtlRequestAuthorized(req) {
  const ip = extractClientIp(req);
  const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const hdrTok = String(req.headers['x-parksnm-ctl-token'] || '').trim();
  if (isLoopback && hdrTok && hdrTok.length === CTL_TOKEN.length) {
    try {
      return crypto.timingSafeEqual(Buffer.from(hdrTok, 'utf8'), Buffer.from(CTL_TOKEN, 'utf8'));
    } catch {}
  }
  return false;
}

function requireAdminOrCtl(req, res, next) {
  if (_isCtlRequestAuthorized(req)) {
    const actor = String(req.headers['x-parksnm-ctl-actor'] || 'ssh-cli').trim().slice(0, 64) || 'ssh-cli';
    req.operator = {
      username: actor,
      originRole: ROLE,
      workstationHost: os.hostname(),
      workstationUser: actor,
      profile: 'admin'
    };
    req.isCtlLocal = true;
    return next();
  }
  const sess = operatorAuth.getSessionFromRequest(req);
  if (!sess) {
    return res.status(401).json({ ok: false, authRequired: true, message: 'Autenticação obrigatória.' });
  }
  if (!hasServerAdminPrivilege(sess)) {
    return res.status(403).json({ ok: false, message: 'Acesso restrito ao Admin ou Servidor com escrita.' });
  }
  req.operator = sess;
  req.actorCreds = {
    username: sess.username,
    password: sess.password,
    credSource: 'operator'
  };
  next();
}

function _buildAdminOverviewPayload() {
  const olts = getCombinedOlts();
  const snap = poller.getSnapshot();
  const states = snap?.states || {};
  let oltsOnline = 0;
  let oltsOffline = 0;
  for (const o of olts) {
    if (states[o.id]?.status === 'online') oltsOnline += 1;
    else if (states[o.id]?.status === 'offline') oltsOffline += 1;
  }
  let storageStats = { available: false, engine: 'json-fallback' };
  try {
    storageStats = getSqliteStore(DATA_DIR).getStats();
  } catch {}
  return {
    ok: true,
    serverInfo: getServerInfo(),
    network: normalizeNetworkConfig(config.network),
    tlsActive: SERVER_TLS_ACTIVE,
    discoveryDisabled: DISCOVERY_DISABLED,
    uptimeSec: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    vaultUnlocked: isVaultUnlocked(),
    autoUnlockConfigured: Boolean(config.autoUnlockWrap),
    storage: storageStats,
    oltsTotal: olts.length,
    oltsOnline,
    oltsOffline,
    activeSessions: operatorAuth.listActiveSessions().map(sanitizeOperator),
    activeAlarmsCount: alarmManager.listAlarms({ activeOnly: true, limit: 200 }).length,
    activeIncidents: outageCorrelator.listIncidents({ activeOnly: true, limit: 30 }),
    config: sanitizeConfigForClient(config, isVaultUnlocked()),
    updatedAt: new Date().toISOString()
  };
}

app.get(['/api/admin/overview', '/api/ctl/overview'], requireAdminOrCtl, (_req, res) => {
  res.json(_buildAdminOverviewPayload());
});

app.get(['/api/admin/config-full', '/api/ctl/config'], requireAdminOrCtl, (_req, res) => {
  config = loadConfigIfChanged(config);
  res.json({ ok: true, config: sanitizeConfigForClient(config, isVaultUnlocked()), serverInfo: getServerInfo() });
});

app.put('/api/ctl/config', requireAdminOrCtl, (req, res) => {
  const changedKeys = applyConfigPatch(req.body || {});
  auditAction(req, {
    category: 'config_change',
    action: 'CTL_CONFIG_UPDATE',
    status: 'ok',
    summary: `Configuração via CLI/Admin (${changedKeys.length} campo(s))`,
    detail: changedKeys.length ? `Chaves: ${changedKeys.join(', ')}` : ''
  });
  poller.start();
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'ssh-cli' });
  res.json({ ok: true, config: sanitizeConfigForClient(config, isVaultUnlocked()), serverInfo: getServerInfo() });
});

function _buildAdminUsersListPayload() {
  const ac = normalizeAccessControlConfig(config.accessControl);
  const activeSessions = operatorAuth.listActiveSessions().map(sanitizeOperator);
  const persistedList = operatorAuth.listKnownUsers();
  const persistedMap = new Map(persistedList.map((u) => [String(u.username).toLowerCase(), u]));
  const auditRecent = auditLogger.query({ limit: 400 }).entries || [];
  const allUsernames = new Set([
    ...Array.from(persistedMap.keys()),
    ...Object.keys(ac.userProfiles || {}),
    ...activeSessions.map((s) => String(s.username || '').toLowerCase()).filter(Boolean),
    ...auditRecent.map((e) => String(e.actorUser || '').toLowerCase()).filter(Boolean)
  ]);

  const users = Array.from(allUsernames)
    .sort()
    .map((username) => {
      const k = persistedMap.get(username);
      const userSess = activeSessions.filter((s) => String(s.username || '').toLowerCase() === username);
      return {
        username,
        displayName: k?.displayName || username,
        profile: ac.userProfiles[username] || ac.defaultProfile,
        isExplicitProfile: Boolean(ac.userProfiles[username]),
        accessStatus: k?.accessStatus || 'active',
        loginCount: Number(k?.loginCount || 0),
        firstLoginAt: k?.firstLoginAt || '',
        lastLoginAt: k?.lastLoginAt || userSess[0]?.lastSeenAt || '',
        lastOriginRole: k?.lastOriginRole || userSess[0]?.originRole || '',
        lastClientIp: k?.lastClientIp || userSess[0]?.clientIp || '',
        lastWorkstationHost: k?.lastWorkstationHost || userSess[0]?.workstationHost || '',
        lastWorkstationUser: k?.lastWorkstationUser || userSess[0]?.workstationUser || '',
        lastValidatedOlt: k?.lastValidatedOlt || userSess[0]?.validatedOnOltName || '',
        notes: k?.notes || '',
        updatedBy: k?.updatedBy || '',
        updatedAt: k?.updatedAt || '',
        activeSessionsCount: userSess.length
      };
    });

  return {
    ok: true,
    defaultProfile: ac.defaultProfile,
    whitelistMode: Boolean(ac.whitelistMode),
    userProfiles: ac.userProfiles,
    users,
    knownUsers: users,
    activeSessions
  };
}

app.get(['/api/admin/users', '/api/ctl/users'], requireAdminOrCtl, (_req, res) => {
  res.json(_buildAdminUsersListPayload());
});

app.get('/api/admin/users/export.csv', requireAdminOrCtl, (_req, res) => {
  const { knownUsers } = _buildAdminUsersListPayload();
  const rows = knownUsers.map((u) => [
    u.username,
    u.displayName,
    u.profile,
    u.accessStatus,
    u.loginCount,
    u.firstLoginAt,
    u.lastLoginAt,
    u.lastClientIp,
    u.lastWorkstationHost,
    u.lastValidatedOlt,
    u.activeSessionsCount,
    u.notes
  ]);
  return writeCsvStream(
    res,
    makeExportFilename('ParksNM_Usuarios_Registrados', 'csv'),
    ['Usuario', 'Nome', 'Perfil', 'Status_Acesso', 'Total_Logins', 'Primeiro_Login', 'Ultimo_Login', 'Ultimo_IP', 'Estacao', 'OLT_Validada', 'Sessoes_Ativas', 'Observacoes'],
    rows
  );
});

app.put(['/api/admin/users/:username/access', '/api/ctl/users/:username/access'], requireAdminOrCtl, (req, res) => {
  const username = String(req.params.username || '').trim().toLowerCase().slice(0, 64);
  if (!username) return res.status(400).json({ ok: false, message: 'Usuário inválido.' });
  const { accessStatus, profile, displayName, notes } = req.body || {};

  if (profile !== undefined) {
    const normalized = normalizeAccessProfileName(profile);
    if (!normalized) {
      return res.status(400).json({ ok: false, message: 'Perfil inválido (readonly, field_tech, operator, noc, admin).' });
    }
    config = loadConfigIfChanged(config);
    const ac = normalizeAccessControlConfig(config.accessControl);
    ac.userProfiles[username] = normalized;
    config = { ...config, accessControl: ac };
    saveConfig(config);
    // Atualiza em tempo real todas sessões ativas desse usuário para refletir no Cluster sem precisar deslogar
    const entries = operatorAuth.sessions?.entries ? Array.from(operatorAuth.sessions.entries()) : [];
    for (const [, s] of entries) {
      if (String(s?.username || '').toLowerCase() === username) {
        s.profile = normalized;
      }
    }
  }

  const updated = operatorAuth.updateKnownUser(username, {
    ...(accessStatus !== undefined ? { accessStatus } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(notes !== undefined ? { notes } : {}),
    updatedBy: req.operator?.username || 'admin'
  });

  if (updated && (updated.accessStatus === 'blacklisted' || updated.accessStatus === 'suspended')) {
    const entries = operatorAuth.sessions?.entries ? Array.from(operatorAuth.sessions.entries()) : [];
    for (const [fullTok, s] of entries) {
      if (String(s?.username || '').toLowerCase() === username) {
        if (s.nodeId) disconnectNodeSsh(s.nodeId, s.clientIp, `Usuário bloqueado (${updated.accessStatus})`, fullTok);
        operatorAuth.logout(fullTok, req);
      }
    }
  }

  auditAction(req, {
    category: 'config_change',
    action: 'USER_ACCESS_UPDATE',
    status: 'ok',
    summary: `Controle de acesso de ${username}: status=${updated?.accessStatus || 'active'}${profile ? `, perfil=${profile}` : ''}`
  });
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, user: updated, ..._buildAdminUsersListPayload() });
});

app.put(['/api/admin/users/:username/profile', '/api/ctl/users/:username/profile'], requireAdminOrCtl, (req, res) => {
  const username = String(req.params.username || '').trim().toLowerCase().slice(0, 64);
  const rawProf = req.body?.profile;
  const normalized = normalizeAccessProfileName(rawProf);
  if (!username || !normalized) {
    return res.status(400).json({ ok: false, message: 'Usuário ou perfil inválido (use readonly, field_tech, operator, noc ou admin).' });
  }
  config = loadConfigIfChanged(config);
  const ac = normalizeAccessControlConfig(config.accessControl);
  ac.userProfiles[username] = normalized;
  config = { ...config, accessControl: ac };
  saveConfig(config);
  const entries = operatorAuth.sessions?.entries ? Array.from(operatorAuth.sessions.entries()) : [];
  for (const [, s] of entries) {
    if (String(s?.username || '').toLowerCase() === username) {
      s.profile = normalized;
    }
  }
  auditAction(req, {
    category: 'config_change',
    action: 'USER_PROFILE_SET',
    status: 'ok',
    summary: `Perfil de acesso de ${username} definido como ${normalized}`
  });
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, username, profile: normalized, accessControl: ac });
});

app.delete(['/api/admin/users/:username/profile', '/api/ctl/users/:username/profile'], requireAdminOrCtl, (req, res) => {
  const username = String(req.params.username || '').trim().toLowerCase().slice(0, 64);
  config = loadConfigIfChanged(config);
  const ac = normalizeAccessControlConfig(config.accessControl);
  delete ac.userProfiles[username];
  config = { ...config, accessControl: ac };
  saveConfig(config);
  auditAction(req, {
    category: 'config_change',
    action: 'USER_PROFILE_RESET',
    status: 'ok',
    summary: `Perfil customizado removido de ${username} (retornou ao padrão ${ac.defaultProfile})`
  });
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, username, accessControl: ac });
});

app.post(['/api/admin/sessions/revoke', '/api/ctl/sessions/revoke'], requireAdminOrCtl, (req, res) => {
  const { username, nodeId, tokenPrefix, all } = req.body || {};
  const now = Date.now();
  const entries = operatorAuth.sessions?.entries ? Array.from(operatorAuth.sessions.entries()) : [];
  let revokedCount = 0;
  for (const [fullTok, s] of entries) {
    if (!s || (s.expiresAt && s.expiresAt <= now)) continue;
    const matchAll = Boolean(all);
    const matchUser = username && String(s.username || '').toLowerCase() === String(username).trim().toLowerCase();
    const matchNode = nodeId && String(s.nodeId || '') === String(nodeId).trim();
    const matchTok = tokenPrefix && String(fullTok || '').startsWith(String(tokenPrefix).trim());
    if (matchAll || matchUser || matchNode || matchTok) {
      if (s.nodeId) disconnectNodeSsh(s.nodeId, s.clientIp, 'Sessão encerrada pelo administrador', fullTok);
      operatorAuth.logout(fullTok, req);
      revokedCount += 1;
    }
  }
  auditAction(req, {
    category: 'auth',
    action: 'SESSIONS_REVOKE',
    status: 'ok',
    summary: `Sessões encerradas (${revokedCount})`,
    detail: all ? 'Todas as sessões ativas' : `Filtro: user=${username || ''} node=${nodeId || ''} prefix=${tokenPrefix || ''}`
  });
  broadcastEvent({ type: 'cluster-nodes-updated', nodes: clusterSync.listNodes() });
  res.json({ ok: true, revokedCount, activeSessions: operatorAuth.listActiveSessions().map(sanitizeOperator) });
});

app.post(['/api/admin/config/backups/create', '/api/ctl/backups/create'], requireAdminOrCtl, (req, res) => {
  const label = String(req.body?.label || (req.isCtlLocal ? 'ssh-manual' : 'admin-manual')).trim();
  const snap = createManualConfigBackup(label);
  if (!snap) return res.status(500).json({ ok: false, message: 'Não foi possível criar snapshot.' });
  auditAction(req, {
    category: 'config_change',
    action: 'CONFIG_BACKUP_CREATE',
    status: 'ok',
    summary: `Backup manual de configuração criado: ${snap.filename}`
  });
  res.json({ ok: true, backup: snap, backups: listConfigBackups() });
});

app.post(['/api/admin/config/backups/restore', '/api/ctl/backups/restore'], requireAdminOrCtl, (req, res) => {
  const filename = String(req.body?.filename || '').trim();
  const out = restoreConfigBackup(filename);
  if (!out.ok) return res.status(400).json(out);
  config = out.config;
  tryAutoUnlock();
  refreshMirroredPassiveCreds();
  auditAction(req, {
    category: 'config_change',
    action: 'CONFIG_RESTORE',
    status: 'ok',
    summary: `Configuração restaurada do snapshot ${out.restoredFrom}`
  });
  poller.start();
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'admin' });
  res.json({ ok: true, restoredFrom: out.restoredFrom, config: sanitizeConfigForClient(config, isVaultUnlocked()) });
});

app.post(['/api/admin/sqlite/backup', '/api/ctl/sqlite/backup'], requireAdminOrCtl, (req, res) => {
  try {
    const store = getSqliteStore(DATA_DIR);
    if (!store.available || !store.db) {
      return res.status(400).json({ ok: false, message: 'SQLite WAL indisponível neste ambiente.' });
    }
    store.checkpoint();
    const backupsDir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const filename = `state-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`;
    const destPath = path.join(backupsDir, filename);
    store.db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
    const st = fs.statSync(destPath);
    auditAction(req, {
      category: 'config_change',
      action: 'SQLITE_BACKUP',
      status: 'ok',
      summary: `Backup SQLite gerado: ${filename} (${st.size} B)`
    });
    res.json({ ok: true, filename, path: destPath, sizeBytes: st.size });
  } catch (err) {
    res.status(500).json({ ok: false, message: err?.message || 'Falha ao exportar SQLite.' });
  }
});

app.post('/api/ctl/vault/configure', requireAdminOrCtl, (req, res) => {
  const { username, password, oltId, oltName, oltHost, oltPort, originGroup } = req.body || {};
  config = loadConfigIfChanged(config);
  if (!config.vaultSalt || !config.vaultCheck || !vaultKeySession) {
    const masterSecret = crypto.randomBytes(24).toString('hex');
    const saltHex = crypto.randomBytes(16).toString('hex');
    const vKey = deriveKey(masterSecret, saltHex);
    const vCheck = encryptSecret('PARKSNM_OK', vKey);
    const machineKey = deriveKey(getMachineSecret(), saltHex);
    const autoWrap = encryptSecret(masterSecret, machineKey);
    vaultKeySession = vKey;
    config = {
      ...config,
      vaultSalt: saltHex,
      vaultCheck: vCheck,
      autoUnlockWrap: autoWrap
    };
  }
  if (oltId && oltHost) {
    const idx = (config.customOlts || []).findIndex((o) => o.id === oltId || o.name === oltName);
    const entry = {
      id: String(oltId).trim(),
      name: String(oltName || oltId).trim(),
      host: String(oltHost).trim(),
      port: parseInt(oltPort || '22', 10) || 22,
      originGroup: String(originGroup || config.cityName || 'Rede Unificada').trim(),
      username: username ? String(username).trim() : '',
      password: password ? encryptSecret(String(password), vaultKeySession) : '',
      notes: ''
    };
    const nextOlts = [...(config.customOlts || [])];
    if (idx >= 0) nextOlts[idx] = { ...nextOlts[idx], ...entry, password: entry.password || nextOlts[idx].password };
    else nextOlts.push(entry);
    config = { ...config, customOlts: nextOlts };
  } else {
    if (username !== undefined) config = { ...config, universalUsername: String(username).trim() };
    if (password) config = { ...config, universalPassword: encryptSecret(String(password), vaultKeySession) };
  }
  if (!config.initialized && (config.universalUsername || (config.customOlts || []).length > 0)) {
    config = { ...config, initialized: true };
  }
  saveConfig(config);
  refreshMirroredPassiveCreds();
  auditAction(req, {
    category: 'config_change',
    action: 'CTL_VAULT_CONFIGURE',
    status: 'ok',
    summary: oltId ? `Cofre SSH atualizado para OLT ${oltName || oltId}` : `Conta SSH de coleta configurada (${config.universalUsername || '-'})`
  });
  poller.start();
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'ssh-cli' });
  res.json({ ok: true, vaultUnlocked: isVaultUnlocked(), serverAccountConfigured: Boolean(config.universalUsername && config.universalPassword) });
});

app.post(['/api/admin/test-olt-ssh', '/api/ctl/test-olt-ssh'], requireAdminOrCtl, async (req, res) => {
  const { oltId, collectSummary = false } = req.body || {};
  const all = getCombinedOlts().filter((o) => !oltId || o.id === oltId || String(o.name).toLowerCase() === String(oltId).toLowerCase());
  if (all.length === 0) return res.status(404).json({ ok: false, message: 'Nenhuma OLT encontrada para testar.' });
  const results = [];
  for (const olt of all) {
    const creds = resolveCreds(olt);
    if (!creds?.username || !creds?.password) {
      results.push({ oltId: olt.id, oltName: olt.name, host: olt.host, ok: false, reason: 'Credenciais ausentes no cofre.' });
      continue;
    }
    const t0 = Date.now();
    const loginRes = await operatorAuth.verifySshLoginOnOlt(olt, creds.username, creds.password, 8000);
    const item = {
      oltId: olt.id,
      oltName: olt.name,
      host: olt.host,
      port: olt.port,
      sshUser: creds.username,
      ok: Boolean(loginRes.ok),
      latencyMs: Date.now() - t0,
      kind: loginRes.kind || null,
      reason: loginRes.ok ? 'SSH conectado (somente leitura)' : loginRes.message || 'Falha SSH'
    };
    if (loginRes.ok && collectSummary) {
      const sumRes = await poller.collectOltSummary(olt, { subtle: true, light: true });
      item.summaryOk = Boolean(sumRes?.ok);
      item.ponCount = sumRes?.summary?.ponSummary?.length || 0;
      item.indexedOnus = sumRes?.summary?.onuIndex?.length || 0;
    }
    results.push(item);
  }
  auditAction(req, {
    category: 'ssh_diagnostic',
    action: 'ADMIN_TEST_OLT_SSH',
    status: results.every((r) => r.ok) ? 'ok' : 'warn',
    summary: `Diagnóstico SSH somente leitura em ${results.length} OLT(s): ${results.filter((r) => r.ok).length} OK`
  });
  res.json({ ok: results.some((r) => r.ok), testedAt: new Date().toISOString(), results });
});

app.get('/api/ctl/olt/:id/backups', requireAdminOrCtl, (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id || String(o.name).toLowerCase() === String(req.params.id).toLowerCase());
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  res.json({ ok: true, oltId: olt.id, oltName: olt.name, backups: listBackupFiles(olt.name) });
});

app.post('/api/ctl/olt/:id/backup', requireAdminOrCtl, async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.id || String(o.name).toLowerCase() === String(req.params.id).toLowerCase());
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const creds = resolveCreds(olt);
  if (!creds?.username || !creds?.password) {
    return res.status(400).json({ ok: false, message: 'Credenciais SSH ausentes no cofre para backup via CLI.' });
  }
  try {
    const result = await poller.backupRunningConfig(olt, { actorCreds: creds });
    auditAction(req, {
      category: 'olt_write',
      action: 'CTL_OLT_BACKUP',
      status: result?.ok ? 'ok' : 'error',
      riskLevel: 'safe',
      sshAccountUsed: creds.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      summary: `Backup running-config via CLI de ${olt.name}: ${result?.filename || ''}`
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/ctl/reload', requireAdminOrCtl, (req, res) => {
  config = loadConfig();
  tryAutoUnlock();
  refreshMirroredPassiveCreds();
  auditAction(req, { category: 'config_change', action: 'CTL_RELOAD', status: 'ok', summary: 'Configuração recarregada via parksnm-ctl/SIGHUP' });
  poller.start();
  broadcastInventory();
  broadcastEvent({ type: 'config-reloaded', ts: new Date().toISOString(), actor: req.operator?.username || 'ssh-cli' });
  res.json({ ok: true, reloadedAt: new Date().toISOString(), serverInfo: getServerInfo() });
});

app.get('/api/presets', requireOp, (_req, res) => {
  const list = Array.isArray(config.presets) ? config.presets : structuredClone(DEFAULT_PRESETS);
  res.json({
    ok: true,
    presets: list,
    presetsCustomized: Boolean(config.presetsCustomized),
    defaultsCount: DEFAULT_PRESETS.length
  });
});

app.post('/api/presets/bulk', requireNocOrAdmin, (req, res) => {
  if (!hasNocPrivilege(req.operator)) {
    return res.status(403).json({
      ok: false,
      message: 'Permissão negada: apenas NOC, Admin ou Servidor podem fazer manutenção em massa de padrões.'
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const action = String(body.action || '').trim().toLowerCase();
  const current = Array.isArray(config.presets)
    ? config.presets.map((p, idx) => normalizePreset(p, idx)).filter(Boolean)
    : structuredClone(DEFAULT_PRESETS);
  const targetIds = new Set(
    (Array.isArray(body.ids) ? body.ids : []).map((v) => String(v || '').trim()).filter(Boolean)
  );
  let next = [...current];
  let customized = Boolean(config.presetsCustomized);
  let affectedCount = 0;

  if (action === 'patch') {
    if (targetIds.size === 0) {
      return res.status(400).json({ ok: false, message: 'Selecione ao menos um padrão para editar em massa.' });
    }
    const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
    const addModels = Array.isArray(patch.addCompatibleModels)
      ? patch.addCompatibleModels.map((m) => String(m || '').trim()).filter(Boolean)
      : [];
    const removeModels = new Set(
      Array.isArray(patch.removeCompatibleModels)
        ? patch.removeCompatibleModels.map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)
        : []
    );
    next = current.map((preset, idx) => {
      if (!targetIds.has(preset.id)) return preset;
      affectedCount += 1;
      const updated = { ...preset };
      for (const field of ['flowProfile', 'vlanProfile', 'uniPort', 'ethernetProfile', 'modeTag', 'defaultMask', 'defaultGw', 'summaryHint']) {
        if (patch[field] !== undefined) {
          updated[field] = String(patch[field] ?? '').trim();
        }
      }
      if (patch.requiresMgmtIp !== undefined) {
        if (patch.requiresMgmtIp) updated.requiresMgmtIp = true;
        else delete updated.requiresMgmtIp;
      }
      if (Array.isArray(patch.compatibleModels)) {
        updated.compatibleModels = patch.compatibleModels.map((m) => String(m || '').trim()).filter(Boolean);
      } else if (addModels.length > 0 || removeModels.size > 0) {
        const filtered = (updated.compatibleModels || []).filter((m) => !removeModels.has(String(m).toLowerCase()));
        for (const m of addModels) {
          if (!filtered.some((x) => x.toLowerCase() === m.toLowerCase())) filtered.push(m);
        }
        updated.compatibleModels = filtered;
      }
      return normalizePreset(updated, idx) || updated;
    });
    customized = true;
  } else if (action === 'upsert') {
    const items = Array.isArray(body.items) ? body.items : body.preset ? [body.preset] : [];
    if (items.length === 0) {
      return res.status(400).json({ ok: false, message: 'Nenhum padrão informado para salvar.' });
    }
    const mapById = new Map(current.map((p) => [p.id, p]));
    items.forEach((rawItem, idx) => {
      const norm = normalizePreset(rawItem, current.length + idx);
      if (!norm) return;
      mapById.set(norm.id, norm);
      affectedCount += 1;
    });
    next = Array.from(mapById.values());
    customized = true;
  } else if (action === 'duplicate') {
    if (targetIds.size === 0) {
      return res.status(400).json({ ok: false, message: 'Selecione ao menos um padrão para duplicar.' });
    }
    const usedIds = new Set(current.map((p) => p.id));
    next = [];
    for (const preset of current) {
      next.push(preset);
      if (targetIds.has(preset.id)) {
        let suffix = 2;
        let candId = `${preset.id}_copia`;
        while (usedIds.has(candId)) {
          candId = `${preset.id}_copia_${suffix}`;
          suffix += 1;
        }
        usedIds.add(candId);
        const dup = normalizePreset(
          {
            ...preset,
            id: candId,
            voalleId: undefined,
            label: `${preset.label} (Cópia)`
          },
          next.length
        );
        if (dup) {
          next.push(dup);
          affectedCount += 1;
        }
      }
    }
    customized = true;
  } else if (action === 'delete') {
    if (targetIds.size === 0) {
      return res.status(400).json({ ok: false, message: 'Selecione ao menos um padrão para excluir.' });
    }
    next = current.filter((p) => {
      if (targetIds.has(p.id)) {
        affectedCount += 1;
        return false;
      }
      return true;
    });
    customized = true;
  } else if (action === 'replace') {
    if (!Array.isArray(body.presets)) {
      return res.status(400).json({ ok: false, message: 'Lista de padrões inválida.' });
    }
    next = body.presets.map((p, idx) => normalizePreset(p, idx)).filter(Boolean);
    affectedCount = next.length;
    customized = true;
  } else if (action === 'reset_defaults') {
    next = structuredClone(DEFAULT_PRESETS);
    affectedCount = next.length;
    customized = false;
  } else {
    return res.status(400).json({
      ok: false,
      message: `Ação em massa desconhecida: ${action || '(vazia)'}.`
    });
  }

  config = {
    ...config,
    presetsCustomized: customized,
    presets: next
  };
  saveConfig(config);
  auditAction(req, {
    category: 'config_change',
    action: 'PRESETS_BULK_UPDATE',
    status: 'ok',
    summary: `Manutenção em massa de padrões (${action}): ${affectedCount} item(ns) afetado(s)`,
    detail: targetIds.size > 0 ? `IDs: ${Array.from(targetIds).join(', ')}` : `Total atual: ${next.length}`
  });
  broadcastInventory();
  res.json({
    ok: true,
    action,
    affectedCount,
    presetsCustomized: customized,
    presets: next,
    config: sanitizeConfigForClient(config, isVaultUnlocked())
  });
});

app.get('/api/layout', requireOp, (_req, res) => {
  res.json({ ok: true, layout: loadLayout() });
});

app.put('/api/layout', requireOp, (req, res) => {
  const body = req.body || {};
  const current = loadLayout();
  const next = {
    topologyPositions:
      body.topologyPositions && typeof body.topologyPositions === 'object'
        ? body.topologyPositions
        : current.topologyPositions || {}
  };
  saveLayout(next);
  res.json({ ok: true, layout: next });
});

// Release Repository & Web Portal (/downloads, /api/releases/*)
registerReleaseRoutes(app, {
  dataDir: DATA_DIR,
  appVersion: APP_VERSION,
  getConfig: () => config,
  verifyPortalPassword,
  broadcastEvent,
  getRepoDisabledInfo: () =>
    ROLE === 'admin' && detectedPrimaryServerUrl
      ? { disabled: true, primaryServerUrl: detectedPrimaryServerUrl, role: ROLE }
      : { disabled: false, role: ROLE },
  isOperatorPrivileged: (req) => {
    const s = operatorAuth.getSessionFromRequest(req);
    return Boolean(s && hasServerAdminPrivilege(s));
  },
  addTaskLog: (status, target, host, message) => poller.addTaskLog(status, target, host, message),
  onPublished: (req, published) => {
    const sess = operatorAuth.getSessionFromRequest(req);
    auditLogger.record({
      category: 'release',
      action: 'RELEASE_PUBLISH',
      status: 'ok',
      actorUser: sess?.username || 'portal-tecnico',
      sshAccountUsed: sess?.username || '',
      clientIp: extractClientIp(req),
      workstationHost: sess?.workstationHost || '',
      workstationUser: sess?.workstationUser || '',
      originRole: sess?.originRole || 'web-portal',
      summary: `Versão ${published.version} publicada no repositório (${published.mandatory ? 'obrigatória' : 'opcional'})`,
      detail: published.changelog || ''
    });
    telemetryCollector.emitBackend(
      'update',
      'RELEASE_PUBLISH',
      'info',
      `Versão ${published.version} publicada (mandatory=${Boolean(published.mandatory)}, rollout=${published.rolloutPercent}%)`,
      {
        version: published.version,
        buildId: published.buildId || '',
        rolloutPercent: published.rolloutPercent
      }
    );
  }
});

// Cluster Synchronization & Admin Mirror Routes (/api/cluster/*)
clusterSync.registerClusterRoutes(app, { requireOp });

// Forensic Telemetry Routes (/api/telemetry/*)
app.post('/api/telemetry/ingest', (req, res) => {
  const ip = extractClientIp(req);
  const sess = operatorAuth.getSessionFromRequest(req);
  const clusterOk = clusterSync._hasValidClusterToken(req);
  const isAuthed = Boolean(sess || clusterOk);

  const rawBody = req.body || {};
  const eventsList = Array.isArray(rawBody.events)
    ? rawBody.events.slice(0, 50)
    : rawBody && typeof rawBody === 'object' && (rawBody.eventType || rawBody.message)
    ? [rawBody]
    : [];

  if (eventsList.length === 0) {
    return res.json({ ok: true, accepted: 0 });
  }
  if (!isAuthed) {
    const rawLen = JSON.stringify(eventsList).length;
    if (rawLen > 65536) {
      return res.status(413).json({ ok: false, error: 'Payload de telemetria excede limite pré-login.' });
    }
    if (!telemetryCollector.checkUnauthRateLimit(ip, eventsList.length)) {
      return res.status(429).json({ ok: false, error: 'Limite de eventos pré-login atingido.' });
    }
  }

  let accepted = 0;
  for (const item of eventsList) {
    const rec = telemetryCollector.recordEvent(item, {
      clientIp: ip,
      operatorUser: sess?.username || '',
      nodeId: sess?.nodeId || String(req.headers['x-parksnm-node-id'] || '').trim()
    });
    if (rec) accepted += 1;
  }
  res.json({ ok: true, accepted });
});

app.get('/api/telemetry/events', requireOp, (req, res) => {
  if (ROLE !== 'backup' && !hasServerAdminPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, error: 'Telemetria consolidada restrita ao Administrador e Servidor.' });
  }
  res.json(telemetryCollector.query(req.query || {}));
});

app.get('/api/telemetry/bundle.json', requireOp, (req, res) => {
  if (ROLE !== 'backup' && !hasServerAdminPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, error: 'Exportação forense restrita ao Administrador e Servidor.' });
  }
  const bundle = telemetryCollector.exportBundle({
    serverInfo: getServerInfo(),
    nodes: clusterSync.listNodes(),
    limit: Number(req.query?.limit) || 600
  });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="parksnm-diagnostico-${new Date().toISOString().slice(0, 10)}.json"`
  );
  res.send(JSON.stringify(bundle, null, 2));
});

app.get('/api/telemetry/export.csv', requireOp, (req, res) => {
  if (ROLE !== 'backup' && !hasServerAdminPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, error: 'Exportação de telemetria restrita ao Administrador e Servidor.' });
  }
  const q = req.query || {};
  const scope = String(q.scope || 'events').trim().toLowerCase();
  if (scope === 'groups') {
    const csv = telemetryCollector.exportGroupsCsv(q);
    const fn = makeExportFilename('ParksNM_Telemetria_Grupos', 'csv');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('X-Export-Filename', fn);
    res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
    return res.send(csv);
  }
  const csv = telemetryCollector.exportEventsCsv(q);
  const fn = makeExportFilename('ParksNM_Telemetria', 'csv');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(csv);
});

app.post('/api/telemetry/diagnostic-bundle', requireOp, (req, res) => {
  const isPriv = hasServerAdminPrivilege(req.operator) || ROLE === 'backup';
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nodeId = String(body.nodeId || req.operator?.nodeId || '').trim();
  const limit = Math.min(1000, Math.max(50, Number(body.limit) || 400));
  const queried = telemetryCollector.query({
    nodeId: !isPriv && nodeId ? nodeId : undefined,
    limit
  });
  const snap = poller.getSnapshot();
  const bundle = {
    generatedAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    buildId: APP_BUILD_ID,
    serverInfo: getServerInfo(),
    operator: sanitizeOperator(req.operator),
    nodes: isPriv ? clusterSync.listNodes() : clusterSync.listNodes().filter((n) => n.nodeId === nodeId),
    alarms: alarmManager.listAlarms({ limit: 100 }),
    maintenance: maintenanceScheduler.listJobs().slice(0, 50),
    pollerSummary: {
      oltsCount: Object.keys(snap?.states || {}).length,
      progressiveSync: snap?.progressiveSync || null
    },
    telemetry: queried
  };
  const fn = makeExportFilename('ParksNM_Diagnostico_Completo', 'json');
  telemetryCollector.emitBackend('telemetry', 'DIAGNOSTIC_BUNDLE_EXPORTED', 'info', `Pacote diagnóstico exportado por ${req.operator?.username || 'operador'}`, {
    operatorUser: req.operator?.username || '',
    nodeId,
    eventsIncluded: queried.events?.length || 0
  });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(JSON.stringify(bundle, null, 2));
});

function _mapDropItemToExportRow(it, oltHostMap) {
  const droppedAt = it.droppedAt || it.ts || '';
  const recoveredAt = it.recoveredAt || '';
  let dur = it.durationSec ?? '';
  if (dur === '' && droppedAt && recoveredAt) {
    const a = Date.parse(droppedAt);
    const b = Date.parse(recoveredAt);
    if (!Number.isNaN(a) && !Number.isNaN(b) && b >= a) dur = Math.max(1, Math.round((b - a) / 1000));
  }
  return {
    droppedAt,
    recoveredAt,
    oltName: it.oltName || '',
    oltHost: it.oltHost || oltHostMap.get(it.oltId) || '',
    iface: it.iface || '',
    onuId: it.onuId ?? it.port ?? '',
    serial: it.serial || '',
    alias: it.alias || '',
    reason: it.deactivationReason || it.rootCause || it.reason || 'Queda detectada',
    rootCause: it.rootCause || '',
    incidentId: it.incidentId || '',
    durationSec: dur,
    prevRxDbm: it.prevRxDbm ?? it.lastRxDbm ?? '',
    distanceKm: it.distanceKm ?? ''
  };
}

// Operational CSV & Print-ready HTML Reports (/api/onu-drops/export.csv, /api/reports/:kind.:ext)
app.get('/api/onu-drops/export.csv', requireOp, (req, res) => {
  const q = req.query || {};
  const raw = poller.onuTracker.getDropHistory({
    olts: getCombinedOlts(),
    serial: q.serial,
    oltId: q.oltId,
    cause: q.cause,
    from: q.from,
    to: q.to,
    limit: 50000
  });
  const items = Array.isArray(raw) ? raw : raw?.items || [];
  const oltHostMap = new Map(getCombinedOlts().map((o) => [o.id, o.host || '']));
  const rows = items.map((item) => {
    const r = _mapDropItemToExportRow(item, oltHostMap);
    return [
      r.droppedAt,
      r.recoveredAt,
      r.oltName,
      r.oltHost,
      r.iface,
      r.onuId,
      r.serial,
      r.alias,
      r.reason,
      r.rootCause,
      r.incidentId,
      r.durationSec,
      r.prevRxDbm,
      r.distanceKm
    ];
  });
  const fn = makeExportFilename('ParksNM_Quedas_ONU', 'csv');
  return writeCsvStream(
    res,
    fn,
    ['Timestamp', 'RecuperadoEm', 'OLT', 'Host', 'Interface', 'ONU_ID', 'Serial', 'Alias', 'Motivo', 'CausaRaiz', 'IncidenteID', 'DuracaoSec', 'UltimoRx_dBm', 'DistanciaKm'],
    rows
  );
});

app.get('/api/onu-drops/history', requireOp, (req, res) => {
  const q = req.query || {};
  const result = outageCorrelator.queryDropEvents({
    serial: q.serial,
    oltId: q.oltId,
    iface: q.iface,
    cause: q.cause,
    from: q.from,
    to: q.to,
    includeRecovered: q.includeRecovered !== 'false',
    limit: q.limit || 200,
    offset: q.offset || 0
  });
  const oltHostMap = new Map(getCombinedOlts().map((o) => [o.id, o.host || '']));
  const items = result.items.length > 0
    ? result.items.map((it) => ({ ...it, oltHost: it.oltHost || oltHostMap.get(it.oltId) || '' }))
    : poller.onuTracker.getDropHistory({
        olts: getCombinedOlts(),
        serial: q.serial,
        oltId: q.oltId,
        from: q.from,
        to: q.to,
        limit: Number(q.limit) || 200
      });
  res.json({ ok: true, items, total: result.total || items.length, updatedAt: new Date().toISOString() });
});

app.get('/api/outages/incidents', requireOp, (req, res) => {
  const q = req.query || {};
  const items = outageCorrelator.listIncidents({
    activeOnly: q.activeOnly,
    oltId: q.oltId,
    kind: q.kind,
    severity: q.severity,
    limit: q.limit || 200
  });
  res.json({ ok: true, items, updatedAt: new Date().toISOString() });
});

app.get('/api/anomalies/diagnostics', requireOp, (req, res) => {
  const q = req.query || {};
  const result = analyzeNetworkAnomalies({
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    outageCorrelator,
    onuTracker: poller.onuTracker,
    voalleCache,
    filters: {
      scope: q.scope || 'all',
      severity: q.severity || 'all',
      oltId: q.oltId || '',
      q: q.q || '',
      limit: q.limit || 400
    }
  });
  res.json({ ok: true, ...result });
});

app.get('/api/outages/radar', requireOp, (_req, res) => {
  const radar =
    typeof outageCorrelator.getRadar === 'function'
      ? outageCorrelator.getRadar({
          olts: getCombinedOlts(),
          maintenanceScheduler
        })
      : { incidents: [], confirmedCount: 0, possibleCount: 0, verifyingCount: 0, verifying: [] };
  res.json({
    ok: true,
    ...radar,
    mutedScopes: maintenanceScheduler.listActiveMutedScopes(),
    updatedAt: new Date().toISOString()
  });
});

app.post('/api/outages/:id/confirm', requireNocOrAdmin, (req, res) => {
  const actorUser = req.operator?.username || 'noc';
  const note = String(req.body?.note || '').trim();
  const inc = outageCorrelator.confirmIncident(req.params.id, { actorUser, note });
  if (!inc) {
    return res.status(404).json({ ok: false, message: 'Incidente não encontrado.' });
  }
  auditAction(req, {
    category: 'alarm',
    action: 'OUTAGE_CONFIRM',
    oltId: inc.oltId || '',
    oltName: inc.oltName || '',
    iface: inc.iface || '',
    status: 'ok',
    summary: `Massiva confirmada manualmente (${inc.oltName || inc.oltId}${inc.iface ? ` / ${inc.iface}` : ''}) por ${actorUser}`
  });
  return res.json({
    ok: true,
    incident: inc,
    outageRadar: outageCorrelator.getRadar({ olts: getCombinedOlts(), maintenanceScheduler })
  });
});

app.post('/api/outages/:id/dismiss', requireNocOrAdmin, (req, res) => {
  const actorUser = req.operator?.username || 'noc';
  const reason = String(req.body?.reason || '').trim();
  const inc = outageCorrelator.dismissIncident(req.params.id, { actorUser, reason });
  if (!inc) {
    return res.status(404).json({ ok: false, message: 'Incidente não encontrado.' });
  }
  auditAction(req, {
    category: 'alarm',
    action: 'OUTAGE_DISMISS',
    oltId: inc.oltId || '',
    oltName: inc.oltName || '',
    iface: inc.iface || '',
    status: 'ok',
    summary: `Possível massiva descartada manualmente (${inc.oltName || inc.oltId}${inc.iface ? ` / ${inc.iface}` : ''}) por ${actorUser}${reason ? `: ${reason}` : ''}`
  });
  return res.json({
    ok: true,
    incident: inc,
    outageRadar: outageCorrelator.getRadar({ olts: getCombinedOlts(), maintenanceScheduler })
  });
});

// Saúde Interna do Servidor & Análise Autônoma SQLite
app.get(['/api/server/internal-health', '/api/ctl/internal-health'], (req, res, next) => {
  if (_isCtlRequestAuthorized(req)) return res.json(getInternalServerHealth());
  return requireOp(req, res, next);
}, (_req, res) => {
  return res.json(getInternalServerHealth());
});

app.get('/api/analytics/autonomous', requireOp, (req, res) => {
  return res.json(
    networkAnalyzer.getFullReport({
      oltId: String(req.query?.oltId || '').trim(),
      limit: Number(req.query?.limit) || 100
    })
  );
});

app.get('/api/onu/:serial/signal-history', requireOp, (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const limit = Number(req.query?.limit) || 120;
  const sql = getSqliteStore(DATA_DIR);
  const history = sql?.getOnuSignalHistory ? sql.getOnuSignalHistory(serial, limit) : [];
  return res.json({ ok: true, serial, history });
});

app.get('/api/onu/:serial/history', requireOp, (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 30));
  const maxPoints = Math.max(20, Math.min(480, Number(req.query?.maxPoints) || 240));
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getOnuFullHistory) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  const hist = sql.getOnuFullHistory(serial, { days, maxPoints });
  return res.json(hist);
});

app.get('/api/olts/:oltId/history', requireOp, (req, res) => {
  const oltId = String(req.params.oltId || '').trim();
  const olt = getCombinedOlts().find((o) => o.id === oltId);
  if (!olt) return res.status(404).json({ ok: false, message: 'OLT não encontrada.' });
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getOltFullHistory) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 7));
  const maxPoints = Math.max(20, Math.min(480, Number(req.query?.maxPoints) || 240));
  const hist = sql.getOltFullHistory(oltId, { days, maxPoints });
  const st = poller.stateByOlt?.get(oltId) || null;
  return res.json({
    ...hist,
    olt: {
      id: olt.id,
      name: olt.name,
      alias: olt.alias || olt.displayName || olt.name,
      host: olt.host,
      originGroup: olt.originGroup || '',
      status: st?.status || 'unknown',
      latencyMs: st?.latencyMs ?? null,
      availabilityPct: st?.availabilityPct ?? null
    }
  });
});

app.get('/api/olts/:oltId/pons/:iface/xray', requireOp, (req, res) => {
  const oltId = String(req.params.oltId || '').trim();
  const iface = decodeURIComponent(String(req.params.iface || '').trim());
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 7));
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getPonXray) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  return res.json(sql.getPonXray(oltId, iface, { days }));
});

app.post('/api/onus/stability-badges', requireOp, (req, res) => {
  const serials = Array.isArray(req.body?.serials) ? req.body.serials : [];
  const sql = getSqliteStore(DATA_DIR);
  const badges = sql?.available && sql.getOnusStabilityBadges ? sql.getOnusStabilityBadges(serials) : {};
  return res.json({ ok: true, badges });
});

app.post('/api/admin/drops/purge-noise', requireAdminOrCtl, (_req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.purgeDuplicatePingPongDrops) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  const out = sql.purgeDuplicatePingPongDrops();
  return res.json(out);
});

// Anotações e Dados Manuais Universais (OLT / PON / ONU / CTO / VIP / Exceção de Massiva)
app.get('/api/manual-notes', requireOp, (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const notes = sql?.listManualNotes
    ? sql.listManualNotes({
        scopeType: String(req.query?.scopeType || '').trim(),
        scopeKey: String(req.query?.scopeKey || '').trim(),
        noteType: String(req.query?.noteType || '').trim(),
        limit: Number(req.query?.limit) || 300
      })
    : [];
  return res.json({ ok: true, notes });
});

app.post('/api/manual-notes', requireOp, (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const noteType = String(b.noteType || 'info').trim().toLowerCase();
  if (noteType === 'outage_exception' && !hasNocPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Apenas NOC ou Admin pode criar/editar exceções de massiva.' });
  }
  const scopeType = String(b.scopeType || '').trim().toLowerCase();
  const scopeKey = String(b.scopeKey || (scopeType === 'global' ? 'global' : '')).trim();
  const title = String(b.title || '').trim();
  if (!scopeType || !scopeKey) {
    return res.status(400).json({ ok: false, message: 'Informe scopeType e scopeKey.' });
  }
  const sql = getSqliteStore(DATA_DIR);
  const actor = req.operator?.username || 'operador';
  const note = sql?.upsertManualAnnotation
    ? sql.upsertManualAnnotation({
        id: b.id,
        scopeType,
        scopeKey,
        oltId: b.oltId || '',
        gponIface: b.gponIface || b.iface || '',
        ctoCaixa: b.ctoCaixa || b.cto_caixa || '',
        noteType,
        title,
        content: String(b.content !== undefined ? b.content : b.body || b.observacoes || ''),
        tags: b.tags || [],
        vip: Boolean(b.vip ?? b.isVip ?? noteType === 'vip'),
        ignoreInMassiva: Boolean(b.ignoreInMassiva ?? b.ignore_in_massiva ?? b.suppressMassiva ?? noteType === 'outage_exception'),
        expiresAt: b.expiresAt || null,
        updatedBy: actor
      }, actor)
    : null;
  if (!note) {
    return res.status(500).json({ ok: false, message: 'Falha ao salvar anotação no SQLite.' });
  }
  auditAction(req, {
    category: 'config_change',
    action: 'MANUAL_NOTE_UPSERT',
    status: 'ok',
    summary: `Nota manual [${note.noteType}] em ${note.scopeType}:${note.scopeKey} salva por ${actor}`
  });
  broadcastEvent({ type: 'manual-notes-updated', action: 'upsert', note });
  broadcastEvent({ type: 'annotations-delta', action: 'upsert', annotation: note });
  return res.json({ ok: true, note });
});

app.delete('/api/manual-notes/:id', requireOp, (req, res) => {
  const noteId = String(req.params.id || '').trim();
  const sql = getSqliteStore(DATA_DIR);
  const all = sql?.listManualNotes ? sql.listManualNotes({ limit: 2000 }) : [];
  const existing = all.find((n) => n && n.id === noteId);
  if (!existing) {
    return res.status(404).json({ ok: false, message: 'Nota manual não encontrada.' });
  }
  if ((existing.noteType === 'outage_exception' || existing.ignoreInMassiva) && !hasNocPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Apenas NOC ou Admin pode remover exceções de massiva.' });
  }
  sql?.deleteManualNote?.(noteId);
  const actor = req.operator?.username || 'operador';
  auditAction(req, {
    category: 'config_change',
    action: 'MANUAL_NOTE_DELETE',
    status: 'ok',
    summary: `Nota manual ${noteId} (${existing.scopeType}:${existing.scopeKey}) removida por ${actor}`
  });
  broadcastEvent({ type: 'manual-notes-updated', action: 'delete', deletedId: noteId });
  broadcastEvent({ type: 'annotations-delta', action: 'delete', deletedId: noteId });
  return res.json({ ok: true, deletedId: noteId });
});

// Relatório comparativo de degradação óptica e MTTR
app.get('/api/reports/optical-delta', requireOp, (req, res) => {
  const days = Math.max(1, Math.min(60, Number(req.query?.days) || 7));
  const oltId = String(req.query?.oltId || '').trim();
  const minDeltaDb = Number(req.query?.minDeltaDb) || 1.5;
  const limit = Number(req.query?.limit) || 200;
  const sql = getSqliteStore(DATA_DIR);
  const report = sql?.getOpticalComparativeReport
    ? sql.getOpticalComparativeReport({ days, oltId, minDeltaDb, limit })
    : { days, degradedOnus: [], ponSummary: [] };
  const allInc = outageCorrelator.listIncidents({ activeOnly: false, limit: 300 });
  const mttrSamples = allInc
    .filter((i) => i.resolvedAt && i.startedAt)
    .map((i) => {
      const startMs = Date.parse(i.startedAt) || 0;
      const confMs = i.confirmedAt ? Date.parse(i.confirmedAt) || 0 : 0;
      const resMs = Date.parse(i.resolvedAt) || 0;
      return {
        detectToConfirmSec: confMs > startMs ? Math.round((confMs - startMs) / 1000) : null,
        confirmToResolveSec: confMs > 0 && resMs > confMs ? Math.round((resMs - confMs) / 1000) : null,
        totalResolveSec: resMs > startMs ? Math.round((resMs - startMs) / 1000) : 0
      };
    });
  const avg = (vals) => (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0);
  return res.json({
    ok: true,
    ...report,
    mttrSummary: {
      resolvedCount: mttrSamples.length,
      avgDetectToConfirmSec: avg(mttrSamples.map((x) => x.detectToConfirmSec).filter((v) => v !== null)),
      avgConfirmToResolveSec: avg(mttrSamples.map((x) => x.confirmToResolveSec).filter((v) => v !== null)),
      avgTotalResolveSec: avg(mttrSamples.map((x) => x.totalResolveSec))
    }
  });
});

// Integração Voalle ERP (Módulo Corporativo Opcional)
const voalleNotEnabledRes = () => ({
  ok: false,
  disabled: true,
  session: { authenticated: false },
  worker: { status: 'disabled', enabled: false, configured: false },
  cache: { totalEntries: 0 }
});

app.get(['/api/voalle/worker-status', '/api/ctl/voalle/status'], (req, res, next) => {
  if (_isCtlRequestAuthorized(req)) {
    if (!voalleSyncWorker || !voalleCache) return res.json(voalleNotEnabledRes());
    return res.json({ ok: true, worker: voalleSyncWorker.getStatus(), cache: voalleCache.getStats() });
  }
  return requireOp(req, res, next);
}, (_req, res) => {
  if (!voalleSyncWorker || !voalleCache) return res.json(voalleNotEnabledRes());
  return res.json({ ok: true, worker: voalleSyncWorker.getStatus(), cache: voalleCache.getStats() });
});

app.post('/api/voalle/worker/account', requireNocOrAdmin, (req, res) => {
  if (!voalleSyncWorker) return res.status(501).json(voalleNotEnabledRes());
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const st = voalleSyncWorker.configureAccount({
      username: b.username,
      password: b.password,
      totpSecret: b.totpSecret || '',
      baseUrl: b.baseUrl || '',
      intervalMin: b.intervalMin || 12,
      fullSyncHour: b.fullSyncHour ?? 3,
      enabled: b.enabled !== false
    });
    auditAction(req, {
      category: 'config_change',
      action: 'VOALLE_WORKER_CONFIG',
      status: 'ok',
      summary: `Conta Voalle Worker atualizada (${st.maskedUsername || 'serviço'})`
    });
    return res.json({ ok: true, worker: st });
  } catch (err) {
    return res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/voalle/worker/account', requireNocOrAdmin, (req, res) => {
  if (!voalleSyncWorker) return res.status(501).json(voalleNotEnabledRes());
  const st = voalleSyncWorker.disable();
  auditAction(req, { category: 'config_change', action: 'VOALLE_WORKER_DISABLE', status: 'ok', summary: 'Voalle Worker desativado' });
  return res.json({ ok: true, worker: st });
});

app.post('/api/voalle/worker/sync-now', requireNocOrAdmin, async (req, res) => {
  if (!voalleSyncWorker) return res.status(501).json(voalleNotEnabledRes());
  const mode = req.body?.mode === 'full' ? 'full' : 'incremental';
  const result = await voalleSyncWorker.syncNow({ mode });
  auditAction(req, {
    category: 'config_change',
    action: 'VOALLE_WORKER_SYNC',
    status: result?.ok ? 'ok' : 'error',
    summary: result?.ok
      ? `Sync Voalle (${mode}) concluída (+${result.upserted || 0})`
      : `Sync Voalle (${mode}) falhou: ${result?.error || 'erro'}`
  });
  return res.status(result?.ok ? 200 : 400).json(result);
});

app.post('/api/ctl/voalle/sync-now', requireAdminOrCtl, async (req, res) => {
  if (!voalleSyncWorker) return res.status(501).json(voalleNotEnabledRes());
  const mode = req.body?.mode === 'full' ? 'full' : 'incremental';
  const result = await voalleSyncWorker.syncNow({ mode });
  auditAction(req, {
    category: 'config_change',
    action: 'VOALLE_WORKER_SYNC',
    status: result?.ok ? 'ok' : 'error',
    summary: result?.ok
      ? `Sync Voalle CTL (${mode}) concluída (+${result.upserted || 0})`
      : `Sync Voalle CTL (${mode}) falhou: ${result?.error || 'erro'}`
  });
  return res.status(result?.ok ? 200 : 400).json(result);
});

app.post('/api/ctl/voalle/configure', requireAdminOrCtl, (req, res) => {
  if (!voalleSyncWorker) return res.status(501).json(voalleNotEnabledRes());
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    if (b.disable === true) {
      const st = voalleSyncWorker.disable();
      return res.json({ ok: true, worker: st });
    }
    const st = voalleSyncWorker.configureAccount({
      username: b.username,
      password: b.password,
      totpSecret: b.totpSecret || '',
      baseUrl: b.baseUrl || '',
      intervalMin: b.intervalMin || 12,
      fullSyncHour: b.fullSyncHour ?? 3,
      enabled: b.enabled !== false
    });
    return res.json({ ok: true, worker: st });
  } catch (err) {
    return res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/voalle/status', requireOp, (req, res) => {
  if (!voalleBridge || !voalleSyncWorker || !voalleCache) return res.json(voalleNotEnabledRes());
  const opUser = req.operator?.username || 'operador';
  res.json({
    ok: true,
    session: voalleBridge.getStatus(opUser),
    worker: voalleSyncWorker.getStatus(),
    cache: voalleCache.getStats()
  });
});

app.get('/api/voalle/cache/lookup', requireOp, (req, res) => {
  if (!voalleCache) return res.json({ ok: true, hit: null });
  const serial = String(req.query?.serial || '').trim();
  const alias = String(req.query?.alias || '').trim();
  const hit = voalleCache.lookupForOnu ? voalleCache.lookupForOnu(serial, alias) : voalleCache.lookupBySerialOrAlias(serial, alias);
  res.json({ ok: true, hit: hit || null });
});

app.post('/api/voalle/cache/batch', requireOp, (req, res) => {
  if (!voalleCache) return res.json({ ok: true, results: {} });
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const results = typeof voalleCache.lookupBatchBySerials === 'function' ? voalleCache.lookupBatchBySerials(items) : {};
  res.json({ ok: true, results });
});

app.post('/api/voalle/cache/ingest', requireOp, (req, res) => {
  if (!voalleCache) return res.status(501).json(voalleNotEnabledRes());
  const records = Array.isArray(req.body?.records) ? req.body.records : [];
  const out = voalleCache.ingestBatch(records, req.operator?.username || 'operador');
  auditAction(req, {
    category: 'config_change',
    action: 'VOALLE_CACHE_INGEST',
    status: 'ok',
    summary: `Cache Voalle atualizado (${out.upserted || 0} registro(s), total ${out.total || 0})`
  });
  res.json({ ok: true, ...out, stats: voalleCache.getStats() });
});

app.post('/api/voalle/correlate', requireOp, async (req, res) => {
  if (!correlateVoalleWithParks || !voalleCache) {
    return res.json({ ok: true, correlatedAt: new Date().toISOString(), matches: [] });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const opUser = req.operator?.username || 'operador';
  let candidates = Array.isArray(body.candidates) ? [...body.candidates] : [];
  const query = String(body.query || body.serial || '').trim();
  if (candidates.length === 0 && query && voalleBridge?.getStatus(opUser)?.authenticated) {
    try {
      const live = await voalleBridge.search(opUser, { query, searchType: body.searchType || 'auto' });
      const liveItems = Array.isArray(live?.items)
        ? live.items
        : Array.isArray(live?.candidates)
        ? live.candidates
        : [];
      if (live?.ok && liveItems.length > 0) {
        candidates = liveItems;
      }
    } catch {}
  }
  const result = correlateVoalleWithParks({
    candidates,
    query,
    onuTracker: poller.onuTracker,
    outageCorrelator,
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    voalleCache,
    actorUser: opUser
  });
  res.json(result);
});

app.post('/api/voalle/session/connect', requireOp, async (req, res) => {
  if (!voalleBridge || !voalleCache) return res.status(501).json(voalleNotEnabledRes());
  const opUser = req.operator?.username || 'operador';
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const out = await voalleBridge.login(opUser, {
      login: String(b.login || '').trim(),
      password: String(b.password || ''),
      mfaCode: String(b.mfaCode || '').trim(),
      otpSecret: String(b.otpSecret || '').trim(),
      remember: b.remember !== false
    });
    if (out?.authenticated && voalleSyncWorker) {
      setImmediate(() => {
        voalleSyncWorker.syncNow({ mode: 'incremental' }).catch(() => {});
      });
    }
    res.json({
      ...out,
      session: voalleBridge.getStatus(opUser),
      worker: voalleSyncWorker?.getStatus?.(),
      cache: voalleCache.getStats()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/voalle/session/verify-2fa', requireOp, async (req, res) => {
  if (!voalleBridge || !voalleCache) return res.status(501).json(voalleNotEnabledRes());
  const opUser = req.operator?.username || 'operador';
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const out = await voalleBridge.submitMfa(opUser, {
      code: String(b.code || '').trim(),
      useBackupCode: Boolean(b.useBackupCode)
    });
    if (out?.authenticated && voalleSyncWorker) {
      setImmediate(() => {
        voalleSyncWorker.syncNow({ mode: 'incremental' }).catch(() => {});
      });
    }
    res.json({
      ...out,
      session: voalleBridge.getStatus(opUser),
      worker: voalleSyncWorker?.getStatus?.(),
      cache: voalleCache.getStats()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/voalle/session/sync', requireOp, async (req, res) => {
  if (!voalleBridge || !voalleCache) return res.status(501).json(voalleNotEnabledRes());
  const opUser = req.operator?.username || 'operador';
  const limit = Math.max(10, Math.min(400, Number(req.body?.limit) || 80));
  try {
    const out = await voalleBridge.syncRecentBatch(opUser, { limit });
    const rows = Array.isArray(out?.items) ? out.items : Array.isArray(out?.records) ? out.records : [];
    let ingestRes = { upserted: 0, totalEntries: voalleCache.getStats().totalEntries };
    if (out?.ok && rows.length > 0) {
      ingestRes = voalleCache.ingestBatch(rows, opUser, 'operator_sync');
    }
    res.json({
      ...out,
      syncedCount: Number(ingestRes.upserted || rows.length || 0),
      upserted: Number(ingestRes.upserted || 0),
      totalEntries: Number(ingestRes.totalEntries || 0),
      session: voalleBridge.getStatus(opUser),
      cache: voalleCache.getStats()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/voalle/session/disconnect', requireOp, (req, res) => {
  if (!voalleBridge) return res.status(501).json(voalleNotEnabledRes());
  const opUser = req.operator?.username || 'operador';
  const out = voalleBridge.logout(opUser, { forgetCredentials: Boolean(req.body?.forgetCredentials) });
  res.json({ ok: true, ...out, session: voalleBridge.getStatus(opUser) });
});

// Conector Operacional Hub (Módulo Corporativo Opcional)
app.get(['/api/hub/status', '/api/ctl/hub/status'], (req, res, next) => {
  if (_isCtlRequestAuthorized(req)) {
    return res.json({
      ok: true,
      hub: hubSyncWorker ? hubSyncWorker.getStatus() : { status: 'disabled', enabled: false, configured: false }
    });
  }
  return requireOp(req, res, next);
}, (_req, res) => {
  return res.json({
    ok: true,
    hub: hubSyncWorker ? hubSyncWorker.getStatus() : { status: 'disabled', enabled: false, configured: false }
  });
});

app.post(['/api/hub/account', '/api/ctl/hub/configure'], (req, res, next) => {
  if (_isCtlRequestAuthorized(req)) return next();
  return requireNocOrAdmin(req, res, next);
}, (req, res) => {
  if (!hubSyncWorker) return res.status(501).json({ ok: false, message: 'Conector Hub indisponível nesta edição.' });
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    if (b.disable === true) {
      return res.json({ ok: true, hub: hubSyncWorker.disable() });
    }
    const st = hubSyncWorker.configureAccount({
      baseUrl: b.baseUrl,
      username: b.username,
      password: b.password,
      intervalSec: b.intervalSec || 120,
      enabled: b.enabled !== false
    });
    auditAction(req, {
      category: 'config_change',
      action: 'HUB_WORKER_CONFIG',
      status: 'ok',
      summary: `Conector Hub configurado (${st.maskedUsername || 'serviço'})`
    });
    return res.json({ ok: true, hub: st });
  } catch (err) {
    return res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/hub/account', requireAdminOrCtl, (req, res) => {
  if (!hubSyncWorker) return res.status(501).json({ ok: false, message: 'Conector Hub indisponível.' });
  const st = hubSyncWorker.disable();
  auditAction(req, { category: 'config_change', action: 'HUB_WORKER_DISABLE', status: 'ok', summary: 'Conector Hub desativado' });
  return res.json({ ok: true, hub: st });
});

app.post(['/api/hub/sync-now', '/api/ctl/hub/sync-now'], (req, res, next) => {
  if (_isCtlRequestAuthorized(req)) return next();
  return requireNocOrAdmin(req, res, next);
}, async (req, res) => {
  if (!hubSyncWorker) return res.status(501).json({ ok: false, error: 'Conector Hub indisponível.' });
  const result = await hubSyncWorker.syncNow();
  return res.status(result?.ok ? 200 : 400).json(result);
});

// Scoped API Keys Management & OpenAPI Pull Alert API (/api/v1/*)
app.get('/api/ctl/api-keys', requireAdminOrCtl, (_req, res) => {
  return res.json({ ok: true, items: apiKeyManager.listKeys() });
});

app.post('/api/ctl/api-keys', requireAdminOrCtl, (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const out = apiKeyManager.createKey({
      name: b.name,
      scopes: b.scopes,
      rateLimitRpm: b.rateLimitRpm,
      createdBy: req.operator?.username || 'ctl-admin',
      expiresAt: b.expiresAt || null
    });
    auditAction(req, {
      category: 'config_change',
      action: 'API_KEY_CREATE',
      status: 'ok',
      summary: `API key ${out.item.keyPrefix}... (${out.item.name}) criada com escopos ${out.item.scopes.join(',')}`
    });
    return res.json({ ok: true, ...out });
  } catch (err) {
    return res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/ctl/api-keys/:id', requireAdminOrCtl, (req, res) => {
  const ok = apiKeyManager.revokeKey(req.params.id);
  if (!ok) return res.status(404).json({ ok: false, message: 'API key não encontrada ou já revogada.' });
  return res.json({ ok: true, revokedId: req.params.id });
});

function requireV1Auth(requiredScope = '') {
  return (req, res, next) => {
    const rawKey = apiKeyManager.extractRawKey(req);
    if (rawKey) {
      const authRes = apiKeyManager.authenticateRequest(req, requiredScope);
      if (!authRes.ok) {
        return res.status(authRes.status || 403).json({ ok: false, error: authRes.error });
      }
      req.apiKeyAuth = authRes;
      req.operator = { username: authRes.actorLabel, profile: 'api_key', originRole: 'api' };
      return next();
    }
    return requireOp(req, res, (err) => {
      if (err) return next(err);
      if (requiredScope && requiredScope.startsWith('write:') && req.operator?.profile === 'readonly') {
        return res.status(403).json({ ok: false, error: 'Perfil readonly não tem permissão de escrita.' });
      }
      return next();
    });
  };
}

app.get('/api/v1/openapi.json', requireV1Auth(''), (_req, res) => {
  res.json({
    openapi: '3.1.0',
    info: {
      title: 'ParksNM Complete Telemetry, History, Alert & Operations API',
      version: APP_VERSION,
      description: 'API versionada (/api/v1/*) sobre SQLite WAL V4 + estado em tempo real + operacoes controladas de ONU.'
    },
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'Chave pnm_ro_* ou pnm_rw_*' },
        BearerAuth: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer pnm_...' }
      }
    },
    security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
    paths: {
      '/api/v1/system/health': { get: { summary: 'Saude interna, SQLite WAL stats, percentis de latencia e conexoes SSE/WS', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/system/topology': { get: { summary: 'Topologia consolidada da rede (totais de OLTs, ONUs, desprovisionadas, blacklist, massivas)', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/presets': { get: { summary: 'Lista perfis/presets de provisionamento ONU normalizados', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/olts': { get: { summary: 'Lista OLTs monitoradas com status, disponibilidade e latencia', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}': { get: { summary: 'Detalhe completo da OLT (versao, inventario, CPU/RAM, PONs, maturidade SQL)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}/pons': { get: { summary: 'Lista portas PON com contadores, trafego e flaps 24h', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}/pons/{iface}/onus': { get: { summary: 'Lista ONUs da PON enriquecidas com badges de estabilidade SQL', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}/pons/{iface}/xray': { get: { summary: 'Raio-X qualitativo da porta PON com saude, erros e sparklines de cada ONU', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}/history': { get: { summary: 'Serie temporal de saude, quedas, flaps e degradacao optica da OLT (?days=1|7|30|90)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/olts/{oltId}/ping': { post: { summary: 'Executa ping ICMP/TCP sob demanda na OLT', 'x-scopes': ['read:diagnostics'] } },
      '/api/v1/unconfigured': { get: { summary: 'Lista ONUs desprovisionadas aguardando provisionamento', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/blacklist': { get: { summary: 'Lista ONUs em blacklist por OLT', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/onus/{serial}': { get: { summary: 'Dossie instantaneo zero-SSH da ONU (inventario, flaps, badge, achados, anotacoes)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/onus/{serial}/history': { get: { summary: 'Dossie completo SQLite da ONU (RX/RSSI, BIP8/FEC/CRC, quedas reais, uptime buckets)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/onus/errors': { get: { summary: 'Lista ONUs com erros fisicos GPON em alta (BIP8 / FEC nao corrigido / CRC)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/onus/chronic-inactive': { get: { summary: 'Lista ONUs inativas cronicas', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/onus/stability-badges': { post: { summary: 'Consulta em lote de badges de estabilidade, sparklines e duplicidades (ate 500 seriais)', 'x-scopes': ['read:inventory'] } },
      '/api/v1/drops': { get: { summary: 'Historico paginado de quedas no SQLite V4', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/flaps/onus': { get: { summary: 'Ranking de ONUs com maior indice de flaps', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/flaps/pons': { get: { summary: 'Ranking de portas PON com maior indice de flaps', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/reports/optical-degradation': { get: { summary: 'Relatorio comparativo de degradacao optica (RX dBm)', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/inventory/onus': { get: { summary: 'Consulta paginada e indexada no inventario SQLite V4', 'x-scopes': ['read:inventory'] } },
      '/api/v1/search': { get: { summary: 'Busca global instantanea FTS5 sem acionar SSH', 'x-scopes': ['read:inventory'] } },
      '/api/v1/alerts/massives': { get: { summary: 'Lista massivas ativas (possible / confirmed manual ou auto_historical >=7d)', 'x-scopes': ['read:alerts'] } },
      '/api/v1/alerts/massives/analytics': { get: { summary: 'Analytics consolidado de quedas e incidentes massivos', 'x-scopes': ['read:alerts'] } },
      '/api/v1/alerts/massives/scan': { post: { summary: 'Dispara reanalise imediata de massivas no servidor', 'x-scopes': ['write:alerts'] } },
      '/api/v1/alerts/massives/{id}/confirm': { post: { summary: 'Confirma manualmente uma possivel massiva', 'x-scopes': ['write:alerts'] } },
      '/api/v1/alerts/massives/{id}/dismiss': { post: { summary: 'Descarta manualmente uma possivel massiva', 'x-scopes': ['write:alerts'] } },
      '/api/v1/alarms': { get: { summary: 'Lista alarmes operacionais e escopos silenciados', 'x-scopes': ['read:alerts'] } },
      '/api/v1/audit-logs': { get: { summary: 'Consulta logs estruturados de auditoria', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/maintenance': { get: { summary: 'Lista janelas de manutencao agendadas e concluidas', 'x-scopes': ['read:telemetry'] } },
      '/api/v1/maintenance/{id}/cancel': { post: { summary: 'Cancela agendamento de manutencao', 'x-scopes': ['write:maintenance'] } },
      '/api/v1/findings': { get: { summary: 'Lista achados autonomos somente leitura (sinal critico, erros fisicos, flaps, duplicidades)', 'x-scopes': ['read:findings'] } },
      '/api/v1/findings/{id}/ack': { post: { summary: 'Reconhece um achado autonomo', 'x-scopes': ['write:findings'] } },
      '/api/v1/annotations': { get: { summary: 'Lista anotacoes universais (OLT/PON/ONU/CTO/Global)', 'x-scopes': ['read:annotations'] }, post: { summary: 'Cria/atualiza anotacao universal', 'x-scopes': ['write:annotations'] } },
      '/api/v1/annotations/{id}': { put: { summary: 'Atualiza anotacao universal', 'x-scopes': ['write:annotations'] }, delete: { summary: 'Remove anotacao universal', 'x-scopes': ['write:annotations'] } },
      '/api/v1/olts/{oltId}/onus/{serial}/inspect': { post: { summary: 'Diagnostico ao vivo somente leitura da ONU (salva sinal e BIP8/FEC/CRC no SQLite V4)', 'x-scopes': ['read:diagnostics'] } },
      '/api/v1/olts/{oltId}/onus/provision': { post: { summary: 'Provisiona ou edita ONU de forma controlada e auditada', 'x-scopes': ['write:onu'] } },
      '/api/v1/olts/{oltId}/onus/{serial}/enable': { post: { summary: 'Reabilita ONU em LOS/Blacklist', 'x-scopes': ['write:onu'] } },
      '/api/v1/olts/{oltId}/onus/{serial}/apply-preset': { post: { summary: 'Aplica comandos/preset em uma unica ONU', 'x-scopes': ['write:onu'] } },
      '/api/v1/olts/{oltId}/onus/{serial}/replace': { post: { summary: 'Substitui serial de ONU na PON', 'x-scopes': ['write:onu'] } },
      '/api/v1/olts/{oltId}/onus/{serial}': { delete: { summary: 'Remove ONU da PON especificada (?iface=gpon1/1)', 'x-scopes': ['write:onu'] } },
      '/api/v1/onus/{serial}/remove-duplicates': { post: { summary: 'Remove cadastros duplicados inativos entre OLTs', 'x-scopes': ['write:onu'] } },
      '/api/v1/onus/{serial}/clear-blacklist': { post: { summary: 'Limpa serial da blacklist em todas as OLTs', 'x-scopes': ['write:onu'] } },
      '/api/v1/events/stream': { get: { summary: 'Stream SSE incremental em tempo real', 'x-scopes': ['read:alerts'] } }
    }
  });
});

// ---- A. Sistema, Topologia & Presets ----
app.get('/api/v1/system/health', requireV1Auth('read:telemetry'), (_req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  res.json({
    ok: true,
    version: APP_VERSION,
    buildId: APP_BUILD_ID,
    role: ROLE,
    tier: TIER,
    uptimeSec: Math.round(process.uptime()),
    memory: process.memoryUsage(),
    storage: sql?.available ? sql.getStats() : null,
    healthSummary: sql?.available && sql.getHealthSummary ? sql.getHealthSummary() : null,
    latencyPercentiles: sql?.available && sql.getLatencyPercentiles ? sql.getLatencyPercentiles() : null,
    sseClients: sseClients.size,
    wsClients: eventWss.clients.size
  });
});

app.get('/api/v1/system/topology', requireV1Auth('read:telemetry'), (_req, res) => {
  const oltsList = getCombinedOlts();
  let oltsOnline = 0;
  let oltsOffline = 0;
  let active = 0;
  let inactive = 0;
  let invalid = 0;
  let totalOnus = 0;
  let unconfigured = 0;
  let blacklist = 0;
  const olts = oltsList.map((o) => {
    const st = poller.stateByOlt?.get(o.id);
    const sum = st?.summary || {};
    const status = st?.status || 'unknown';
    if (status === 'online') oltsOnline += 1;
    else if (status === 'offline') oltsOffline += 1;
    const t = sum.totals || {};
    active += Number(t.active || 0);
    inactive += Number(t.inactive || 0);
    invalid += Number(t.invalid || 0);
    totalOnus += Number(t.total || 0);
    const uCnt = Array.isArray(sum.unconfiguredOnus) ? sum.unconfiguredOnus.length : 0;
    const bCnt = Array.isArray(sum.blacklist) ? sum.blacklist.length : 0;
    unconfigured += uCnt;
    blacklist += bCnt;
    return {
      id: o.id,
      name: o.name,
      alias: o.alias || o.displayName || o.name,
      originGroup: o.originGroup || '',
      status,
      latencyMs: st?.latencyMs ?? null,
      availabilityPct: st?.availabilityPct ?? null,
      cpuPct: sum.cpu?.fiveSec ?? sum.cpu?.usagePct ?? null,
      ramPct: sum.memory?.usedPct ?? null,
      totals: t,
      unconfiguredCount: uCnt,
      blacklistCount: bCnt
    };
  });
  const radar = outageCorrelator.getRadar({ olts: oltsList, maintenanceScheduler });
  res.json({
    ok: true,
    generatedAt: new Date().toISOString(),
    totals: {
      oltsTotal: oltsList.length,
      oltsOnline,
      oltsOffline,
      active,
      inactive,
      invalid,
      totalOnus,
      unconfigured,
      blacklist
    },
    activeMassivesCount: Number(radar.confirmedCount || 0) + Number(radar.possibleCount || 0),
    olts
  });
});

app.get('/api/v1/presets', requireV1Auth('read:telemetry'), (_req, res) => {
  const list = Array.isArray(config.presets) ? config.presets : structuredClone(DEFAULT_PRESETS);
  res.json({
    ok: true,
    presetsCustomized: Boolean(config.presetsCustomized),
    presets: list.map((p, idx) => normalizePreset(p, idx)).filter(Boolean)
  });
});

// ---- B. OLTs, PONs, Desprovisionadas & Blacklist ----

app.get('/api/v1/olts', requireV1Auth('read:inventory'), (_req, res) => {
  const olts = getCombinedOlts().map((o) => {
    const st = poller.stateByOlt?.get(o.id);
    const sum = st?.summary || {};
    return {
      id: o.id,
      name: o.name,
      alias: o.alias || o.displayName || o.name,
      host: o.host,
      originGroup: o.originGroup || '',
      status: st?.status || 'unknown',
      latencyMs: st?.latencyMs ?? null,
      availabilityPct: st?.availabilityPct ?? null,
      cpuPct: sum.cpu?.fiveSec ?? sum.cpu?.usagePct ?? null,
      ramPct: sum.memory?.usedPct ?? null,
      totals: sum.totals || null
    };
  });
  res.json({ ok: true, count: olts.length, olts });
});

app.get('/api/v1/olts/:oltId', requireV1Auth('read:inventory'), (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const st = poller.stateByOlt?.get(olt.id);
  const sum = st?.summary || {};
  const sql = getSqliteStore(DATA_DIR);
  const maturity = sql?.available && sql.getHistoryMaturityDays ? sql.getHistoryMaturityDays(olt.id, '') : null;
  return res.json({
    ok: true,
    olt: {
      id: olt.id,
      name: olt.name,
      alias: olt.alias || olt.displayName || olt.name,
      host: olt.host,
      originGroup: olt.originGroup || '',
      status: st?.status || 'unknown',
      latencyMs: st?.latencyMs ?? null,
      availabilityPct: st?.availabilityPct ?? null,
      lastCheckAt: st?.lastCheckAt || null,
      version: sum.version || null,
      inventory: sum.inventory || null,
      uptime: sum.uptime || null,
      cpu: sum.cpu || null,
      memory: sum.memory || null,
      totals: sum.totals || null,
      pons: Array.isArray(sum.pons) ? sum.pons : [],
      interfaces: Array.isArray(sum.interfaces) ? sum.interfaces : [],
      unconfiguredCount: Array.isArray(sum.unconfiguredOnus) ? sum.unconfiguredOnus.length : 0,
      blacklistCount: Array.isArray(sum.blacklist) ? sum.blacklist.length : 0,
      maturity
    }
  });
});

app.get('/api/v1/olts/:oltId/pons', requireV1Auth('read:inventory'), (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const st = poller.stateByOlt?.get(olt.id);
  const sum = st?.summary || {};
  const sql = getSqliteStore(DATA_DIR);
  const flapRows = sql?.available && sql.listPonFlaps ? sql.listPonFlaps(300) : [];
  const flapMap = new Map(
    flapRows.filter((f) => f.oltId === olt.id).map((f) => [String(f.iface || '').toLowerCase(), f])
  );
  const ifMap = new Map(
    (Array.isArray(sum.interfaces) ? sum.interfaces : []).map((i) => [String(i.iface || '').toLowerCase(), i])
  );
  const pons = (Array.isArray(sum.pons) ? sum.pons : []).map((p) => {
    const k = String(p.iface || '').toLowerCase();
    const inf = ifMap.get(k);
    const fl = flapMap.get(k);
    const mat = sql?.available && sql.getHistoryMaturityDays ? sql.getHistoryMaturityDays(olt.id, p.iface) : null;
    return {
      iface: p.iface,
      act: Number(p.act || 0),
      ina: Number(p.ina || 0),
      inv: Number(p.inv || 0),
      tot: Number(p.tot || 0),
      adminStatus: inf?.adminStatus || null,
      lineProtocol: inf?.lineProtocol || null,
      rxKbps: inf?.inputRateKbps ?? null,
      txKbps: inf?.outputRateKbps ?? null,
      flaps24h: Number(fl?.flaps24h || 0),
      maturityDays: Number(mat?.spanDays || 0)
    };
  });
  return res.json({ ok: true, oltId: olt.id, count: pons.length, pons });
});

app.get('/api/v1/olts/:oltId/pons/:iface/onus', requireV1Auth('read:inventory'), (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const iface = decodeURIComponent(String(req.params.iface || '').trim());
  const st = poller.stateByOlt?.get(olt.id);
  const sql = getSqliteStore(DATA_DIR);
  let onus = Array.isArray(st?.ponDetails?.[iface]?.onus) ? st.ponDetails[iface].onus : null;
  if (!onus && sql?.available && sql.queryOnuInventory) {
    onus = sql.queryOnuInventory({ oltId: olt.id, pon: iface, limit: 500, offset: 0 }).items || [];
  }
  onus = onus || [];
  const serials = onus.map((u) => u.serial).filter(Boolean);
  const badges = sql?.available && sql.getOnusStabilityBadges ? sql.getOnusStabilityBadges(serials) : {};
  const enriched = onus.map((u) => ({
    ...u,
    stability: badges[String(u.serial || '').toLowerCase()] || null
  }));
  return res.json({ ok: true, oltId: olt.id, iface, count: enriched.length, onus: enriched });
});

app.post('/api/v1/olts/:oltId/ping', requireV1Auth('read:diagnostics'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  try {
    await poller.checkSingleOlt(olt);
    poller.emitState();
    const st = poller.stateByOlt?.get(olt.id);
    return res.json({
      ok: true,
      oltId: olt.id,
      status: st?.status || 'unknown',
      pingOk: Boolean(st?.pingOk),
      sshPortOpen: Boolean(st?.sshPortOpen),
      latencyMs: st?.latencyMs ?? null,
      lastCheckAt: st?.lastCheckAt || new Date().toISOString()
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/v1/unconfigured', requireV1Auth('read:telemetry'), (req, res) => {
  const oltFilter = String(req.query?.oltId || '').trim();
  const items = [];
  for (const o of getCombinedOlts()) {
    if (oltFilter && o.id !== oltFilter) continue;
    const list = poller.stateByOlt?.get(o.id)?.summary?.unconfiguredOnus;
    if (!Array.isArray(list)) continue;
    for (const u of list) {
      items.push({ oltId: o.id, oltName: o.name, ...u });
    }
  }
  return res.json({ ok: true, count: items.length, items });
});

app.get('/api/v1/blacklist', requireV1Auth('read:telemetry'), (req, res) => {
  const oltFilter = String(req.query?.oltId || '').trim();
  const items = [];
  for (const o of getCombinedOlts()) {
    if (oltFilter && o.id !== oltFilter) continue;
    const list = poller.stateByOlt?.get(o.id)?.summary?.blacklist;
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      items.push({ oltId: o.id, oltName: o.name, ...b });
    }
  }
  return res.json({ ok: true, count: items.length, items });
});

app.get('/api/v1/olts/:oltId/history', requireV1Auth('read:inventory'), (req, res) => {
  const oltId = String(req.params.oltId || '').trim();
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 7));
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getOltFullHistory) return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  res.json(sql.getOltFullHistory(oltId, { days }));
});

app.get('/api/v1/olts/:oltId/pons/:iface/xray', requireV1Auth('read:inventory'), (req, res) => {
  const oltId = String(req.params.oltId || '').trim();
  const iface = decodeURIComponent(String(req.params.iface || '').trim());
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 7));
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getPonXray) return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  res.json(sql.getPonXray(oltId, iface, { days }));
});

app.get('/api/v1/onus/:serial/history', requireV1Auth('read:inventory'), (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const days = Math.max(1, Math.min(90, Number(req.query?.days) || 30));
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getOnuFullHistory) return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  res.json(sql.getOnuFullHistory(serial, { days }));
});

app.get('/api/v1/onus/errors', requireV1Auth('read:inventory'), (req, res) => {
  const oltId = String(req.query?.oltId || '').trim();
  const limit = Math.max(1, Math.min(500, Number(req.query?.limit) || 100));
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.available && sql.listOnusWithErrors ? sql.listOnusWithErrors({ oltId, minDelta: 1, limit }) : [];
  res.json({ ok: true, count: items.length, items });
});

app.get('/api/v1/onus/chronic-inactive', requireV1Auth('read:telemetry'), (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query?.limit) || 200));
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.available && sql.listChronicInactiveOnus ? sql.listChronicInactiveOnus(limit) : [];
  res.json({ ok: true, count: items.length, items });
});

app.post('/api/v1/onus/stability-badges', requireV1Auth('read:inventory'), (req, res) => {
  const raw = Array.isArray(req.body?.serials) ? req.body.serials : [];
  const serials = raw.slice(0, 500).map((s) => String(s || '').trim()).filter(Boolean);
  const sql = getSqliteStore(DATA_DIR);
  const badges = sql?.available && sql.getOnusStabilityBadges ? sql.getOnusStabilityBadges(serials) : {};
  res.json({ ok: true, count: Object.keys(badges).length, badges });
});

app.get('/api/v1/onus/:serial', requireV1Auth('read:inventory'), (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const sKey = serial.toLowerCase();
  const sql = getSqliteStore(DATA_DIR);
  const inv = sql?.available && sql.getOnuInventoryBySerial ? sql.getOnuInventoryBySerial(sKey) : null;
  const live = poller.onuTracker?.onus?.[sKey] || null;
  if (!inv && !live) {
    return res.status(404).json({ ok: false, error: 'ONU não encontrada no inventário local.' });
  }
  const flaps = sql?.available && sql.getOnuFlapsBySerial ? sql.getOnuFlapsBySerial(sKey) : null;
  const badges = sql?.available && sql.getOnusStabilityBadges ? sql.getOnusStabilityBadges([sKey]) : {};
  const findings = sql?.available && sql.listAnalysisFindings ? sql.listAnalysisFindings({ state: 'active', serial: sKey, limit: 30 }) : [];
  const annotations = sql?.available && sql.listManualNotes ? sql.listManualNotes({ scopeType: 'onu', scopeKey: sKey, limit: 30 }) : [];
  return res.json({
    ok: true,
    serial,
    inventory: inv || null,
    live: live || null,
    flaps: flaps || null,
    stability: badges[sKey] || null,
    findings,
    annotations
  });
});

app.get('/api/v1/drops', requireV1Auth('read:telemetry'), (req, res) => {
  const q = req.query || {};
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.queryOnuDropEventsSql) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  const out = sql.queryOnuDropEventsSql({
    serial: String(q.serial || ''),
    oltId: String(q.oltId || ''),
    iface: String(q.iface || ''),
    cause: String(q.cause || ''),
    from: String(q.from || ''),
    to: String(q.to || ''),
    includeRecovered: q.includeRecovered !== '0' && q.includeRecovered !== 'false',
    limit: Math.max(1, Math.min(500, Number(q.limit) || 100)),
    offset: Math.max(0, Number(q.offset) || 0)
  });
  return res.json({ ok: true, ...out });
});

app.get('/api/v1/flaps/onus', requireV1Auth('read:telemetry'), (req, res) => {
  const q = req.query || {};
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.available && sql.listOnuFlaps
    ? sql.listOnuFlaps({
        oltId: String(q.oltId || ''),
        iface: String(q.iface || ''),
        minFlaps24h: Math.max(1, Number(q.minFlaps24h) || 1),
        limit: Math.max(1, Math.min(500, Number(q.limit) || 100))
      })
    : [];
  return res.json({ ok: true, count: items.length, items });
});

app.get('/api/v1/flaps/pons', requireV1Auth('read:telemetry'), (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query?.limit) || 100));
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.available && sql.listPonFlaps ? sql.listPonFlaps(limit) : [];
  return res.json({ ok: true, count: items.length, items });
});

app.get('/api/v1/reports/optical-degradation', requireV1Auth('read:telemetry'), (req, res) => {
  const q = req.query || {};
  const sql = getSqliteStore(DATA_DIR);
  if (!sql?.available || !sql.getOpticalComparativeReport) {
    return res.status(503).json({ ok: false, error: 'sqlite_unavailable' });
  }
  const report = sql.getOpticalComparativeReport({
    days: Math.max(1, Math.min(90, Number(q.days) || 7)),
    oltId: String(q.oltId || ''),
    minDeltaDb: Math.max(0.1, Number(q.minDeltaDb) || 1.5),
    limit: Math.max(1, Math.min(500, Number(q.limit) || 200))
  });
  return res.json({ ok: true, ...report });
});

// ---- E. Diagnóstico ao Vivo & Operações Controladas de ONU ----
app.post('/api/v1/olts/:oltId/onus/:serial/inspect', requireV1Auth('read:diagnostics'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const cleanSerial = String(req.params.serial || '').trim();
  const cleanIface = String(req.body?.iface || req.query?.iface || '').trim();
  try {
    const result = await poller.inspectOnu(olt, cleanSerial, cleanIface, {
      refreshMacs: Boolean(req.body?.refreshMacs),
      actorCreds: req.actorCreds
    });
    if (result && result.ok && cleanSerial) {
      const detIface = result.diagnostic?.iface || cleanIface;
      const sqlDiag = getSqliteStore(DATA_DIR);
      if (sqlDiag?.available && result.diagnostic?.summary) {
        const ds = result.diagnostic.summary;
        sqlDiag.recordSignalSample?.({
          serial: ds.serial || cleanSerial,
          oltId: olt.id,
          iface: detIface,
          rxDbm: ds.powerLevelDbm ?? null,
          oltRssiDbm: ds.rssiDbm ?? null,
          status: ds.status || '',
          sampleReason: 'api_diagnostic',
          sampledAt: result.diagnostic.collectedAt || new Date().toISOString()
        });
        const counters = result.diagnostic.performance?.counters || [];
        const getCnt = (re) => {
          const hit = counters.find((c) => re.test(String(c.name || '').trim()));
          const v = hit ? Number(String(hit.value || '').replace(/[^\d.-]/g, '')) : 0;
          return Number.isFinite(v) ? v : 0;
        };
        sqlDiag.recordOnuErrorSample?.({
          serial: ds.serial || cleanSerial,
          oltId: olt.id,
          iface: detIface,
          bip8Errors: getCnt(/^bip8\s+errors$/i),
          fecCorrected: getCnt(/^fec\s+bytes\s+corrected$/i),
          fecUncorrected: getCnt(/^fec\s+codewords\s+uncorrected$/i),
          ploamCrc: getCnt(/^rx\s+ploams\s+with\s+crc\s+error$/i),
          omciCrc: getCnt(/^rx\s+omci\s+packets\s+with\s+crc\s+error$/i),
          sampleReason: 'api_diagnostic',
          sampledAt: result.diagnostic.collectedAt || new Date().toISOString()
        });
        sqlDiag.updateOnuDeepMetadata?.({
          serial: ds.serial || cleanSerial,
          model: ds.model || '',
          firmwareVersion: ds.firmwareVersion || '',
          distanceM: ds.distanceM ?? null,
          lastDropReason: result.diagnostic.info?.deactivationReason || '',
          lastDeepCheckAt: result.diagnostic.collectedAt || new Date().toISOString()
        });
      }
      result.dropHistory = outageCorrelator.queryDropEvents({ serial: cleanSerial, limit: 15 }).items;
      result.activeIncident =
        outageCorrelator
          .listIncidents({ activeOnly: true, oltId: olt.id, limit: 50 })
          .find((inc) => !inc.iface || !detIface || inc.iface === detIface) || null;
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/olts/:oltId/onus/provision', requireV1Auth('write:onu'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const cleanIface = String(b.iface || '').trim();
  const cleanSerial = String(b.serial || '').trim();
  if (!cleanIface || !cleanSerial) {
    return res.status(400).json({ ok: false, error: 'Informe iface e serial.' });
  }
  const startedAt = Date.now();
  try {
    const result = await poller.provisionOnu(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      alias: b.alias ? String(b.alias).trim() : '',
      flowProfile: b.flowProfile ? String(b.flowProfile).trim() : '',
      vlanProfile: b.vlanProfile ? String(b.vlanProfile).trim() : '',
      uniPort: b.uniPort ? String(b.uniPort).trim() : '1',
      ethernetProfile: b.ethernetProfile ? String(b.ethernetProfile).trim() : '',
      mgmtIp: b.mgmtIp ? String(b.mgmtIp).trim() : '',
      mgmtMask: b.mgmtMask ? String(b.mgmtMask).trim() : '20',
      mgmtGw: b.mgmtGw ? String(b.mgmtGw).trim() : '10.1.0.5',
      isEdit: Boolean(b.isEdit),
      saveConfig: b.saveConfig !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: b.isEdit ? 'API_ONU_EDIT' : 'API_ONU_PROVISION',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      oltHost: olt.host,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `[API v1] ${b.isEdit ? 'Edição' : 'Provisionamento'} ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      commands: result?.executedCommands || [],
      detail: result?.ok ? '' : result?.reason || 'Falha',
      durationMs: Date.now() - startedAt
    });
    return res.status(result?.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/olts/:oltId/onus/:serial/enable', requireV1Auth('write:onu'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const cleanSerial = String(req.params.serial || '').trim();
  const cleanIface = String(req.body?.iface || '').trim();
  const startedAt = Date.now();
  try {
    const result = await poller.enableOnuSerial(olt, { iface: cleanIface, serial: cleanSerial, actorCreds: req.actorCreds });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_ONU_ENABLE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `[API v1] Reabilitação ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      durationMs: Date.now() - startedAt
    });
    return res.status(result?.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/olts/:oltId/onus/:serial/apply-preset', requireV1Auth('write:onu'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const cleanSerial = String(req.params.serial || '').trim();
  const cleanIface = String(req.body?.iface || '').trim();
  const cleanLabel = String(req.body?.label || 'API v1 preset').trim().slice(0, 120);
  const startedAt = Date.now();
  try {
    const result = await poller.applySingleOnuCommands(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      commands: Array.isArray(req.body?.commands) ? req.body.commands : [],
      label: cleanLabel,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_ONU_PRESET_APPLY',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `[API v1] ${cleanLabel} (${cleanSerial} em ${olt.name} ${cleanIface})`,
      durationMs: Date.now() - startedAt
    });
    return res.status(result?.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/olts/:oltId/onus/:serial/replace', requireV1Auth('write:onu'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const cleanOld = String(req.params.serial || '').trim();
  const cleanNew = String(b.newSerial || '').trim();
  const cleanIface = String(b.iface || '').trim();
  if (!cleanIface || !cleanNew) {
    return res.status(400).json({ ok: false, error: 'Informe iface e newSerial.' });
  }
  const startedAt = Date.now();
  try {
    const result = await poller.replaceOnu(olt, {
      iface: cleanIface,
      oldSerial: cleanOld,
      newSerial: cleanNew,
      alias: b.alias ? String(b.alias).trim() : '',
      flowProfile: b.flowProfile ? String(b.flowProfile).trim() : '',
      vlanProfile: b.vlanProfile ? String(b.vlanProfile).trim() : '',
      uniPort: b.uniPort ? String(b.uniPort).trim() : '1',
      ethernetProfile: b.ethernetProfile ? String(b.ethernetProfile).trim() : '',
      mgmtIp: b.mgmtIp ? String(b.mgmtIp).trim() : '',
      mgmtMask: b.mgmtMask ? String(b.mgmtMask).trim() : '20',
      mgmtGw: b.mgmtGw ? String(b.mgmtGw).trim() : '10.1.0.5',
      saveConfig: b.saveConfig !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_ONU_REPLACE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      iface: cleanIface,
      serial: cleanNew,
      summary: `[API v1] Substituição ONU ${cleanOld} -> ${cleanNew} em ${olt.name} (${cleanIface})`,
      durationMs: Date.now() - startedAt
    });
    return res.status(result?.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/v1/olts/:oltId/onus/:serial', requireV1Auth('write:onu'), async (req, res) => {
  const olt = getCombinedOlts().find((o) => o.id === req.params.oltId);
  if (!olt) return res.status(404).json({ ok: false, error: 'OLT não encontrada.' });
  const cleanSerial = String(req.params.serial || '').trim();
  const cleanIface = String(req.query?.iface || req.body?.iface || '').trim();
  if (!cleanIface) {
    return res.status(400).json({ ok: false, error: 'Informe iface (query ?iface=gpon1/1 ou body).' });
  }
  const startedAt = Date.now();
  try {
    const result = await poller.removeOnu(olt, {
      iface: cleanIface,
      serial: cleanSerial,
      saveConfig: req.body?.saveConfig !== false && req.query?.saveConfig !== '0',
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_ONU_REMOVE',
      status: result?.ok ? 'ok' : 'error',
      sshAccountUsed: result?.sshAccountUsed || req.operator.username,
      oltId: olt.id,
      oltName: olt.name,
      iface: cleanIface,
      serial: cleanSerial,
      summary: `[API v1] Remoção ONU ${cleanSerial} em ${olt.name} (${cleanIface})`,
      durationMs: Date.now() - startedAt
    });
    return res.status(result?.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/onus/:serial/remove-duplicates', requireV1Auth('write:onu'), async (req, res) => {
  const serial = String(req.params.serial || '').trim();
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const result = await poller.removeDuplicateOnuAcrossOlts(serial, {
      keepOltId: String(b.keepOltId || '').trim(),
      keepIface: String(b.keepIface || '').trim(),
      targets: Array.isArray(b.targets) ? b.targets : null,
      saveConfig: b.saveConfig !== false,
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_ONU_REMOVE_DUPLICATES',
      status: result?.ok ? 'ok' : 'error',
      serial,
      summary: `[API v1] Remoção de duplicidades ${serial} (${result?.removedCount || 0} removida(s))`
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/v1/onus/:serial/clear-blacklist', requireV1Auth('write:onu'), async (req, res) => {
  const serial = String(req.params.serial || '').trim();
  try {
    const result = await poller.clearBlacklistAcrossOlts(serial, { actorCreds: req.actorCreds });
    auditAction(req, {
      category: 'olt_write',
      action: 'API_BLACKLIST_CLEAR',
      status: result?.ok ? 'ok' : 'error',
      serial,
      summary: `[API v1] Limpeza global de Blacklist para ${serial} (${result?.clearedCount || 0})`
    });
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/v1/alerts/massives', requireV1Auth('read:alerts'), (req, res) => {
  const tierFilter = String(req.query?.tier || 'possible,confirmed')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const includeVerifying = req.query?.includeVerifying === '1' || req.query?.includeVerifying === 'true';
  const radar = outageCorrelator.getRadar({ olts: getCombinedOlts(), maintenanceScheduler });
  const incidents = (radar.incidents || [])
    .filter((inc) => tierFilter.includes(String(inc.tier || 'possible').toLowerCase()))
    .map((inc) => ({
      id: inc.id,
      scopeKey: inc.scopeKey,
      tier: inc.tier,
      manuallyConfirmed: Boolean(inc.manuallyConfirmed),
      autoConfirmed: Boolean(inc.autoConfirmed),
      confirmSource: inc.confirmSource || (inc.manuallyConfirmed ? 'manual' : inc.autoConfirmed ? 'auto_historical' : 'pending'),
      autoConfirmEvidence: inc.autoConfirmEvidence || inc.evidence?.autoConfirmEvidence || null,
      historySpanDays: inc.evidence?.historySpanDays ?? inc.autoConfirmEvidence?.historySpanDays ?? null,
      severity: inc.severity,
      kind: inc.kind,
      oltId: inc.oltId,
      oltName: inc.oltName,
      iface: inc.iface || '',
      cto: inc.cto || null,
      title: inc.title,
      detail: inc.detail,
      affectedCount: Number(inc.affectedCount || 0),
      peakAffectedCount: Number(inc.peakAffectedCount || inc.affectedCount || 0),
      stillOfflineCount: Number(inc.stillOfflineCount ?? inc.affectedCount ?? 0),
      recoveredCount: Number(inc.recoveredCount || 0),
      totalOnus: Number(inc.totalOnus || 0),
      causeConfidencePct: Math.round((Number(inc.causeConfidence || 0) <= 1 ? Number(inc.causeConfidence || 0) * 100 : Number(inc.causeConfidence || 0))),
      excludedNoiseSummary: inc.evidence?.excludedNoiseSummary || null,
      startedAt: inc.startedAt,
      updatedAt: inc.updatedAt,
      confirmedBy: inc.confirmedBy || null,
      confirmedAt: inc.confirmedAt || null
    }));
  res.json({
    ok: true,
    generatedAt: new Date().toISOString(),
    confirmedCount: radar.confirmedCount || 0,
    possibleCount: radar.possibleCount || 0,
    verifyingCount: radar.verifyingCount || 0,
    incidents,
    ...(includeVerifying ? { verifying: radar.verifying || [] } : {}),
    ...(hubSyncWorker ? { hubCallcenter: hubSyncWorker.getStatus().callcenter } : {})
  });
});

// ---- D. Massivas, Alarmes, Auditoria & Manutenções ----
app.get('/api/v1/alerts/massives/analytics', requireV1Auth('read:alerts'), (req, res) => {
  const q = req.query || {};
  const analytics = outageCorrelator.getAnalytics({
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    windowHours: q.windowHours || 24,
    oltId: q.oltId || '',
    iface: q.iface || '',
    cause: q.cause || '',
    search: q.search || '',
    from: q.from || '',
    to: q.to || '',
    activeOnly: q.activeOnly
  });
  return res.json({ ok: true, ...analytics });
});

app.post('/api/v1/alerts/massives/scan', requireV1Auth('write:alerts'), (req, res) => {
  const scan = outageCorrelator.scanCurrentStates({
    olts: getCombinedOlts(),
    states: poller.getStatesMap()
  });
  auditAction(req, {
    category: 'alarm',
    action: 'API_OUTAGE_SCAN',
    status: 'ok',
    summary: `[API v1] Reanálise imediata de massivas disparada por ${req.operator?.username || 'api'}`
  });
  return res.json({ ok: true, scan });
});

app.post('/api/v1/alerts/massives/:id/confirm', requireV1Auth('write:alerts'), (req, res) => {
  const actorUser = req.operator?.username || 'api';
  const note = String(req.body?.note || '').trim();
  const inc = outageCorrelator.confirmIncident(req.params.id, { actorUser, note });
  if (!inc) return res.status(404).json({ ok: false, error: 'Incidente não encontrado.' });
  auditAction(req, {
    category: 'alarm',
    action: 'API_OUTAGE_CONFIRM',
    oltId: inc.oltId || '',
    oltName: inc.oltName || '',
    iface: inc.iface || '',
    status: 'ok',
    summary: `[API v1] Massiva confirmada manualmente (${inc.oltName || inc.oltId}${inc.iface ? ` / ${inc.iface}` : ''}) por ${actorUser}`
  });
  broadcastEvent({ type: 'outage-incident', action: 'confirmed', incident: inc });
  return res.json({ ok: true, incident: inc });
});

app.post('/api/v1/alerts/massives/:id/dismiss', requireV1Auth('write:alerts'), (req, res) => {
  const actorUser = req.operator?.username || 'api';
  const reason = String(req.body?.reason || '').trim();
  const inc = outageCorrelator.dismissIncident(req.params.id, { actorUser, reason });
  if (!inc) return res.status(404).json({ ok: false, error: 'Incidente não encontrado.' });
  auditAction(req, {
    category: 'alarm',
    action: 'API_OUTAGE_DISMISS',
    oltId: inc.oltId || '',
    oltName: inc.oltName || '',
    iface: inc.iface || '',
    status: 'ok',
    summary: `[API v1] Possível massiva descartada (${inc.oltName || inc.oltId}${inc.iface ? ` / ${inc.iface}` : ''}) por ${actorUser}`
  });
  broadcastEvent({ type: 'outage-incident', action: 'resolved', incident: inc });
  return res.json({ ok: true, incident: inc });
});

app.get('/api/v1/alarms', requireV1Auth('read:alerts'), (req, res) => {
  const alarms = alarmManager.listAlarms(req.query || {}).map((a) => ({
    ...a,
    muted: alarmManager.isMuted(a.oltId)
  }));
  return res.json({ ok: true, count: alarms.length, alarms, muted: alarmManager.listMuted() });
});

app.get('/api/v1/audit-logs', requireV1Auth('read:telemetry'), (req, res) => {
  const q = req.query || {};
  const out = auditLogger.query({
    date: String(q.date || ''),
    category: String(q.category || ''),
    action: String(q.action || ''),
    actor: String(q.actor || ''),
    limit: Math.max(1, Math.min(500, Number(q.limit) || 100))
  });
  return res.json({ ok: true, ...out });
});

app.get('/api/v1/maintenance', requireV1Auth('read:telemetry'), (_req, res) => {
  const jobs = maintenanceScheduler.listJobs().map(formatMaintenanceJobForClient);
  return res.json({ ok: true, count: jobs.length, jobs });
});

app.post('/api/v1/maintenance/:id/cancel', requireV1Auth('write:maintenance'), (req, res) => {
  const out = maintenanceScheduler.cancel(req.params.id, req.operator?.username || 'api');
  if (!out?.ok || !out?.job) {
    return res.status(404).json({ ok: false, error: out?.message || 'Agendamento não encontrado ou já finalizado.' });
  }
  auditAction(req, {
    category: 'config_change',
    action: 'API_MAINTENANCE_CANCEL',
    status: 'ok',
    summary: `[API v1] Manutenção cancelada: ${out.job.title} (${out.job.id})`
  });
  return res.json({ ok: true, job: formatMaintenanceJobForClient(out.job) });
});

app.get('/api/v1/findings', requireV1Auth('read:findings'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.listAnalysisFindings
    ? sql.listAnalysisFindings({
        state: String(req.query?.state || 'active'),
        category: String(req.query?.category || ''),
        severity: String(req.query?.severity || ''),
        oltId: String(req.query?.oltId || ''),
        serial: String(req.query?.serial || ''),
        limit: Number(req.query?.limit) || 200
      })
    : [];
  res.json({ ok: true, count: items.length, items });
});

app.post('/api/v1/findings/:id/ack', requireV1Auth('write:findings'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const actor = req.operator?.username || 'operador';
  const ok = sql?.ackAnalysisFinding ? sql.ackAnalysisFinding(req.params.id, actor) : false;
  if (!ok) return res.status(404).json({ ok: false, error: 'Achado não encontrado ou já encerrado.' });
  return res.json({ ok: true, id: req.params.id, ackBy: actor });
});

app.get('/api/v1/annotations', requireV1Auth('read:annotations'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.listManualAnnotations
    ? sql.listManualAnnotations({
        scopeType: String(req.query?.scopeType || ''),
        scopeKey: String(req.query?.scopeKey || ''),
        oltId: String(req.query?.oltId || ''),
        vipOnly: req.query?.vipOnly === '1',
        ignoreInMassivaOnly: req.query?.ignoreInMassivaOnly === '1',
        limit: Number(req.query?.limit) || 500
      })
    : [];
  res.json({ ok: true, items });
});

app.post('/api/v1/annotations', requireV1Auth('write:annotations'), (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const sql = getSqliteStore(DATA_DIR);
  const actor = req.operator?.username || 'api';
  try {
    const item = sql.upsertManualAnnotation(b, actor);
    broadcastEvent({ type: 'manual-notes-updated', action: 'upsert', note: item });
    broadcastEvent({ type: 'annotations-delta', action: 'upsert', annotation: item });
    return res.json({ ok: true, item });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/v1/annotations/:id', requireV1Auth('write:annotations'), (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const sql = getSqliteStore(DATA_DIR);
  const actor = req.operator?.username || 'api';
  try {
    const item = sql.upsertManualAnnotation({ ...b, id: req.params.id }, actor);
    broadcastEvent({ type: 'manual-notes-updated', action: 'upsert', note: item });
    broadcastEvent({ type: 'annotations-delta', action: 'upsert', annotation: item });
    return res.json({ ok: true, item });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/v1/annotations/:id', requireV1Auth('write:annotations'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const ok = sql?.deleteManualAnnotation?.(req.params.id);
  if (!ok) return res.status(404).json({ ok: false, error: 'Anotação não encontrada.' });
  broadcastEvent({ type: 'manual-notes-updated', action: 'delete', deletedId: req.params.id });
  broadcastEvent({ type: 'annotations-delta', action: 'delete', deletedId: req.params.id });
  return res.json({ ok: true, deletedId: req.params.id });
});

app.get('/api/v1/inventory/onus', requireV1Auth('read:inventory'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const out = sql?.queryOnuInventory
    ? sql.queryOnuInventory({
        oltId: String(req.query?.oltId || ''),
        pon: String(req.query?.pon || ''),
        status: String(req.query?.status || ''),
        chronic: req.query?.chronic,
        q: String(req.query?.q || ''),
        limit: Number(req.query?.limit) || 200,
        offset: Number(req.query?.offset) || 0
      })
    : { total: 0, items: [] };
  res.json({ ok: true, ...out });
});

app.get('/api/v1/onu/:serial/voalle-link', requireV1Auth('read:inventory'), (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const link = sql?.getOnuVoalleLink ? sql.getOnuVoalleLink(req.params.serial) : null;
  res.json({ ok: true, serial: req.params.serial, link: link || null });
});

app.put('/api/v1/onu/:serial/voalle-link', requireNocOrAdmin, (req, res) => {
  const sql = getSqliteStore(DATA_DIR);
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const link = sql.setManualOnuVoalleLink({
      serial: req.params.serial,
      contractId: b.contractId || '',
      contractCacheKey: b.contractCacheKey || '',
      clear: Boolean(b.clear),
      actorUser: req.operator?.username || 'noc'
    });
    auditAction(req, {
      category: 'config_change',
      action: b.clear ? 'ONU_VOALLE_UNLINK_MANUAL' : 'ONU_VOALLE_LINK_MANUAL',
      status: 'ok',
      summary: `Vínculo manual ONU ${req.params.serial} -> contrato ${b.contractId || 'auto'}`
    });
    return res.json({ ok: true, link });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/v1/search', requireV1Auth('read:inventory'), (req, res) => {
  const q = String(req.query?.q || '').trim();
  const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 40));
  const sql = getSqliteStore(DATA_DIR);
  const items = sql?.searchGlobalFts ? sql.searchGlobalFts(q, limit) : [];
  res.json({ ok: true, query: q, count: items.length, items });
});

app.get('/api/v1/events/stream', requireV1Auth('read:alerts'), (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, serverTs: new Date().toISOString() })}\n\n`);
  sseClients.add(res);
  const hb = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(hb);
      sseClients.delete(res);
    }
  }, 25000);
  if (typeof hb.unref === 'function') hb.unref();
  req.on('close', () => {
    clearInterval(hb);
    sseClients.delete(res);
  });
});

app.get('/api/outages/analytics', requireOp, (req, res) => {
  const q = req.query || {};
  const analytics = outageCorrelator.getAnalytics({
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    windowHours: q.windowHours || 24,
    oltId: q.oltId || '',
    iface: q.iface || '',
    cause: q.cause || '',
    search: q.search || '',
    from: q.from || '',
    to: q.to || '',
    activeOnly: q.activeOnly
  });
  res.json({ ok: true, ...analytics });
});

app.post('/api/outages/scan-now', requireOp, (req, res) => {
  const scan = outageCorrelator.scanCurrentStates({
    olts: getCombinedOlts(),
    states: poller.getStatesMap()
  });
  const analytics = outageCorrelator.getAnalytics({
    olts: getCombinedOlts(),
    states: poller.getStatesMap(),
    windowHours: req.body?.windowHours || 24
  });
  res.json({ ok: true, scan, ...analytics });
});

app.get('/api/outages/incidents/export.csv', requireOp, (req, res) => {
  const q = req.query || {};
  const items = outageCorrelator.listIncidents({
    activeOnly: q.activeOnly,
    oltId: q.oltId,
    kind: q.kind,
    severity: q.severity,
    limit: 600
  });
  const headers = ['ID', 'Abertura_ISO', 'Atualizado_ISO', 'Resolucao_ISO', 'Severidade', 'Tipo', 'OLT', 'Interface', 'ONUs_Afetadas', 'Total_ONUs', 'Percentual_Queda', 'Confianca', 'Titulo', 'Detalhe'];
  const rows = items.map((i) => [
    i.id,
    i.startedAt,
    i.updatedAt,
    i.resolvedAt || '',
    i.severity,
    i.kind,
    i.oltName,
    i.iface || '',
    i.affectedCount ?? '',
    i.totalOnus ?? '',
    i.dropRatio !== undefined ? `${Math.round(Number(i.dropRatio) * 100)}%` : '',
    i.causeConfidence ?? '',
    i.title,
    i.detail
  ]);
  return writeCsvStream(res, makeExportFilename('ParksNM_Incidentes_Massivos', 'csv'), headers, rows);
});

function _escapeHtmlReport(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

app.get('/api/reports/:reportKind.:ext', requireOp, (req, res) => {
  const reportKind = String(req.params.reportKind || '').trim().toLowerCase();
  const ext = String(req.params.ext || '').trim().toLowerCase();
  if (!['csv', 'html'].includes(ext)) {
    return res.status(400).json({ ok: false, message: 'Formato inválido. Use .csv ou .html.' });
  }
  const q = req.query || {};
  const filterOltId = String(q.oltId || '').trim();
  const filterIface = String(q.iface || '').trim();
  const filterStatus = String(q.status || '').trim().toLowerCase();
  const olts = getCombinedOlts().filter((o) => !filterOltId || o.id === filterOltId);
  const snap = poller.getSnapshot();
  const states = snap?.states || {};

  let headers = [];
  let rows = [];
  let title = 'Relatório ParksNM';
  let filePrefix = 'ParksNM_Relatorio';

  if (reportKind === 'optical') {
    title = 'Relatório de Potência Óptica GPON';
    filePrefix = 'ParksNM_Relatorio_Optico';
    headers = ['OLT', 'Host', 'Interface', 'ONU_ID', 'Serial', 'Alias', 'Status', 'RxONU_dBm', 'TxOLT_dBm', 'Distancia_Km', 'SinalStatus'];
    for (const olt of olts) {
      const st = states[olt.id];
      const details = st?.ponDetails || {};
      for (const [iface, det] of Object.entries(details)) {
        if (filterIface && iface !== filterIface) continue;
        for (const onu of det?.onus || []) {
          const rx = onu.powerLevelDbm ?? onu.rxPower ?? onu.powerRx ?? null;
          const sigLabel = rx === null || rx === undefined ? 'Sem leitura' : Number(rx) <= -27 ? 'Crítico' : Number(rx) <= -25 ? 'Atenção' : 'Normal';
          if (filterStatus === 'critical' && sigLabel !== 'Crítico') continue;
          if (filterStatus === 'warn' && sigLabel !== 'Atenção' && sigLabel !== 'Crítico') continue;
          const distKm = onu.distanceM !== null && onu.distanceM !== undefined
            ? +(Number(onu.distanceM) / 1000).toFixed(2)
            : (onu.distanceKm ?? '');
          rows.push([
            olt.name,
            olt.host,
            iface,
            onu.onuIndex ?? onu.id ?? '',
            onu.serial || '',
            onu.alias || '',
            onu.status || '',
            rx ?? '',
            onu.rssiDbm ?? onu.txPower ?? onu.powerTx ?? '',
            distKm,
            sigLabel
          ]);
        }
      }
    }
  } else if (reportKind === 'unconfigured') {
    title = 'Relatório de ONUs Não Provisionadas';
    filePrefix = 'ParksNM_ONUs_Nao_Provisionadas';
    headers = ['OLT', 'Host', 'Interface', 'Serial', 'Modelo', 'Firmware', 'VersaoHardware', 'DetectadoEm'];
    for (const olt of olts) {
      const st = states[olt.id];
      const list = st?.summary?.unconfiguredOnus || st?.summary?.unconfigured || [];
      for (const u of list) {
        if (filterIface && u.iface !== filterIface) continue;
        rows.push([olt.name, olt.host, u.iface || '', u.serial || '', u.model || '', u.firmware || '', u.hwVersion || '', st?.summary?.collectedAt || '']);
      }
    }
  } else if (reportKind === 'drops') {
    title = 'Relatório Histórico de Quedas de ONU';
    filePrefix = 'ParksNM_Relatorio_Quedas';
    headers = ['Timestamp', 'RecuperadoEm', 'OLT', 'Host', 'Interface', 'ONU_ID', 'Serial', 'Alias', 'Motivo', 'CausaRaiz', 'DuracaoSec', 'UltimoRx_dBm'];
    const rawDrops = poller.onuTracker.getDropHistory({ olts, oltId: filterOltId, from: q.from, to: q.to, limit: 20000 });
    const dropList = Array.isArray(rawDrops) ? rawDrops : rawDrops?.items || [];
    const oltHostMap = new Map(getCombinedOlts().map((o) => [o.id, o.host || '']));
    for (const item of dropList) {
      const r = _mapDropItemToExportRow(item, oltHostMap);
      rows.push([r.droppedAt, r.recoveredAt, r.oltName, r.oltHost, r.iface, r.onuId, r.serial, r.alias, r.reason, r.rootCause, r.durationSec, r.prevRxDbm]);
    }
  } else if (reportKind === 'macs') {
    title = 'Tabela Consolidada de MACs GPON';
    filePrefix = 'ParksNM_Tabela_MACs';
    headers = ['OLT', 'Host', 'Interface', 'ONU_ID', 'Serial', 'Alias', 'MAC', 'VLAN', 'PortaETH'];
    for (const olt of olts) {
      const st = states[olt.id];
      const details = st?.ponDetails || {};
      for (const [iface, det] of Object.entries(details)) {
        if (filterIface && iface !== filterIface) continue;
        const onuMap = new Map((det?.onus || []).map((u) => [String(u.serial || u.onuIndex || u.id), u]));
        for (const m of det?.macTable || []) {
          const ref = onuMap.get(String(m.serial || m.onuId || '')) || {};
          rows.push([olt.name, olt.host, iface, m.index ?? m.onuId ?? ref.onuIndex ?? ref.id ?? '', m.serial || ref.serial || '', m.alias || ref.alias || '', m.mac || '', m.vlan ?? '', m.port ?? '']);
        }
      }
    }
  } else if (reportKind === 'executive') {
    title = 'Resumo Executivo da Rede GPON';
    filePrefix = 'ParksNM_Resumo_Executivo';
    headers = ['OLT', 'Host', 'Status', 'Ping_ms', 'PONs_Ativas', 'ONUs_Indexadas', 'ONUs_Online', 'ONUs_Offline', 'Nao_Provisionadas', 'CPU_5s', 'Temp_C'];
    for (const olt of olts) {
      const st = states[olt.id] || {};
      const sum = st.summary || {};
      const pons = sum.ponSummary || [];
      let onlineCnt = 0;
      let offlineCnt = 0;
      for (const det of Object.values(st.ponDetails || {})) {
        for (const u of det?.onus || []) {
          if (/active|online|ok|working/i.test(String(u.status || ''))) onlineCnt += 1;
          else offlineCnt += 1;
        }
      }
      rows.push([
        olt.name,
        olt.host,
        st.status || 'unknown',
        st.latencyMs ?? '',
        pons.length,
        sum.onuIndex?.length || 0,
        onlineCnt,
        offlineCnt,
        sum.unconfiguredOnus?.length || sum.unconfigured?.length || 0,
        sum.cpu?.fiveSec ?? '',
        (Array.isArray(sum.temperatures) && sum.temperatures.length > 0 ? sum.temperatures[0].tempC : sum.temperatureC) ?? ''
      ]);
    }
  } else {
    return res.status(404).json({ ok: false, message: 'Tipo de relatório desconhecido.' });
  }

  const fn = makeExportFilename(filePrefix, ext);
  if (ext === 'csv') {
    return writeCsvStream(res, fn, headers, rows);
  }

  const thead = `<tr>${headers.map((h) => `<th>${_escapeHtmlReport(h)}</th>`).join('')}</tr>`;
  const tbody = rows
    .slice(0, 5000)
    .map((r) => `<tr>${r.map((c) => `<td>${_escapeHtmlReport(c)}</td>`).join('')}</tr>`)
    .join('\n');
  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>${_escapeHtmlReport(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #0f172a; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .meta { color: #475569; font-size: 12px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  tr:nth-child(even) { background: #f8fafc; }
  @media print { .no-print { display: none; } body { margin: 8px; } }
</style></head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:center">
    <div>
      <h1>${_escapeHtmlReport(title)} — ${_escapeHtmlReport(config.cityName || 'ParksNM')}</h1>
      <div class="meta">Gerado em ${new Date().toLocaleString('pt-BR')} • ParksNM v${_escapeHtmlReport(APP_VERSION)} • ${rows.length} registro(s)</div>
    </div>
    <button class="no-print" onclick="window.print()" style="padding:8px 14px;cursor:pointer">Imprimir / PDF</button>
  </div>
  <table><thead>${thead}</thead><tbody>${tbody}</tbody></table>
</body></html>`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(html);
});

// Alarmes & Notificações (/api/alarms/*)
app.get('/api/alarms', requireOp, (req, res) => {
  const alarms = alarmManager.listAlarms(req.query || {}).map((a) => ({
    ...a,
    ts: a.createdAt,
    targetKey: a.key,
    message: a.detail ? `${a.title} — ${a.detail}` : a.title
  }));
  res.json({ ok: true, alarms, muted: alarmManager.listMuted() });
});

app.get('/api/alarms/export.csv', requireOp, (req, res) => {
  const csv = alarmManager.exportCsv(req.query || {});
  const fn = makeExportFilename('ParksNM_Alarmes', 'csv');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(csv);
});

app.post('/api/alarms/mute', requireWriteOp, (req, res) => {
  const { targetKey, minutes } = req.body || {};
  if (!targetKey) {
    return res.status(400).json({ ok: false, message: 'Informe targetKey para silenciar.' });
  }
  const mins = Number(minutes);
  const out = alarmManager.muteTarget(targetKey, Number.isFinite(mins) ? mins : 60);
  auditAction(req, {
    category: 'config_change',
    action: 'ALARM_MUTE',
    status: 'ok',
    summary: mins <= 0 ? `Silenciamento removido de ${targetKey}` : `Alarme ${targetKey} silenciado por ${mins || 60} min`
  });
  res.json(out);
});

app.post('/api/alarms/test', requireOp, async (req, res) => {
  if (!hasServerAdminPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Teste de envio restrito ao Admin ou Servidor.' });
  }
  const out = await alarmManager.sendTestNotification();
  res.json(out);
});

// Janelas de Manutenção Agendada (/api/maintenance/*)
function formatMaintenanceJobForClient(j) {
  const clean = maintenanceScheduler.sanitizeJob(j);
  return {
    ...clean,
    status: clean.status === 'pending' ? 'scheduled' : clean.status,
    type: clean.kind,
    resultSummary: clean.summary || ''
  };
}

// Biblioteca de Scripts NOC (/api/noc/scripts*)
app.get('/api/noc/scripts', requireNocOrAdmin, (_req, res) => {
  res.json({ ok: true, scripts: maintenanceScheduler.listScripts() });
});

app.post('/api/noc/scripts/preview', requireNocOrAdmin, (req, res) => {
  try {
    const out = maintenanceScheduler.previewScript(req.body || {});
    res.json(out);
  } catch (err) {
    res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/noc/scripts', requireNocOrAdmin, (req, res) => {
  try {
    const script = maintenanceScheduler.saveScript(req.body || {}, req.operator?.username || 'noc');
    auditAction(req, {
      category: 'maintenance',
      action: 'NOC_SCRIPT_SAVED',
      status: 'ok',
      summary: `Script NOC salvo: ${script.name} (${script.id})`
    });
    res.json({ ok: true, script });
  } catch (err) {
    res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/noc/scripts/:id', requireNocOrAdmin, (req, res) => {
  try {
    const script = maintenanceScheduler.saveScript(
      { ...(req.body || {}), id: req.params.id },
      req.operator?.username || 'noc'
    );
    auditAction(req, {
      category: 'maintenance',
      action: 'NOC_SCRIPT_UPDATED',
      status: 'ok',
      summary: `Script NOC atualizado: ${script.name} (${script.id})`
    });
    res.json({ ok: true, script });
  } catch (err) {
    res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/noc/scripts/:id', requireNocOrAdmin, (req, res) => {
  const out = maintenanceScheduler.deleteScript(req.params.id, req.operator?.username || 'noc');
  if (!out?.ok) return res.status(400).json(out);
  res.json(out);
});

app.get('/api/maintenance', requireOp, (_req, res) => {
  res.json({
    ok: true,
    jobs: maintenanceScheduler.listJobs().map(formatMaintenanceJobForClient),
    mutedScopes: maintenanceScheduler.listActiveMutedScopes()
  });
});

app.get('/api/maintenance/:id/report', requireNocOrAdmin, (req, res) => {
  const rep = maintenanceScheduler.getJobReport(req.params.id);
  if (!rep) return res.status(404).json({ ok: false, message: 'Manutenção não encontrada.' });
  res.json({
    ok: true,
    job: formatMaintenanceJobForClient(rep.job),
    executionLogs: rep.executionLogs,
    prePostReport: rep.prePostReport
  });
});

app.get('/api/maintenance/export.csv', requireOp, (req, res) => {
  const csv = maintenanceScheduler.exportCsv(req.query || {});
  const fn = makeExportFilename('ParksNM_Manutencoes', 'csv');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('X-Export-Filename', fn);
  res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
  res.send(csv);
});

app.post('/api/maintenance', requireNocOrAdmin, async (req, res) => {
  if (!hasNocPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Agendamento de manutenção restrito a NOC, Admin e Servidor.' });
  }
  try {
    const b = req.body || {};
    const kind = b.kind || b.type;
    const rawOltIds = Array.isArray(b.oltIds)
      ? b.oltIds.map((x) => String(x || '').trim()).filter(Boolean)
      : b.oltId
      ? [String(b.oltId).trim()]
      : [];
    const rawSerials = Array.isArray(b.serials)
      ? b.serials.map((s) => String(s || '').trim()).filter(Boolean)
      : b.serial
      ? String(b.serial)
          .split(/[\s,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const rawCommands = Array.isArray(b.commands)
      ? b.commands.map((c) => String(c || '').trim()).filter(Boolean)
      : typeof b.commandsText === 'string'
      ? b.commandsText
          .split(/\r?\n/)
          .map((c) => c.trim())
          .filter(Boolean)
      : [];
    const payload = {
      ...(b.payload && typeof b.payload === 'object' ? b.payload : {}),
      ...(b.oltId ? { oltId: b.oltId } : {}),
      ...(rawOltIds.length > 0 ? { oltIds: rawOltIds } : {}),
      ...(b.iface ? { iface: b.iface } : {}),
      ...(b.vlan ? { vlan: b.vlan } : {}),
      ...(b.alias ? { alias: b.alias } : {}),
      ...(b.serial ? { serial: b.serial } : {}),
      ...(rawSerials.length > 0 ? { serials: rawSerials } : {}),
      ...(b.catalogId ? { catalogId: String(b.catalogId).trim() } : {}),
      ...(b.scriptId ? { scriptId: String(b.scriptId).trim() } : {}),
      ...(b.variables && typeof b.variables === 'object' ? { variables: b.variables } : {}),
      ...(rawCommands.length > 0 ? { commands: rawCommands } : {}),
      ...(b.recurrence ? { recurrence: String(b.recurrence).trim().toLowerCase() } : {}),
      ...(b.muteAlerts !== undefined ? { muteAlerts: Boolean(b.muteAlerts) } : {}),
      ...(b.prePostCheck !== undefined ? { prePostCheck: Boolean(b.prePostCheck) } : {}),
      ...(b.windowMinutes !== undefined ? { windowMinutes: Number(b.windowMinutes) } : {}),
      ...(b.autoBackupBefore !== undefined ? { autoBackupBefore: Boolean(b.autoBackupBefore) } : {}),
      ...(b.saveStartup !== undefined ? { saveStartup: Boolean(b.saveStartup) } : {}),
      ...(b.allowPortBounce !== undefined ? { allowPortBounce: Boolean(b.allowPortBounce) } : {}),
      ...(b.saveConfig !== undefined ? { saveConfig: Boolean(b.saveConfig) } : {})
    };
    const runImmediately = Boolean(b.runImmediately);
    const job = maintenanceScheduler.schedule({
      kind,
      title: b.title,
      scheduledAt: runImmediately ? new Date().toISOString() : b.scheduledAt,
      payload,
      createdBy: req.operator?.username || 'operador',
      actorCreds: req.actorCreds
    });
    auditAction(req, {
      category: 'config_change',
      action: 'MAINTENANCE_CREATE',
      status: 'ok',
      summary: `Manutenção ${runImmediately ? 'executada' : 'agendada'} (${job.kind}): ${job.title}`
    });
    if (runImmediately) {
      await maintenanceScheduler.runNow(job.id, req.operator?.username || 'operador', req.actorCreds);
    }
    res.json({ ok: true, job: formatMaintenanceJobForClient(job) });
  } catch (err) {
    res.status(400).json({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/maintenance/:id/run-now', requireNocOrAdmin, async (req, res) => {
  if (!hasNocPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Execução de manutenção restrita a NOC, Admin e Servidor.' });
  }
  const out = await maintenanceScheduler.runNow(req.params.id, req.operator?.username || '', req.actorCreds);
  if (!out?.job) {
    return res.status(404).json({ ok: false, message: out?.message || 'Agendamento não encontrado.' });
  }
  res.json({ ok: Boolean(out.ok), job: formatMaintenanceJobForClient(out.job) });
});

app.post('/api/maintenance/:id/cancel', requireNocOrAdmin, (req, res) => {
  if (!hasNocPrivilege(req.operator)) {
    return res.status(403).json({ ok: false, message: 'Cancelamento de manutenção restrito a NOC, Admin e Servidor.' });
  }
  const out = maintenanceScheduler.cancel(req.params.id, req.operator?.username || '');
  if (!out?.ok || !out?.job) {
    return res.status(404).json({ ok: false, message: out?.message || 'Agendamento não encontrado ou já finalizado.' });
  }
  auditAction(req, {
    category: 'config_change',
    action: 'MAINTENANCE_CANCEL',
    status: 'ok',
    summary: `Manutenção cancelada: ${out.job.title} (${out.job.id})`
  });
  res.json({ ok: true, job: formatMaintenanceJobForClient(out.job) });
});

app.use((err, req, res, _next) => {
  if (err?.type === 'request.aborted' || err?.code === 'ECONNABORTED' || /request aborted/i.test(String(err?.message || ''))) {
    if (!res.headersSent) {
      try { res.status(499).end(); } catch {}
    }
    return;
  }
  const ev = telemetryCollector.emitBackend(
    'express',
    'UNHANDLED_ROUTE_ERROR',
    'error',
    err?.message || 'Erro interno no servidor',
    {
      method: req?.method || '',
      path: redactUrlSecrets(req?.originalUrl || req?.url || ''),
      stack: err?.stack || ''
    }
  );
  if (res.headersSent) return;
  res.status(500).json({ ok: false, error: 'Erro interno ao processar requisição.', eventId: ev?.eventId || '' });
});

// Static UI (Restrito ao aplicativo desktop via ?clientMode=...; navegadores diretos vao para /downloads)
const ALLOWED_DESKTOP_MODES = new Set([
  'client',
  'client-failover-admin',
  'auto-disabled-admin',
  'admin-active',
  'admin-failover',
  'backup',
  'server-setup',
  'server-console'
]);

function isDesktopAppRequest(req) {
  const mode = String(req.query?.clientMode || '').trim().toLowerCase();
  return ALLOWED_DESKTOP_MODES.has(mode);
}

function isWebConsoleRequest(req) {
  if (config?.webConsole?.enabled === false) return false;
  return req.path === '/web' || req.path.startsWith('/web/') || String(req.query?.clientMode || '').toLowerCase() === 'web';
}

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false }));
  app.use('/web', express.static(DIST_DIR, { index: false, redirect: false }));
  const sendNoCacheIndex = (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    return res.sendFile(path.join(DIST_DIR, 'index.html'));
  };
  app.get('/web', (req, res) => {
    if (config?.webConsole?.enabled === false) return res.redirect(302, '/downloads');
    return sendNoCacheIndex(res);
  });
  app.get('/web/*', (req, res) => {
    if (config?.webConsole?.enabled === false) return res.redirect(302, '/downloads');
    return sendNoCacheIndex(res);
  });
  app.get('/', (req, res) => {
    if (isDesktopAppRequest(req) || isWebConsoleRequest(req)) {
      return sendNoCacheIndex(res);
    }
    return res.redirect(302, '/downloads');
  });
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws') || req.path.startsWith('/downloads')) return next();
    if (isDesktopAppRequest(req) || isWebConsoleRequest(req)) {
      return sendNoCacheIndex(res);
    }
    return res.redirect(302, '/downloads');
  });
}

// WebSockets
server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const tok = url.searchParams.get('sessionToken') || '';
  const sess = operatorAuth.getSessionFromToken(tok);

  if (url.pathname === '/ws/events') {
    if (config.initialized && !sess) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    eventWss.handleUpgrade(request, socket, head, (ws) => eventWss.emit('connection', ws, request, url, sess));
  } else if (url.pathname === '/ws/ssh') {
    sshWss.handleUpgrade(request, socket, head, (ws) => sshWss.emit('connection', ws, request, url));
  } else {
    socket.destroy();
  }
});

eventWss.on('connection', (ws, req, url, sess) => {
  ws._parksnm = {
    sessionToken: url?.searchParams?.get('sessionToken') || '',
    nodeId: String(url?.searchParams?.get('nodeId') || sess?.nodeId || '').trim(),
    clientIp: extractClientIp(req),
    operatorUser: sess?.username || ''
  };
  try {
    ws.send(
      JSON.stringify({
        type: 'snapshot',
        seq: ++wsEventSeq,
        snapshotSeq,
        serverTs: new Date().toISOString(),
        data: poller.getSnapshot(),
        outageRadar: outageCorrelator.getRadar({ olts: getCombinedOlts(), maintenanceScheduler }),
        serverHealth: getInternalServerHealth()
      })
    );
  } catch {}
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw || '{}'));
      if (msg?.type === 'ping') {
        ws.send(
          JSON.stringify({
            type: 'pong',
            clientTs: Number(msg.clientTs) || Date.now(),
            serverTs: Date.now(),
            seq: wsEventSeq,
            snapshotSeq
          })
        );
      } else if (msg?.type === 'resync') {
        ws.send(
          JSON.stringify({
            type: 'snapshot',
            seq: ++wsEventSeq,
            snapshotSeq,
            serverTs: new Date().toISOString(),
            data: poller.getSnapshot(),
            outageRadar: outageCorrelator.getRadar({ olts: getCombinedOlts(), maintenanceScheduler }),
            serverHealth: getInternalServerHealth()
          })
        );
      }
    } catch {}
  });
});

const _wsHeartbeatTimer = setInterval(() => {
  if (eventWss.clients.size === 0) return;
  broadcastEvent({
    type: 'heartbeat',
    snapshotSeq,
    serverHealth: getInternalServerHealth()
  });
}, 15000);
if (typeof _wsHeartbeatTimer.unref === 'function') _wsHeartbeatTimer.unref();

const MAX_CLIENT_SSH_TABS = Math.max(1, parseInt(process.env.PARKSNM_MAX_CLIENT_SSH_TABS || '2', 10) || 2);
const MAX_OLT_SSH_SESSIONS = Math.max(2, parseInt(process.env.PARKSNM_MAX_OLT_SSH_SESSIONS || '4', 10) || 4);

function closeSshConnSafe(conn, delayMs = 450) {
  if (!conn) return;
  try {
    conn.end();
  } catch {}
  const t = setTimeout(() => {
    try {
      conn.destroy();
    } catch {}
  }, Math.max(50, delayMs));
  if (typeof t.unref === 'function') t.unref();
}

sshWss.on('connection', async (ws, req, url) => {
  const tok = url.searchParams.get('sessionToken') || '';
  const opSess = operatorAuth.getSessionFromToken(tok);
  if (!opSess) {
    ws.send(
      JSON.stringify({
        type: 'auth_required',
        data: '\r\n\x1b[31m[ParksNM] Sessão expirada ou não autenticada. Faça login SSH pessoal no aplicativo.\x1b[0m\r\n'
      })
    );
    return ws.close(4001, 'Sessao invalida');
  }

  const clientIp = extractClientIp(req) || opSess.clientIp;
  const reqNodeId = String(url.searchParams.get('nodeId') || '').trim().slice(0, 80);
  if (
    !isPrivilegedRole(opSess.originRole) &&
    !hasServerAdminPrivilege(opSess) &&
    opSess.nodeId &&
    reqNodeId &&
    reqNodeId !== opSess.nodeId
  ) {
    telemetryCollector.emitBackend('ssh', 'SSH_NODE_MISMATCH_BLOCKED', 'warn', 'Tentativa de abertura /ws/ssh com nodeId divergente bloqueada.', {
      operatorUser: opSess.username,
      clientIp,
      sessionNodeId: opSess.nodeId,
      requestedNodeId: reqNodeId
    });
    ws.send(JSON.stringify({ type: 'error', data: '\r\n\x1b[31m[ParksNM] Sessão pertence a outra estação Client.\x1b[0m\r\n' }));
    return ws.close(4001, 'Node mismatch');
  }

  const opProfile = operatorAuth.resolveOperatorProfile(opSess.username, opSess.originRole);
  if (opProfile !== 'admin' && opProfile !== 'noc') {
    telemetryCollector.emitBackend('ssh', 'SSH_READONLY_PROFILE_BLOCKED', 'warn', `Terminal SSH bloqueado para perfil restrito (${opSess.username}: ${opProfile}).`, {
      operatorUser: opSess.username,
      clientIp,
      profile: opProfile
    });
    auditLogger?.record?.({
      category: 'security',
      action: 'RBAC_DENIED',
      status: 'denied',
      actorUser: opSess.username,
      actorProfile: opProfile,
      originRole: opSess.originRole,
      clientIp,
      summary: `Terminal SSH bloqueado para perfil ${opProfile} (${opSess.username})`,
      detail: 'Exige perfil NOC ou Admin'
    });
    ws.send(JSON.stringify({ type: 'error', data: '\r\n\x1b[31m[ParksNM] Seu perfil de acesso (Comum) não possui permissão para terminal SSH interativo. Solicite perfil NOC ou Admin.\x1b[0m\r\n' }));
    return ws.close(4003, 'Perfil restrito');
  }

  if (!isPrivilegedRole(opSess.originRole) && opProfile !== 'admin') {
    const curOpen = Array.from(activeSshSessions).filter(
      (s) => s.sessionToken === tok || (opSess.nodeId && s.nodeId === opSess.nodeId)
    ).length;
    if (curOpen >= MAX_CLIENT_SSH_TABS) {
      telemetryCollector.emitBackend('ssh', 'SSH_CLIENT_LIMIT_BLOCKED', 'warn', `Limite de ${MAX_CLIENT_SSH_TABS} terminais SSH simultâneos atingido na estação Client.`, {
        operatorUser: opSess.username,
        clientIp,
        nodeId: opSess.nodeId || reqNodeId,
        openTabs: curOpen
      });
      ws.send(
        JSON.stringify({
          type: 'error',
          data: `\r\n\x1b[31m[ParksNM] Limite de ${MAX_CLIENT_SSH_TABS} terminais SSH simultâneos atingido para estação Client. Feche outra aba antes de abrir uma nova.\x1b[0m\r\n`
        })
      );
      return ws.close(4008, 'Limite de terminais simultaneos atingido');
    }
  }
  const oltId = url.searchParams.get('oltId');
  const sshHostId = url.searchParams.get('sshHostId');
  const directHost = url.searchParams.get('host');
  const directPort = parseInt(url.searchParams.get('port') || '22', 10) || 22;
  const directName = url.searchParams.get('name') || directHost || 'SSH Host';

  let target = null;
  let targetOltId = '';
  let username = '';
  let password = '';

  if (oltId) {
    const olt = getCombinedOlts().find((o) => o.id === oltId);
    if (olt) {
      targetOltId = olt.id;
      target = { name: olt.name, host: olt.host, port: olt.port };
      // OLT terminal SEMPRE usa credencial SSH pessoal autenticada do operador
      username = opSess.username;
      password = opSess.password;
    }
  } else if (sshHostId) {
    const saved = (config.sshHosts || []).find((h) => h.id === sshHostId);
    if (saved) {
      const matchedOlt = getCombinedOlts().find((o) => o.host.toLowerCase() === String(saved.host || '').trim().toLowerCase());
      targetOltId = matchedOlt?.id || '';
      target = { name: saved.name, host: saved.host, port: saved.port || 22 };
      if (matchedOlt) {
        username = opSess.username;
        password = opSess.password;
      } else {
        username = url.searchParams.get('user') || saved.username || opSess.username;
        password =
          url.searchParams.get('pass') ||
          (isVaultUnlocked() ? decryptSecret(saved.password || '', vaultKeySession) : '') ||
          opSess.password;
      }
    }
  } else if (directHost) {
    const cleanHost = directHost.trim();
    const matchedOlt = getCombinedOlts().find((o) => o.host.toLowerCase() === cleanHost.toLowerCase());
    targetOltId = matchedOlt?.id || '';
    target = { name: matchedOlt?.name || directName, host: cleanHost, port: matchedOlt?.port || directPort };
    if (matchedOlt) {
      username = opSess.username;
      password = opSess.password;
    } else {
      username = url.searchParams.get('user') || opSess.username;
      password = url.searchParams.get('pass') || opSess.password;
    }
  }

  if (!target || !target.host) {
    ws.send(JSON.stringify({ type: 'error', data: '\r\n\x1b[31m[ParksNM] Host SSH não encontrado.\x1b[0m\r\n' }));
    return ws.close();
  }

  if (!username || !password) {
    ws.send(
      JSON.stringify({
        type: 'need_auth',
        data: `\r\n\x1b[33m[ParksNM] Informe usuário e senha SSH para conectar em ${target.name} (${target.host}:${target.port}).\x1b[0m\r\n`
      })
    );
    return;
  }

  const recordSshAudit = (fields) => {
    auditLogger.record({
      category: 'ssh_terminal',
      actorUser: opSess.username,
      sshAccountUsed: username,
      clientIp,
      workstationHost: opSess.workstationHost,
      workstationUser: opSess.workstationUser,
      originRole: opSess.originRole,
      oltId: targetOltId,
      oltName: target.name,
      oltHost: target.host,
      ...fields
    });
  };

  if (targetOltId) {
    const oltOpenCount = Array.from(activeSshSessions).filter((s) => s.oltId === targetOltId).length;
    if (oltOpenCount >= MAX_OLT_SSH_SESSIONS) {
      telemetryCollector.emitBackend(
        'ssh',
        'SSH_OLT_VTY_GUARD_BLOCKED',
        'warn',
        `Limite de proteção VTY (${MAX_OLT_SSH_SESSIONS} terminais simultâneos) atingido em ${target.name}.`,
        { operatorUser: opSess.username, oltId: targetOltId, oltName: target.name, openCount: oltOpenCount }
      );
      ws.send(
        JSON.stringify({
          type: 'error',
          data: `\r\n\x1b[31m[ParksNM] Proteção de linhas VTY: já existem ${oltOpenCount} terminais interativos abertos em ${target.name}. Feche um terminal ocioso para preservar as consultas de diagnóstico.\x1b[0m\r\n`
        })
      );
      return ws.close(4008, 'Limite VTY da OLT atingido');
    }
  }

  const conn = new SshClient();
  const connNodeId = String(url.searchParams.get('nodeId') || opSess.nodeId || '').trim();
  const openedAtIso = new Date().toISOString();
  const openedAtMs = Date.now();
  let disconnectAudited = false;
  const sessionEntry = {
    id: crypto.randomUUID(),
    ws,
    conn,
    sessionToken: tok,
    nodeId: connNodeId,
    clientIp,
    operatorUser: opSess.username,
    workstationHost: opSess.workstationHost || '',
    workstationUser: opSess.workstationUser || '',
    originRole: opSess.originRole || 'client',
    oltId: targetOltId || '',
    oltName: target.name || '',
    oltHost: target.host || '',
    oltPort: target.port || 22,
    sshAccountUsed: username,
    openedAt: openedAtIso
  };
  activeSshSessions.add(sessionEntry);
  let streamRef = null;
  let lineBuf = '';
  const sessionGuardTimer = setInterval(() => {
    const alive = operatorAuth.getSessionFromToken(tok);
    if (!alive) {
      clearInterval(sessionGuardTimer);
      try {
        if (ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: 'output',
              data: '\r\n\x1b[33m[ParksNM] Sessão expirada ou encerrada — conexão SSH finalizada.\x1b[0m\r\n'
            })
          );
          ws.close(4001, 'Sessao encerrada');
        }
      } catch {}
      closeSshConnSafe(conn);
    }
  }, 20000);
  if (typeof sessionGuardTimer.unref === 'function') sessionGuardTimer.unref();

  ws.send(
    JSON.stringify({
      type: 'status',
      state: 'connecting',
      data: `\x1b[37m[ParksNM] Conectando em ${target.name} (${target.host}:${target.port}) como ${username} (operador: ${opSess.username})...\x1b[0m\r\n`
    })
  );

  conn.on('ready', () => {
    ws.send(
      JSON.stringify({
        type: 'status',
        state: 'connected',
        data: `\x1b[32m[ParksNM] Sessão SSH2 autenticada como ${username} (${target.host}). Auditoria e proteção ativas.\x1b[0m\r\n`
      })
    );
    poller.addTaskLog('ok', target.name, target.host, `[${opSess.username}] Terminal SSH conectado (${username})`);
    recordSshAudit({
      action: 'SSH_CONNECT',
      status: 'ok',
      summary: `Sessão SSH aberta em ${target.name} (${target.host})`
    });

    conn.shell({ term: 'xterm-256color', cols: 120, rows: 32 }, (err, stream) => {
      if (err) {
        ws.send(JSON.stringify({ type: 'error', data: `\r\n\x1b[31m[Erro Shell] ${err.message}\x1b[0m\r\n` }));
        closeSshConnSafe(conn);
        if (ws.readyState === 1) ws.close();
        return;
      }
      streamRef = stream;

      stream.on('data', (chunk) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'output', data: chunk.toString('utf8') }));
        }
      });

      stream.on('close', () => {
        if (ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: 'status',
              state: 'closed',
              data: '\r\n\x1b[33m[ParksNM] Sessão encerrada.\x1b[0m\r\n'
            })
          );
          ws.close();
        }
        closeSshConnSafe(conn);
      });
    });
  });

  conn.on('error', (err) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'error', data: `\r\n\x1b[31m[Erro SSH] ${err.message}\x1b[0m\r\n` }));
    }
    poller.addTaskLog('error', target.name, target.host, `[${opSess.username}] Erro SSH: ${err.message}`);
    recordSshAudit({
      action: 'SSH_ERROR',
      status: 'error',
      summary: `Erro na sessão SSH em ${target.name}`,
      detail: err.message
    });
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'input' && streamRef) {
        const input = String(msg.data || '');

        if (msg.isPaste) {
          const hadPartial = lineBuf.length > 0;
          const normalized = input.replace(/\r\n|\n/g, '\r');
          const pasteLines = normalized.split('\r');
          const combinedFirst = pasteLines.length > 0 ? lineBuf + pasteLines[0] : '';
          const blocked = pasteLines.find((l) => isBlockedCommand(l)) || (isBlockedCommand(combinedFirst) ? combinedFirst : null);
          if (blocked) {
            lineBuf = '';
            if (hadPartial && isBlockedCommand(combinedFirst)) {
              streamRef.write('\x15');
            }
            ws.send(
              JSON.stringify({
                type: 'output',
                data: `\r\n\x1b[31m[ParksNM Segurança] Colagem bloqueada ("${blocked.trim()}"). Comandos como reload/reboot/reset/erase/shutdown são proibidos.\x1b[0m\r\n`
              })
            );
            poller.addTaskLog('error', target.name, target.host, `[${opSess.username}] Colagem bloqueada no terminal: ${blocked.trim()}`);
            recordSshAudit({
              action: 'SSH_BLOCKED',
              status: 'blocked',
              summary: `Colagem bloqueada no terminal em ${target.name}`,
              commands: [blocked.trim()]
            });
            return;
          }
          const completedCmds = [];
          const hasTrailingEnter = normalized.endsWith('\r');
          for (let idx = 0; idx < pasteLines.length; idx += 1) {
            const seg = idx === 0 ? combinedFirst : pasteLines[idx];
            if (idx < pasteLines.length - 1 || hasTrailingEnter) {
              const clean = seg.trim();
              if (clean) completedCmds.push(clean);
            }
          }
          if (completedCmds.length > 0) {
            recordSshAudit({
              action: 'SSH_CMD',
              status: 'ok',
              summary: `Colagem executada no terminal (${completedCmds.length} linha(s)) em ${target.name}`,
              commands: completedCmds
            });
          }
          if (hasTrailingEnter) {
            lineBuf = '';
          } else {
            lineBuf = pasteLines.length === 1 ? combinedFirst : pasteLines[pasteLines.length - 1] || '';
          }
          streamRef.write(normalized);
          return;
        }

        if (input.includes('\r') || input.includes('\n')) {
          const lines = (lineBuf + input).split(/\r?\n|\r/);
          const blocked = lines.find((l) => isBlockedCommand(l));
          if (blocked) {
            lineBuf = '';
            streamRef.write('\x15\r');
            ws.send(
              JSON.stringify({
                type: 'output',
                data: `\r\n\x1b[31m[ParksNM Segurança] Comando bloqueado ("${blocked.trim()}"). Comandos como reload/reboot/reset/erase são proibidos.\x1b[0m\r\n`
              })
            );
            poller.addTaskLog('error', target.name, target.host, `[${opSess.username}] Comando bloqueado no terminal: ${blocked.trim()}`);
            recordSshAudit({
              action: 'SSH_BLOCKED',
              status: 'blocked',
              summary: `Comando bloqueado no terminal em ${target.name}`,
              commands: [blocked.trim()]
            });
            return;
          }
          const execCmds = lines.map((l) => l.trim()).filter(Boolean);
          if (execCmds.length > 0) {
            recordSshAudit({
              action: 'SSH_CMD',
              status: 'ok',
              summary: `Terminal SSH (${target.name}): ${execCmds[0]}`,
              commands: execCmds
            });
          }
          lineBuf = '';
        } else if (input === '\x7f' || input === '\b') {
          lineBuf = lineBuf.slice(0, -1);
        } else if (input === '\x03' || input === '\x15') {
          lineBuf = '';
        } else if (!input.startsWith('\x1b')) {
          lineBuf += input;
        }

        streamRef.write(input);
      } else if (msg.type === 'resize' && streamRef) {
        streamRef.setWindow(msg.rows || 32, msg.cols || 120, 0, 0);
      }
    } catch {}
  });

  const finalizeSshCleanup = (closeConn = false) => {
    clearInterval(sessionGuardTimer);
    activeSshSessions.delete(sessionEntry);
    if (!disconnectAudited) {
      disconnectAudited = true;
      recordSshAudit({
        action: 'SSH_DISCONNECT',
        status: 'ok',
        durationMs: Math.max(0, Date.now() - openedAtMs),
        summary: `Sessão SSH encerrada em ${target.name} (${target.host})`
      });
    }
    if (closeConn) {
      closeSshConnSafe(conn);
    }
  };

  ws.on('close', () => finalizeSshCleanup(true));
  conn.on('end', () => finalizeSshCleanup(false));
  conn.on('close', () => finalizeSshCleanup(false));

  if (targetOltId && poller?.sshPool) {
    try {
      await poller.sshPool.closeOltAndWait(targetOltId, 500);
    } catch {}
  }

  conn.connect({
    host: target.host,
    port: target.port,
    username,
    password,
    readyTimeout: 15000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3,
    algorithms: PARKS_SSH_ALGORITHMS
  });
});

poller.start();

let discoverySock = null;
let serverBeaconTimer = null;
let adminServerWatchTimer = null;

function probePrimaryServerHttp(baseUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean || !/^https?:\/\//i.test(clean)) return resolve(null);
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const isHttps = clean.toLowerCase().startsWith('https://');
      const clientMod = isHttps ? https : http;
      const clusterTok = String(config?.releaseRepo?.clusterUpdateToken || '').trim();
      const reqOpts = {
        timeout: timeoutMs,
        headers: clusterTok ? { 'X-ParksNM-Cluster-Token': clusterTok } : {}
      };
      if (isHttps && (process.env.UNM_TLS_INSECURE === '1' || config?.network?.tlsAutoSelfSigned)) {
        reqOpts.rejectUnauthorized = false;
      }
      const req = clientMod.get(`${clean}/api/health`, reqOpts, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return done(null);
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          raw += c;
          if (raw.length > 32768) res.destroy();
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.ok && parsed.role === 'server' && parsed.instanceId !== INSTANCE_ID) {
              return done({ url: clean, info: parsed });
            }
          } catch {}
          done(null);
        });
      });
      req.on('timeout', () => {
        try {
          req.destroy();
        } catch {}
        done(null);
      });
      req.on('error', () => done(null));
    } catch {
      done(null);
    }
  });
}

const PRIMARY_SERVER_PROBE_MS = Math.max(400, Number(process.env.UNM_PRIMARY_PROBE_MS || 15000));

async function checkPrimaryServerForAdmin() {
  if (ROLE !== 'admin') return;
  const cand = detectedPrimaryServerUrl || String(config.cluster?.primaryServerUrl || '').trim();
  if (!cand) {
    if (detectedPrimaryServerUrl && Date.now() - detectedPrimaryServerTs > Math.max(3000, PRIMARY_SERVER_PROBE_MS + 5000)) {
      detectedPrimaryServerUrl = '';
    }
    return;
  }
  const hit = await probePrimaryServerHttp(cand, Math.min(1500, PRIMARY_SERVER_PROBE_MS));
  if (hit) {
    detectedPrimaryServerUrl = hit.url;
    detectedPrimaryServerTs = Date.now();
  } else if (Date.now() - detectedPrimaryServerTs > PRIMARY_SERVER_PROBE_MS + 1000) {
    detectedPrimaryServerUrl = '';
  }
}

function buildDiscoveryPacket() {
  const magic = ROLE === 'server' ? SERVER_BEACON_MAGIC : ADMIN_ANNOUNCE_MAGIC;
  return Buffer.from(
    JSON.stringify({
      app: 'ParksNM',
      magic,
      role: ROLE,
      tier: TIER,
      servingLan: SERVING_LAN,
      instanceId: INSTANCE_ID,
      version: APP_VERSION,
      port: PORT,
      tls: SERVER_TLS_ACTIVE,
      ips: getLocalIpv4List()
    }),
    'utf8'
  );
}

function emitExclusiveServerBeacon() {
  if (!discoverySock || ROLE !== 'server' || !SERVING_LAN) return;
  try {
    const packet = buildDiscoveryPacket();
    const targets = new Set(['255.255.255.255']);
    for (const ip of getLocalIpv4List()) {
      const parts = String(ip || '').split('.');
      if (parts.length === 4) {
        targets.add(`${parts[0]}.${parts[1]}.${parts[2]}.255`);
      }
    }
    for (const addr of targets) {
      try {
        discoverySock.send(packet, DISCOVERY_PORT, addr, () => {});
      } catch {}
    }
  } catch {}
}

if (SERVING_LAN && !DISCOVERY_DISABLED) {
  try {
    discoverySock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    discoverySock.on('error', () => {});
    discoverySock.on('message', (msg, rinfo) => {
      const txt = String(msg || '').trim();
      if (txt === 'PARKSNM_DISCOVER_V1') {
        const payload = buildDiscoveryPacket();
        discoverySock.send(payload, rinfo.port, rinfo.address, () => {});
        return;
      }
      if (ROLE === 'admin' && txt.startsWith('{')) {
        try {
          const parsed = JSON.parse(txt);
          if (
            parsed?.app === 'ParksNM' &&
            parsed.magic === SERVER_BEACON_MAGIC &&
            parsed.role === 'server' &&
            parsed.instanceId !== INSTANCE_ID
          ) {
            const srvPort = parseInt(parsed.port || '18200', 10) || 18200;
            const srcIp =
              rinfo?.address && rinfo.address !== '0.0.0.0'
                ? rinfo.address
                : parsed.ips?.[0] || '';
            if (srcIp) {
              void probePrimaryServerHttp(`http://${srcIp}:${srvPort}`, 1200).then((hit) => {
                if (hit) {
                  detectedPrimaryServerUrl = hit.url;
                  detectedPrimaryServerTs = Date.now();
                }
              });
            }
          }
        } catch {}
      }
    });
    discoverySock.bind(DISCOVERY_PORT, '0.0.0.0', () => {
      if (ROLE === 'server') {
        try {
          discoverySock.setBroadcast(true);
        } catch {}
        const initTimer = setTimeout(emitExclusiveServerBeacon, 800);
        if (typeof initTimer.unref === 'function') initTimer.unref();
        serverBeaconTimer = setInterval(emitExclusiveServerBeacon, 4000);
        if (typeof serverBeaconTimer.unref === 'function') serverBeaconTimer.unref();
      }
    });
  } catch {}
}

if (ROLE === 'admin') {
  const initAdminWatch = setTimeout(() => void checkPrimaryServerForAdmin(), Math.min(1000, Math.floor(PRIMARY_SERVER_PROBE_MS / 2)));
  if (typeof initAdminWatch.unref === 'function') initAdminWatch.unref();
  adminServerWatchTimer = setInterval(() => void checkPrimaryServerForAdmin(), PRIMARY_SERVER_PROBE_MS);
  if (typeof adminServerWatchTimer.unref === 'function') adminServerWatchTimer.unref();
}

server.on('error', (err) => {
  telemetryCollector.recordSyncCrash(err, 'httpServerError');
  console.error(`PARKSNM_SERVER_ERROR ${err?.code || ''} ${err?.message || err}`);
  process.exit(1);
});

server.listen(PORT, BIND_HOST, () => {
  const sqliteReq = getNodeSqliteRequirementStatus();
  let storageInfo = { engine: 'json-fallback', available: false };
  try {
    storageInfo = getSqliteStore(DATA_DIR).getStats();
  } catch {}
  if (process.env.UNM_REQUIRE_SQLITE === '1' && !storageInfo.available) {
    console.error(
      `[ParksNM][FATAL] UNM_REQUIRE_SQLITE=1 ativo, mas node:sqlite/SQLite WAL indisponível (Node ${sqliteReq.nodeVersion}; engine=${storageInfo.engine}). Abortando.`
    );
    process.exit(1);
  }
  if (!storageInfo.available) {
    telemetryCollector.emitBackend(
      'storage',
      'SQLITE_FALLBACK_ACTIVE',
      'error',
      `Armazenamento em fallback JSON (Node ${sqliteReq.nodeVersion}; node:sqlite requer >= 22.13)`,
      { nodeVersion: sqliteReq.nodeVersion, engine: storageInfo.engine }
    );
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      CTL_AUTH_FILE,
      JSON.stringify({
        token: CTL_TOKEN,
        port: PORT,
        host: '127.0.0.1',
        tls: SERVER_TLS_ACTIVE,
        pid: process.pid,
        role: ROLE,
        dataDir: DATA_DIR,
        startedAt: new Date().toISOString()
      }),
      { encoding: 'utf8', mode: 0o600 }
    );
    if (process.platform !== 'win32') fs.chmodSync(CTL_AUTH_FILE, 0o600);
  } catch {}
  maintenanceScheduler.start();
  if (ROLE !== 'backup') {
    try {
      voalleSyncWorker?.start?.();
    } catch {}
    try {
      hubSyncWorker?.start?.();
    } catch {}
    try {
      networkAnalyzer.start();
    } catch {}
    try {
      outageCorrelator.startRecheckLoop((oltId, iface) => {
        const olt = getCombinedOlts().find((o) => o.id === oltId);
        if (olt) return poller.collectPonPort(olt, iface, { silent: true, force: true });
      });
    } catch {}
  }
  const listenScheme = SERVER_TLS_ACTIVE ? 'https' : 'http';
  telemetryCollector.emitBackend('backend', 'SERVER_LISTENING', 'info', `Backend ${ROLE} escutando em ${listenScheme}://${BIND_HOST}:${PORT}`, {
    port: PORT,
    bindHost: BIND_HOST,
    tls: SERVER_TLS_ACTIVE,
    tier: TIER,
    buildId: APP_BUILD_ID,
    storage: storageInfo.engine
  });
  telemetryCollector.emitBackend('boot', 'SERVER_BOOT_READY', 'info', `Backend ${ROLE} v${APP_VERSION} pronto (${storageInfo.engine})`, {
    version: APP_VERSION,
    buildId: APP_BUILD_ID,
    role: ROLE,
    tier: TIER,
    tls: SERVER_TLS_ACTIVE,
    storage: storageInfo.engine,
    oltsCount: getCombinedOlts().length
  });
  console.log(`PARKSNM_BACKEND_READY ${listenScheme}://${BIND_HOST}:${PORT} role=${ROLE} tier=${TIER} tls=${SERVER_TLS_ACTIVE}`);
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (serverBeaconTimer) {
    clearInterval(serverBeaconTimer);
    serverBeaconTimer = null;
  }
  if (adminServerWatchTimer) {
    clearInterval(adminServerWatchTimer);
    adminServerWatchTimer = null;
  }
  try {
    maintenanceScheduler.stop();
  } catch {}
  try {
    voalleSyncWorker?.stop?.();
  } catch {}
  try {
    hubSyncWorker?.stop?.();
  } catch {}
  for (const clientRes of sseClients) {
    try {
      clientRes.end();
    } catch {}
  }
  sseClients.clear();
  try {
    networkAnalyzer.stop();
  } catch {}
  try {
    outageCorrelator.stopRecheckLoop?.();
  } catch {}
  try {
    operatorAuth.flushSessionsToDisk();
  } catch {}
  try {
    discoverySock?.close();
  } catch {}
  try {
    auditLogger.stopCleanupTimer();
  } catch {}
  poller.stop();
  try {
    if (fs.existsSync(CTL_AUTH_FILE)) fs.unlinkSync(CTL_AUTH_FILE);
  } catch {}
  try {
    server.close(() => process.exit(0));
  } catch {}
  setTimeout(() => process.exit(0), 600).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (process.platform !== 'win32') {
  process.on('SIGHUP', () => {
    try {
      config = loadConfig();
      tryAutoUnlock();
      refreshMirroredPassiveCreds();
      poller.start();
      broadcastInventory();
    } catch {}
  });
}
process.on('beforeExit', () => {
  try {
    operatorAuth.flushSessionsToDisk();
  } catch {}
});
