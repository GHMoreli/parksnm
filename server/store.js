const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const DATA_DIR = process.env.UNM_DATA_DIR || path.join(__dirname, '..', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const LAYOUT_FILE = path.join(DATA_DIR, 'layout.json');

let corporateDefaults = { isCorporateBuild: false, seedOlts: [] };
try {
  corporateDefaults = require('./corporateDefaults') || corporateDefaults;
} catch {}

const USE_CORPORATE_DEFAULTS =
  Boolean(corporateDefaults?.isCorporateBuild) &&
  process.env.UNM_BARE_DEFAULTS !== '1' &&
  process.env.UNM_STRICT_CONFIGURED_URLS !== '1';

const SEED_OLTS = USE_CORPORATE_DEFAULTS && Array.isArray(corporateDefaults.seedOlts)
  ? structuredClone(corporateDefaults.seedOlts)
  : [];

const DEFAULT_PRESETS = [
  {
    id: 'voalle_70',
    voalleId: 70,
    label: 'Parks 100 - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink 100', 'Fiberlink 1100 (Bridge recomendado)', 'F601 / VSOL / MONU'],
    summaryHint: 'Bridge padrão VLAN 30 — recomendado para Parks 100 e Parks 1100 em Bridge (dispensa IP de gerência)'
  },
  {
    id: 'voalle_71',
    voalleId: 71,
    label: 'Parks 101 - Bridge',
    flowProfile: 'router_vlan30_onu_101',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['FiberLink101', 'FiberLink101V1.0', 'Fiberlink101(Rev2)'],
    summaryHint: 'Parks 101 em Bridge (router_vlan30_onu_101 + vlan _30 na UNI 1)'
  },
  {
    id: 'voalle_89',
    voalleId: 89,
    label: 'Parks 101 - Router OLT',
    flowProfile: 'router_vlan30_onu_101',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router',
    compatibleModels: ['FiberLink101', 'FiberLink101V1.0', 'Fiberlink101(Rev2)'],
    summaryHint: 'Parks 101 roteada pela OLT sem VLAN translation na UNI'
  },
  {
    id: 'voalle_92',
    voalleId: 92,
    label: 'Parks 102 - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30_novo',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink102'],
    summaryHint: 'Parks 102 em Bridge com VLAN translation _30_novo'
  },
  {
    id: 'voalle_72',
    voalleId: 72,
    label: 'Parks 1100 - Bridge OLT',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink 1100 (RGW)', 'Fiberlink 1100B (SFU)'],
    requiresMgmtIp: true,
    defaultMask: '20',
    defaultGw: '10.1.0.5',
    summaryHint: 'Bridge na OLT + IP de gerência /20 (use quando precisar acessar a 1100 via SSH para rodar #73)'
  },
  {
    id: 'voalle_87',
    voalleId: 87,
    label: 'Parks 1100 - Router OLT',
    flowProfile: 'router_vlan30',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    requiresMgmtIp: true,
    defaultMask: '20',
    defaultGw: '10.1.0.5',
    summaryHint: 'Router VLAN 30 + IP de gerência /20 para configurar PPPoE via SSH (#88)'
  },
  {
    id: 'voalle_118',
    voalleId: 118,
    label: 'Parks ONU FIBERHOME - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['AN5506-01-A', 'AN5506-02-B', 'AN5506-04-FA', 'HG6145*', 'HG6143D'],
    summaryHint: 'ONU Fiberhome em Bridge na OLT Parks (Bridge + _30)'
  },
  {
    id: 'voalle_110',
    voalleId: 110,
    label: 'Parks ONU HUAWEI - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge Huawei',
    compatibleModels: ['HG8010H', 'HG8310M', 'EG8010H (Bridge)', 'Huawei em Bridge'],
    summaryHint: 'ONU Huawei em modo Bridge na OLT Parks (Bridge + VLAN _30 — recomendado para HG8010H / HG8310M / EG8010H)'
  },
  {
    id: 'voalle_119',
    voalleId: 119,
    label: 'Onu Huawei Telefonia - Bridge OLT',
    flowProfile: 'router_dados_voip',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router Huawei (EG)',
    compatibleModels: ['EG8041X6-10', 'EG8041X7-10', 'EG8145X6-10', 'EG8145V5', 'HG8145 / HG8245'],
    summaryHint: 'ONU Huawei Router (linha EG: EG8041X6-10, EG8041X7-10, EG8145X6-10) — flow router_dados_voip na OLT'
  },
  {
    id: 'voalle_100',
    voalleId: 100,
    label: 'ONU Geral Telefonia - Bridge OLT',
    flowProfile: 'bridge_dados_voip',
    vlanProfile: '_30_voip',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge + VoIP',
    compatibleModels: ['Geral / Multi-marca (VoIP)'],
    summaryHint: 'Bridge Dados + VoIP multi-marca (bridge_dados_voip + _30_voip)'
  },
  {
    id: 'voalle_101',
    voalleId: 101,
    label: 'ONU Geral Telefonia - Router OLT',
    flowProfile: 'router_dados_voip',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router + VoIP',
    compatibleModels: ['Huawei Router (Linha EG)', 'Fiberlink 2101 (RGW)', 'Geral / Multi-marca (Router + VoIP)'],
    summaryHint: 'Router Dados + VoIP (flow router_dados_voip — compatível com Huawei Router linha EG e Parks 2101)'
  }
];

const LEGACY_PRESET_IDS = new Set([
  'bridge_30',
  'bridge_30_novo',
  'router_dv',
  'router_30_101',
  'router_30_sem_vlan',
  'bridge_dv',
  'router_vlan30'
]);

function normalizePreset(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label || '').trim();
  const idRaw = String(raw.id || '').trim();
  const safeId =
    idRaw ||
    `custom_${label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'preset'}_${idx + 1}`;
  const voalleNum = Number(raw.voalleId);
  const compat = Array.isArray(raw.compatibleModels)
    ? raw.compatibleModels.map((m) => String(m || '').trim()).filter(Boolean)
    : typeof raw.compatibleModels === 'string'
    ? raw.compatibleModels
        .split(/[\n,;]+/)
        .map((m) => m.trim())
        .filter(Boolean)
    : [];
  const out = {
    id: safeId,
    ...(Number.isFinite(voalleNum) && voalleNum > 0 ? { voalleId: Math.trunc(voalleNum) } : {}),
    label: label || safeId,
    flowProfile: String(raw.flowProfile || '').trim(),
    vlanProfile: String(raw.vlanProfile || '').trim(),
    uniPort: String(raw.uniPort ?? '1').trim() || '1',
    ethernetProfile: String(raw.ethernetProfile || 'auto-on').trim() || 'auto-on',
    modeTag: String(raw.modeTag || '').trim(),
    compatibleModels: Array.from(new Set(compat))
  };
  if (raw.requiresMgmtIp) out.requiresMgmtIp = true;
  if (raw.defaultMask !== undefined && String(raw.defaultMask).trim()) {
    out.defaultMask = String(raw.defaultMask).trim();
  }
  if (raw.defaultGw !== undefined && String(raw.defaultGw).trim()) {
    out.defaultGw = String(raw.defaultGw).trim();
  }
  if (raw.summaryHint !== undefined && String(raw.summaryHint).trim()) {
    out.summaryHint = String(raw.summaryHint).trim();
  }
  return out;
}

function mergeCatalogPresets(savedPresets, presetsCustomized = false) {
  if (presetsCustomized && Array.isArray(savedPresets)) {
    return savedPresets.map((p, idx) => normalizePreset(p, idx)).filter(Boolean);
  }
  if (!Array.isArray(savedPresets) || savedPresets.length === 0) {
    return structuredClone(DEFAULT_PRESETS);
  }
  const savedById = new Map();
  const extras = [];
  const catalogIds = new Set(DEFAULT_PRESETS.map((p) => p.id));
  for (let i = 0; i < savedPresets.length; i += 1) {
    const norm = normalizePreset(savedPresets[i], i);
    if (!norm || LEGACY_PRESET_IDS.has(norm.id)) continue;
    if (catalogIds.has(norm.id)) {
      savedById.set(norm.id, norm);
    } else {
      extras.push(norm);
    }
  }
  const mergedDefaults = DEFAULT_PRESETS.map((def) => savedById.get(def.id) || structuredClone(def));
  return [...mergedDefaults, ...extras];
}

const DEFAULT_LAYOUT = {
  theme: 'Parks_Atelier',
  inspectorOpen: true,
  topologyPositions: {}
};

const DEFAULT_CLUSTER = USE_CORPORATE_DEFAULTS
  ? {
      primaryServerUrl: String(corporateDefaults.primaryServerUrl || '').trim(),
      adminUrl: String(corporateDefaults.adminUrl || '').trim(),
      adminHost: String(corporateDefaults.adminHost || '').trim(),
      adminIp: String(corporateDefaults.adminIp || '').trim(),
      adminMac: String(corporateDefaults.adminMac || '').trim()
    }
  : {
      primaryServerUrl: '',
      adminUrl: '',
      adminHost: '',
      adminIp: '',
      adminMac: ''
    };

function normalizeMacAddr(val) {
  const clean = String(val || '')
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-F]/g, '');
  if (clean.length !== 12) return String(val || '').trim().toUpperCase();
  return clean.match(/.{2}/g).join('-');
}

function normalizeClusterConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    primaryServerUrl:
      typeof src.primaryServerUrl === 'string' && src.primaryServerUrl.trim()
        ? src.primaryServerUrl.trim().replace(/\/+$/, '')
        : DEFAULT_CLUSTER.primaryServerUrl,
    adminUrl: typeof src.adminUrl === 'string' && src.adminUrl.trim() ? src.adminUrl.trim().replace(/\/+$/, '') : DEFAULT_CLUSTER.adminUrl,
    adminHost: typeof src.adminHost === 'string' && src.adminHost.trim() ? src.adminHost.trim() : DEFAULT_CLUSTER.adminHost,
    adminIp: typeof src.adminIp === 'string' && src.adminIp.trim() ? src.adminIp.trim() : DEFAULT_CLUSTER.adminIp,
    adminMac: typeof src.adminMac === 'string' && src.adminMac.trim() ? normalizeMacAddr(src.adminMac) : DEFAULT_CLUSTER.adminMac
  };
}

const DEFAULT_PORTAL_SALT = 'a5138546cfeb2de2070353798e48f707';
const DEFAULT_PORTAL_HASH = 'e08649ca9e315fd59b72f653f057d9fc308f176166c9ff9012cc6469e0a46fb2';

function hashPortalPassword(plain, saltHex) {
  const salt = saltHex && /^[0-9a-f]{16,}$/i.test(String(saltHex))
    ? String(saltHex)
    : crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 32).toString('hex');
  return { salt, hash: derived };
}

function normalizeReleaseRepoConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const token = typeof src.clusterUpdateToken === 'string' && src.clusterUpdateToken.trim().length >= 16
    ? src.clusterUpdateToken.trim()
    : crypto.randomBytes(24).toString('hex');
  return {
    passwordSalt: typeof src.passwordSalt === 'string' ? src.passwordSalt.trim() : '',
    passwordHash: typeof src.passwordHash === 'string' ? src.passwordHash.trim() : '',
    clusterUpdateToken: token,
    customRepoUrl: typeof src.customRepoUrl === 'string' ? src.customRepoUrl.trim().replace(/\/+$/, '') : ''
  };
}

function verifyPortalPassword(plain, repoCfg) {
  const candidate = String(plain ?? '');
  if (!candidate) return false;
  const repo = normalizeReleaseRepoConfig(repoCfg);
  if (repo.passwordHash && repo.passwordSalt) {
    try {
      const expected = Buffer.from(repo.passwordHash, 'hex');
      const actual = crypto.scryptSync(candidate, repo.passwordSalt, expected.length || 32);
      if (actual.length !== expected.length) return false;
      return crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }
  if (process.env.PARKSNM_REPO_PASSWORD) {
    const fallback = String(process.env.PARKSNM_REPO_PASSWORD);
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(fallback, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  try {
    const expected = Buffer.from(DEFAULT_PORTAL_HASH, 'hex');
    const actual = crypto.scryptSync(candidate, DEFAULT_PORTAL_SALT, expected.length || 32);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const DEFAULT_AUDIT = {
  retentionDays: 30,
  sessionIdleMin: 480,
  blockUniversalAsOperator: true
};

function normalizeAuditConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawDays = Number(src.retentionDays);
  const retentionDays = Number.isFinite(rawDays)
    ? Math.min(365, Math.max(7, Math.round(rawDays)))
    : DEFAULT_AUDIT.retentionDays;
  const rawIdle = Number(src.sessionIdleMin);
  const sessionIdleMin = Number.isFinite(rawIdle)
    ? Math.min(1440, Math.max(15, Math.round(rawIdle)))
    : DEFAULT_AUDIT.sessionIdleMin;
  return {
    retentionDays,
    sessionIdleMin,
    blockUniversalAsOperator:
      src.blockUniversalAsOperator !== undefined
        ? Boolean(src.blockUniversalAsOperator)
        : DEFAULT_AUDIT.blockUniversalAsOperator
  };
}

const VALID_ACCESS_PROFILES = new Set(['readonly', 'field_tech', 'operator', 'noc', 'admin']);

function normalizeAccessProfileName(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return VALID_ACCESS_PROFILES.has(clean) ? clean : '';
}

const DEFAULT_ACCESS_CONTROL = {
  defaultProfile: 'operator',
  whitelistMode: false,
  userProfiles: {}
};

function normalizeAccessControlConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const defaultProfile = normalizeAccessProfileName(src.defaultProfile) || 'operator';
  const whitelistMode = Boolean(src.whitelistMode);
  const userProfiles = {};
  const rawMap =
    (src.userProfiles && typeof src.userProfiles === 'object' && src.userProfiles) ||
    (src.operatorProfiles && typeof src.operatorProfiles === 'object' && src.operatorProfiles) ||
    null;
  if (rawMap) {
    for (const [k, v] of Object.entries(rawMap)) {
      const userKey = String(k || '').trim().toLowerCase().slice(0, 64);
      const prof = normalizeAccessProfileName(v);
      if (userKey && prof) {
        userProfiles[userKey] = prof;
      }
    }
  }
  return { defaultProfile, whitelistMode, userProfiles };
}

function deriveDefaultOltAlias(name, originGroup = '') {
  const n = String(name || '').trim();
  const g = String(originGroup || '').trim();
  let m = /^OLTMV(\d*)$/i.exec(n);
  if (m) return `SITE-D${m[1] ? ' ' + m[1] : ''}`;
  m = /^OLTC(\d*)$/i.exec(n);
  if (m) return `SITE-A${m[1] ? ' ' + m[1] : ''}`;
  m = /^OLTS(\d*)$/i.exec(n);
  if (m) return `SITE-B${m[1] ? ' ' + m[1] : ''}`;
  m = /^OLTE(\d*)$/i.exec(n);
  if (m) return `SITE-C${m[1] ? ' ' + m[1] : ''}`;
  m = /^OLTN(\d*)$/i.exec(n);
  if (m) return `SITE-E${m[1] ? ' ' + m[1] : ''}`;
  if (g && !/^rede unificada$/i.test(g)) return g;
  return n;
}

const DEFAULT_NETWORK = {
  port: 18200,
  bindHost: '0.0.0.0',
  tlsEnabled: false,
  tlsAutoSelfSigned: false,
  tlsCertPath: '',
  tlsKeyPath: '',
  trustProxy: false,
  disableDiscovery: false
};

function normalizeNetworkConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawPort = Number(src.port);
  return {
    port: Number.isFinite(rawPort) && rawPort >= 1 && rawPort <= 65535 ? Math.round(rawPort) : DEFAULT_NETWORK.port,
    bindHost: typeof src.bindHost === 'string' && src.bindHost.trim() ? src.bindHost.trim() : DEFAULT_NETWORK.bindHost,
    tlsEnabled: Boolean(src.tlsEnabled),
    tlsAutoSelfSigned: Boolean(src.tlsAutoSelfSigned),
    tlsCertPath: typeof src.tlsCertPath === 'string' ? src.tlsCertPath.trim() : '',
    tlsKeyPath: typeof src.tlsKeyPath === 'string' ? src.tlsKeyPath.trim() : '',
    trustProxy: Boolean(src.trustProxy),
    disableDiscovery: Boolean(src.disableDiscovery)
  };
}

const DEFAULT_ALARMS = {
  oltDown: true,
  ponLosThreshold: 4,
  criticalRxDbm: -28.5,
  mutedUntil: null,
  mutedOlts: {},
  telegramBotToken: '',
  telegramChatId: '',
  webhookUrl: ''
};

function normalizeAlarmsConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const thr = Number(src.ponLosThreshold !== undefined ? src.ponLosThreshold : src.ponMassDropThreshold);
  const rx = Number(src.criticalRxDbm);
  const mutedOlts = {};
  if (src.mutedOlts && typeof src.mutedOlts === 'object') {
    for (const [k, v] of Object.entries(src.mutedOlts)) {
      if (k && typeof v === 'string' && !Number.isNaN(Date.parse(v))) {
        mutedOlts[String(k)] = v;
      }
    }
  }
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
    oltDown:
      src.oltDown !== undefined
        ? Boolean(src.oltDown)
        : src.oltDownAlert !== undefined
        ? Boolean(src.oltDownAlert)
        : true,
    ponLosThreshold: Number.isFinite(thr) ? Math.max(2, Math.min(128, Math.round(thr))) : DEFAULT_ALARMS.ponLosThreshold,
    criticalRxDbm: Number.isFinite(rx) ? Math.max(-40, Math.min(-15, Number(rx.toFixed(1)))) : DEFAULT_ALARMS.criticalRxDbm,
    mutedUntil: typeof src.mutedUntil === 'string' && !Number.isNaN(Date.parse(src.mutedUntil)) ? src.mutedUntil : null,
    mutedOlts,
    telegramBotToken: typeof src.telegramBotToken === 'string' ? src.telegramBotToken.trim() : '',
    telegramChatId: typeof src.telegramChatId === 'string' ? src.telegramChatId.trim() : '',
    webhookUrl: typeof src.webhookUrl === 'string' ? src.webhookUrl.trim() : ''
  };
}

const DEFAULT_BACKUP_SCHEDULE = {
  enabled: true,
  intervalHours: 12,
  retainPerOlt: 30
};

const DEFAULT_WEB_CONSOLE = {
  enabled: true
};

function normalizeWebConsoleConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_WEB_CONSOLE.enabled
  };
}

function normalizeBackupScheduleConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ih = Number(src.intervalHours);
  const ret = Number(src.retainPerOlt !== undefined ? src.retainPerOlt : src.maxRetain);
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
    intervalHours: Number.isFinite(ih) ? Math.max(1, Math.min(168, Math.round(ih))) : DEFAULT_BACKUP_SCHEDULE.intervalHours,
    retainPerOlt: Number.isFinite(ret) ? Math.max(3, Math.min(100, Math.round(ret))) : DEFAULT_BACKUP_SCHEDULE.retainPerOlt
  };
}

const DEFAULT_CONFIG = {
  initialized: false,
  cityName: 'Rede Unificada',
  pingIntervalSec: 20,
  autoRefreshMin: 2,
  idleTimeoutMin: 30,
  unconfRefreshSec: 90,
  sshTimeoutMs: 18000,
  snmpEnabled: true,
  snmpCommunity: '',
  snmpPollSec: 20,
  sharedCacheDir: '',
  cluster: structuredClone(DEFAULT_CLUSTER),
  releaseRepo: normalizeReleaseRepoConfig({}),
  audit: structuredClone(DEFAULT_AUDIT),
  accessControl: structuredClone(DEFAULT_ACCESS_CONTROL),
  network: structuredClone(DEFAULT_NETWORK),
  alarms: structuredClone(DEFAULT_ALARMS),
  backupSchedule: structuredClone(DEFAULT_BACKUP_SCHEDULE),
  webConsole: structuredClone(DEFAULT_WEB_CONSOLE),
  clusterPassiveVault: '',
  universalUsername: '',
  universalPassword: '',
  vaultSalt: '',
  vaultCheck: '',
  autoUnlockWrap: '',
  customOlts: SEED_OLTS,
  oltOverrides: {},
  sshHosts: [],
  presetsCustomized: false,
  presets: DEFAULT_PRESETS
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function preserveDataDirOwnership(filePath) {
  if (process.platform === 'win32' || typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  try {
    const dirSt = fs.statSync(DATA_DIR);
    if (dirSt && (dirSt.uid !== 0 || dirSt.gid !== 0)) {
      fs.chownSync(filePath, dirSt.uid, dirSt.gid);
    }
  } catch {}
}

function getMachineSecret() {
  return `ParksNM-Local-${os.hostname()}-${os.userInfo().username}`;
}

function deriveKey(password, saltHex) {
  const salt = Buffer.from(saltHex || '7061726b736e6d5f64656661756c745f73616c74', 'hex');
  return crypto.pbkdf2Sync(String(password), salt, 60000, 32, 'sha256');
}

function encryptSecret(plainText, keyBuf) {
  if (!plainText) return '';
  if (!keyBuf) return plainText;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptSecret(value, keyBuf) {
  if (!value || typeof value !== 'string') return '';
  if (!value.startsWith('enc:v1:')) return value;
  if (!keyBuf) return '';
  try {
    const parts = value.split(':');
    const iv = Buffer.from(parts[2], 'hex');
    const tag = Buffer.from(parts[3], 'hex');
    const data = Buffer.from(parts[4], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function loadConfig() {
  ensureDir();
  if (!fs.existsSync(CONFIG_FILE)) {
    const fresh = structuredClone(DEFAULT_CONFIG);
    saveConfig(fresh);
    return fresh;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    const hasExistingCreds = Boolean(raw.universalUsername || raw.universalPassword);
    const customOlts = Array.isArray(raw.customOlts) ? raw.customOlts : [];

    const rawAutoMin = Number(raw.autoRefreshMin);
    const autoRefreshMin = Number.isFinite(rawAutoMin)
      ? Math.min(60, Math.max(0, rawAutoMin))
      : DEFAULT_CONFIG.autoRefreshMin;
    const rawIdleMin = Number(raw.idleTimeoutMin);
    const idleTimeoutMin = Number.isFinite(rawIdleMin)
      ? Math.min(240, Math.max(0, rawIdleMin))
      : DEFAULT_CONFIG.idleTimeoutMin;
    const rawUnconfSec = Number(raw.unconfRefreshSec);
    const unconfRefreshSec = Number.isFinite(rawUnconfSec)
      ? rawUnconfSec <= 0
        ? 0
        : Math.max(60, Math.min(3600, rawUnconfSec))
      : DEFAULT_CONFIG.unconfRefreshSec;
    const rawSnmpPollSec = Number(raw.snmpPollSec);
    const snmpPollSec = Number.isFinite(rawSnmpPollSec)
      ? Math.max(15, Math.min(600, rawSnmpPollSec))
      : DEFAULT_CONFIG.snmpPollSec;

    const normalizedRepo = normalizeReleaseRepoConfig(raw.releaseRepo);
    const loadedCfg = {
      ...DEFAULT_CONFIG,
      ...raw,
      initialized: raw.initialized !== undefined ? Boolean(raw.initialized) : hasExistingCreds,
      pingIntervalSec: Math.max(15, Number(raw.pingIntervalSec) || DEFAULT_CONFIG.pingIntervalSec),
      autoRefreshMin,
      idleTimeoutMin,
      unconfRefreshSec,
      snmpEnabled: raw.snmpEnabled !== false,
      snmpCommunity: typeof raw.snmpCommunity === 'string' ? raw.snmpCommunity : '',
      snmpPollSec,
      sharedCacheDir: typeof raw.sharedCacheDir === 'string' ? raw.sharedCacheDir.trim() : '',
      cluster: normalizeClusterConfig(raw.cluster),
      releaseRepo: normalizedRepo,
      audit: normalizeAuditConfig(raw.audit),
      accessControl: normalizeAccessControlConfig(raw.accessControl),
      network: normalizeNetworkConfig(raw.network),
      alarms: normalizeAlarmsConfig(raw.alarms),
      backupSchedule: normalizeBackupScheduleConfig(raw.backupSchedule),
      webConsole: normalizeWebConsoleConfig(raw.webConsole),
      clusterPassiveVault: typeof raw.clusterPassiveVault === 'string' ? raw.clusterPassiveVault : '',
      customOlts,
      oltOverrides: raw.oltOverrides || {},
      sshHosts: Array.isArray(raw.sshHosts) ? raw.sshHosts : [],
      presetsCustomized: Boolean(raw.presetsCustomized),
      presets: mergeCatalogPresets(raw.presets, Boolean(raw.presetsCustomized))
    };
    if (!raw.releaseRepo || !raw.releaseRepo.clusterUpdateToken) {
      saveConfig(loadedCfg);
    }
    return loadedCfg;
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

const CONFIG_BACKUPS_DIR = path.join(DATA_DIR, 'config-backups');
let lastConfigBackupAtMs = 0;

function rotateConfigBackupSnapshot(kind, filePath, maxRetain = 20, throttleMs = 0) {
  try {
    if (!fs.existsSync(filePath)) return;
    const now = Date.now();
    if (throttleMs > 0 && now - lastConfigBackupAtMs < throttleMs) return;
    lastConfigBackupAtMs = now;
    if (!fs.existsSync(CONFIG_BACKUPS_DIR)) {
      fs.mkdirSync(CONFIG_BACKUPS_DIR, { recursive: true });
    }
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const ext = path.extname(filePath) || '.json';
    const dest = path.join(CONFIG_BACKUPS_DIR, `${kind}-${stamp}${ext}`);
    fs.copyFileSync(filePath, dest);
    const files = fs
      .readdirSync(CONFIG_BACKUPS_DIR)
      .filter((f) => f.startsWith(`${kind}-`) && f.endsWith(ext))
      .sort()
      .reverse();
    for (let i = maxRetain; i < files.length; i += 1) {
      try {
        fs.unlinkSync(path.join(CONFIG_BACKUPS_DIR, files[i]));
      } catch {}
    }
  } catch {}
}

function listConfigBackups() {
  try {
    if (!fs.existsSync(CONFIG_BACKUPS_DIR)) return [];
    return fs
      .readdirSync(CONFIG_BACKUPS_DIR)
      .filter((f) => f.endsWith('.json') || f.endsWith('.enc'))
      .map((f) => {
        const st = fs.statSync(path.join(CONFIG_BACKUPS_DIR, f));
        return {
          filename: f,
          kind: f.startsWith('sessions-') ? 'sessions' : 'config',
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString()
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  } catch {
    return [];
  }
}

const CONFIG_LOCK_FILE = `${CONFIG_FILE}.lock`;
let lastConfigMtimeMs = 0;

function withConfigLock(fn) {
  ensureDir();
  const start = Date.now();
  let acquired = false;
  while (Date.now() - start < 4000) {
    try {
      const fd = fs.openSync(CONFIG_LOCK_FILE, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8');
      fs.closeSync(fd);
      acquired = true;
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = fs.statSync(CONFIG_LOCK_FILE);
          if (Date.now() - st.mtimeMs > 10000) {
            fs.unlinkSync(CONFIG_LOCK_FILE);
            continue;
          }
        } catch {}
        const waitUntil = Date.now() + 25;
        while (Date.now() < waitUntil) {
          // short spin wait for lock handoff
        }
        continue;
      }
      break;
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        fs.unlinkSync(CONFIG_LOCK_FILE);
      } catch {}
    }
  }
}

function loadConfigIfChanged(currentConfig) {
  try {
    if (!fs.existsSync(CONFIG_FILE)) return currentConfig;
    const st = fs.statSync(CONFIG_FILE);
    if (st.mtimeMs > lastConfigMtimeMs) {
      const fresh = loadConfig();
      lastConfigMtimeMs = st.mtimeMs;
      return fresh;
    }
  } catch {}
  return currentConfig;
}

function createManualConfigBackup(label = 'manual') {
  ensureDir();
  if (!fs.existsSync(CONFIG_FILE)) return null;
  const cleanLabel = String(label || 'manual').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 24) || 'manual';
  const now = Date.now();
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  if (!fs.existsSync(CONFIG_BACKUPS_DIR)) {
    fs.mkdirSync(CONFIG_BACKUPS_DIR, { recursive: true });
  }
  const filename = `config-${cleanLabel}-${stamp}.json`;
  const dest = path.join(CONFIG_BACKUPS_DIR, filename);
  fs.copyFileSync(CONFIG_FILE, dest);
  try {
    if (process.platform !== 'win32') {
      fs.chmodSync(dest, 0o600);
      preserveDataDirOwnership(dest);
    }
  } catch {}
  return { filename, path: dest, createdAt: new Date(now).toISOString(), sizeBytes: fs.statSync(dest).size };
}

function restoreConfigBackup(filename) {
  const safeName = path.basename(String(filename || '').trim());
  if (!safeName || safeName !== filename || !safeName.endsWith('.json')) {
    return { ok: false, message: 'Nome de snapshot inválido.' };
  }
  const srcPath = path.join(CONFIG_BACKUPS_DIR, safeName);
  if (!fs.existsSync(srcPath)) {
    return { ok: false, message: 'Snapshot de configuração não encontrado.' };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
  } catch {
    return { ok: false, message: 'Snapshot corrompido (JSON inválido).' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'Estrutura de snapshot inválida.' };
  }
  createManualConfigBackup('pre-restore');
  return withConfigLock(() => {
    const tmp = `${CONFIG_FILE}.${process.pid}.${Date.now()}.restore.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf8');
    try {
      if (process.platform !== 'win32') {
        fs.chmodSync(tmp, 0o600);
        preserveDataDirOwnership(tmp);
      }
    } catch {}
    try {
      lastConfigMtimeMs = fs.statSync(CONFIG_FILE).mtimeMs;
    } catch {}
    return { ok: true, config: reloaded, restoredFrom: safeName };
  });
}

function saveConfig(cfg) {
  return withConfigLock(() => {
    ensureDir();
    if (fs.existsSync(CONFIG_FILE)) {
      rotateConfigBackupSnapshot('config', CONFIG_FILE, 20, 0);
    }
    const tmp = `${CONFIG_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
    try {
      if (process.platform !== 'win32') {
        fs.chmodSync(tmp, 0o600);
        preserveDataDirOwnership(tmp);
      }
    } catch {}
    fs.renameSync(tmp, CONFIG_FILE);
    try {
      lastConfigMtimeMs = fs.statSync(CONFIG_FILE).mtimeMs;
    } catch {}
  });
}

function loadLayout() {
  ensureDir();
  if (!fs.existsSync(LAYOUT_FILE)) {
    return structuredClone(DEFAULT_LAYOUT);
  }
  try {
    const raw = JSON.parse(fs.readFileSync(LAYOUT_FILE, 'utf8'));
    let theme = raw.theme || 'Parks_Atelier';
    if (theme === 'dark') theme = 'OLED_Black';
    if (theme === 'light') theme = 'Light_Modern';
    return {
      theme,
      inspectorOpen: raw.inspectorOpen !== false,
      topologyPositions:
        raw.topologyPositions && typeof raw.topologyPositions === 'object' ? raw.topologyPositions : {}
    };
  } catch {
    return structuredClone(DEFAULT_LAYOUT);
  }
}

function saveLayout(layout) {
  ensureDir();
  fs.writeFileSync(LAYOUT_FILE, JSON.stringify(layout, null, 2), 'utf8');
}

function sanitizeConfigForClient(cfg, unlocked = true) {
  const safeOverrides = {};
  for (const [id, ov] of Object.entries(cfg.oltOverrides || {})) {
    safeOverrides[id] = {
      alias: ov.alias || '',
      customUsername: ov.customUsername || '',
      hasCustomPassword: Boolean(ov.customPassword),
      hasCustomSnmpCommunity: Boolean(ov.customSnmpCommunity),
      notes: ov.notes || ''
    };
  }
  return {
    initialized: Boolean(cfg.initialized),
    vaultLocked: Boolean(cfg.vaultCheck && !unlocked),
    cityName: cfg.cityName || 'Rede Unificada',
    pingIntervalSec: cfg.pingIntervalSec || 30,
    autoRefreshMin: cfg.autoRefreshMin !== undefined ? cfg.autoRefreshMin : 5,
    idleTimeoutMin: cfg.idleTimeoutMin !== undefined ? cfg.idleTimeoutMin : 30,
    unconfRefreshSec: cfg.unconfRefreshSec !== undefined ? cfg.unconfRefreshSec : 180,
    sshTimeoutMs: cfg.sshTimeoutMs || 18000,
    snmpEnabled: cfg.snmpEnabled !== false,
    hasSnmpCommunity: Boolean(cfg.snmpCommunity),
    snmpPollSec: cfg.snmpPollSec || 45,
    sharedCacheDir: cfg.sharedCacheDir || '',
    cluster: normalizeClusterConfig(cfg.cluster),
    releaseRepo: {
      hasCustomPassword: Boolean(cfg.releaseRepo && cfg.releaseRepo.passwordHash),
      customRepoUrl: (cfg.releaseRepo && cfg.releaseRepo.customRepoUrl) || '',
      hasClusterToken: Boolean(cfg.releaseRepo && cfg.releaseRepo.clusterUpdateToken)
    },
    hasClusterPassiveVault: Boolean(cfg.clusterPassiveVault),
    audit: normalizeAuditConfig(cfg.audit),
    accessControl: (() => {
      const ac = normalizeAccessControlConfig(cfg.accessControl);
      return { ...ac, operatorProfiles: ac.userProfiles };
    })(),
    network: normalizeNetworkConfig(cfg.network),
    alarms: (() => {
      const a = normalizeAlarmsConfig(cfg.alarms);
      return {
        enabled: a.enabled !== false,
        oltDown: a.oltDown,
        oltDownAlert: a.oltDown,
        ponLosThreshold: a.ponLosThreshold,
        ponMassDropThreshold: a.ponLosThreshold,
        criticalRxDbm: a.criticalRxDbm,
        mutedUntil: a.mutedUntil,
        mutedOlts: a.mutedOlts,
        hasTelegramBotToken: Boolean(a.telegramBotToken),
        telegramChatId: a.telegramChatId,
        hasWebhookUrl: Boolean(a.webhookUrl)
      };
    })(),
    backupSchedule: (() => {
      const b = normalizeBackupScheduleConfig(cfg.backupSchedule);
      return { ...b, maxRetain: b.retainPerOlt };
    })(),
    webConsole: normalizeWebConsoleConfig(cfg.webConsole),
    serverAccountConfigured: Boolean(cfg.universalUsername && cfg.universalPassword),
    serverAccountUsername: cfg.universalUsername || '',
    universalUsername: cfg.universalUsername || '',
    hasUniversalPassword: Boolean(cfg.universalPassword),
    customOlts: (cfg.customOlts || []).map((o) => ({
      id: o.id,
      name: o.name,
      host: o.host,
      port: o.port || 22,
      originGroup: o.originGroup || '',
      username: o.username || '',
      hasPassword: Boolean(o.password),
      notes: o.notes || ''
    })),
    oltOverrides: safeOverrides,
    sshHosts: (cfg.sshHosts || []).map((h) => ({
      id: h.id,
      name: h.name,
      host: h.host,
      port: h.port || 22,
      username: h.username || '',
      hasPassword: Boolean(h.password)
    })),
    presetsCustomized: Boolean(cfg.presetsCustomized),
    presets: Array.isArray(cfg.presets)
      ? cfg.presets
      : DEFAULT_PRESETS
  };
}

module.exports = {
  DATA_DIR,
  SEED_OLTS,
  DEFAULT_PRESETS,
  DEFAULT_CLUSTER,
  DEFAULT_AUDIT,
  DEFAULT_ACCESS_CONTROL,
  DEFAULT_NETWORK,
  DEFAULT_ALARMS,
  DEFAULT_BACKUP_SCHEDULE,
  DEFAULT_WEB_CONSOLE,
  CONFIG_BACKUPS_DIR,
  normalizeClusterConfig,
  normalizeReleaseRepoConfig,
  normalizeAuditConfig,
  normalizeAccessControlConfig,
  normalizeAccessProfileName,
  deriveDefaultOltAlias,
  normalizeNetworkConfig,
  normalizeAlarmsConfig,
  normalizeBackupScheduleConfig,
  normalizeWebConsoleConfig,
  normalizePreset,
  hashPortalPassword,
  verifyPortalPassword,
  mergeCatalogPresets,
  loadConfig,
  loadConfigIfChanged,
  withConfigLock,
  createManualConfigBackup,
  restoreConfigBackup,
  saveConfig,
  listConfigBackups,
  rotateConfigBackupSnapshot,
  sanitizeConfigForClient,
  loadLayout,
  saveLayout,
  getMachineSecret,
  deriveKey,
  encryptSecret,
  decryptSecret
};
