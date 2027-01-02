const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync = null;
try {
  // Node.js >= 22.13 built-in synchronous SQLite engine (with FTS5 support in Node 24 LTS)
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const TARGET_SCHEMA_VERSION = 5;
const instances = new Map();

function compactKey(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[\s:\-./]/g, '');
}

function normalizeContractStatus(raw) {
  const s = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
  if (!s) return 'unknown';
  if (s.includes('cancel') || s.includes('encerrad') || s.includes('rescind')) return 'cancelled';
  if (s.includes('financ') || s.includes('inadimp') || s.includes('debito')) return 'financial_block';
  if (s.includes('bloq')) return 'blocked';
  if (s.includes('suspens') || s.includes('pausad')) return 'suspended';
  if (s.includes('normal') || s === 'active' || s.includes('ativ') || s.includes('habilit') || s.includes('liber')) {
    return 'normal';
  }
  return s.slice(0, 32) || 'unknown';
}

function sha256Short(text) {
  if (!text) return '';
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 24);
}

const MIGRATION_V1_SQL = `
  CREATE TABLE IF NOT EXISTS kv_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS olt_cache (
    olt_id TEXT PRIMARY KEY,
    summary_json TEXT,
    updated_at TEXT,
    seq INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS pon_cache (
    olt_id TEXT NOT NULL,
    iface TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    collected_at TEXT,
    seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (olt_id, iface)
  );
  CREATE TABLE IF NOT EXISTS onu_records (
    serial_key TEXT PRIMARY KEY,
    record_json TEXT NOT NULL,
    last_seen_at TEXT,
    seq INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS onu_aux (
    bucket TEXT NOT NULL,
    item_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0,
    seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (bucket, item_key)
  );
  CREATE TABLE IF NOT EXISTS maintenance_jobs (
    id TEXT PRIMARY KEY,
    job_json TEXT NOT NULL,
    status TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS alarm_events (
    id TEXT PRIMARY KEY,
    alarm_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE TABLE IF NOT EXISTS outage_incidents (
    id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL,
    olt_id TEXT,
    iface TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    incident_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_outage_active_updated ON outage_incidents (active, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_outage_scope ON outage_incidents (scope_key, active);
  CREATE TABLE IF NOT EXISTS onu_drop_events (
    id TEXT PRIMARY KEY,
    serial TEXT NOT NULL,
    olt_id TEXT,
    iface TEXT,
    dropped_at TEXT NOT NULL,
    recovered_at TEXT,
    root_cause TEXT,
    incident_id TEXT,
    event_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_drop_serial_ts ON onu_drop_events (serial, dropped_at DESC);
  CREATE INDEX IF NOT EXISTS idx_drop_olt_ts ON onu_drop_events (olt_id, dropped_at DESC);
  CREATE INDEX IF NOT EXISTS idx_drop_ts ON onu_drop_events (dropped_at DESC);
  CREATE TABLE IF NOT EXISTS known_users (
    username TEXT PRIMARY KEY,
    display_name TEXT,
    first_login_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL,
    login_count INTEGER NOT NULL DEFAULT 1,
    last_origin_role TEXT,
    last_client_ip TEXT,
    last_workstation_host TEXT,
    last_workstation_user TEXT,
    last_validated_olt TEXT,
    access_status TEXT NOT NULL DEFAULT 'active',
    notes TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_known_users_last_login ON known_users (last_login_at DESC);
  CREATE TABLE IF NOT EXISTS voalle_cache (
    cache_key TEXT PRIMARY KEY,
    serial_key TEXT,
    pppoe_key TEXT,
    contract_id TEXT,
    client_name TEXT,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT,
    source TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_voalle_cache_serial ON voalle_cache(serial_key);
  CREATE INDEX IF NOT EXISTS idx_voalle_cache_pppoe ON voalle_cache(pppoe_key);
  CREATE INDEX IF NOT EXISTS idx_voalle_cache_contract ON voalle_cache(contract_id);
  CREATE TABLE IF NOT EXISTS noc_scripts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'custom',
    description TEXT,
    commands_json TEXT NOT NULL,
    variables_json TEXT NOT NULL DEFAULT '[]',
    risk_level TEXT NOT NULL DEFAULT 'moderate',
    allow_port_bounce INTEGER NOT NULL DEFAULT 0,
    save_startup INTEGER NOT NULL DEFAULT 0,
    auto_backup_before INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS onu_signal_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serial_key TEXT NOT NULL,
    olt_id TEXT NOT NULL,
    iface TEXT NOT NULL,
    rx_dbm REAL,
    tx_dbm REAL,
    status TEXT,
    sampled_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sig_hist_serial_ts ON onu_signal_history(serial_key, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sig_hist_ts ON onu_signal_history(sampled_at);
  CREATE TABLE IF NOT EXISTS onu_chronic_inactive (
    serial_key TEXT PRIMARY KEY,
    olt_id TEXT,
    iface TEXT,
    alias TEXT,
    first_inactive_at TEXT,
    last_active_at TEXT,
    days_offline REAL DEFAULT 0,
    is_chronic INTEGER DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chronic_flag ON onu_chronic_inactive(is_chronic);
  CREATE TABLE IF NOT EXISTS pon_flaps (
    scope_key TEXT PRIMARY KEY,
    olt_id TEXT NOT NULL,
    iface TEXT NOT NULL,
    drops_1h INTEGER DEFAULT 0,
    drops_24h INTEGER DEFAULT 0,
    flapping_count INTEGER DEFAULT 0,
    top_serials_json TEXT,
    last_flap_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS manual_notes (
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    target_key TEXT NOT NULL,
    olt_id TEXT DEFAULT '',
    iface TEXT DEFAULT '',
    note_type TEXT NOT NULL DEFAULT 'note',
    title TEXT DEFAULT '',
    body TEXT DEFAULT '',
    is_vip INTEGER DEFAULT 0,
    suppress_massiva INTEGER DEFAULT 0,
    created_by TEXT DEFAULT '',
    updated_by TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_manual_notes_target ON manual_notes(target_type, target_key);
`;

const MIGRATION_V2_SQL = `
  CREATE TABLE IF NOT EXISTS onu_inventory (
    serial_key TEXT PRIMARY KEY,
    serial TEXT NOT NULL,
    olt_id TEXT NOT NULL DEFAULT '',
    olt_name TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    onu_index INTEGER,
    alias TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'UNKNOWN',
    rx_dbm REAL,
    olt_rssi_dbm REAL,
    tx_dbm REAL,
    distance_m REAL,
    flow_profile TEXT NOT NULL DEFAULT '',
    vlans_json TEXT NOT NULL DEFAULT '[]',
    iphost TEXT NOT NULL DEFAULT '',
    wan_mac TEXT NOT NULL DEFAULT '',
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_online_at TEXT,
    last_offline_at TEXT,
    days_inactive REAL NOT NULL DEFAULT 0,
    is_chronic_inactive INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_onu_inv_olt_pon ON onu_inventory(olt_id, gpon_iface);
  CREATE INDEX IF NOT EXISTS idx_onu_inv_status ON onu_inventory(status);
  CREATE INDEX IF NOT EXISTS idx_onu_inv_alias ON onu_inventory(alias);
  CREATE INDEX IF NOT EXISTS idx_onu_inv_chronic ON onu_inventory(is_chronic_inactive);

  CREATE TABLE IF NOT EXISTS onu_optical_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serial_key TEXT NOT NULL,
    olt_id TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    rx_dbm REAL,
    olt_rssi_dbm REAL,
    tx_dbm REAL,
    status TEXT NOT NULL DEFAULT '',
    sample_reason TEXT NOT NULL DEFAULT 'delta',
    sampled_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_opt_hist_serial_ts ON onu_optical_history(serial_key, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_opt_hist_ts ON onu_optical_history(sampled_at);

  CREATE TABLE IF NOT EXISTS pon_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    olt_id TEXT NOT NULL,
    gpon_iface TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    affected_count INTEGER NOT NULL DEFAULT 0,
    details_json TEXT NOT NULL DEFAULT '{}',
    occurred_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_pon_events_scope_ts ON pon_events(olt_id, gpon_iface, occurred_at DESC);

  CREATE TABLE IF NOT EXISTS onu_flaps (
    serial_key TEXT PRIMARY KEY,
    olt_id TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    alias TEXT NOT NULL DEFAULT '',
    flaps_1h INTEGER NOT NULL DEFAULT 0,
    flaps_24h INTEGER NOT NULL DEFAULT 0,
    flaps_7d INTEGER NOT NULL DEFAULT 0,
    last_drop_at TEXT,
    last_recover_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_onu_flaps_olt_pon ON onu_flaps(olt_id, gpon_iface);
  CREATE INDEX IF NOT EXISTS idx_onu_flaps_24h ON onu_flaps(flaps_24h DESC, flaps_1h DESC);

  CREATE TABLE IF NOT EXISTS voalle_contracts_cache (
    cache_key TEXT PRIMARY KEY,
    contract_id TEXT NOT NULL DEFAULT '',
    client_id TEXT NOT NULL DEFAULT '',
    auth_contract_id TEXT NOT NULL DEFAULT '',
    client_name TEXT NOT NULL DEFAULT '',
    cpf_cnpj_hash TEXT NOT NULL DEFAULT '',
    contract_status_norm TEXT NOT NULL DEFAULT 'unknown',
    erp_status_raw TEXT NOT NULL DEFAULT '',
    plan_name TEXT NOT NULL DEFAULT '',
    login_pppoe TEXT NOT NULL DEFAULT '',
    serial_key TEXT NOT NULL DEFAULT '',
    mac_addr TEXT NOT NULL DEFAULT '',
    cto_code TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    neighborhood TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    open_tickets_count INTEGER NOT NULL DEFAULT 0,
    last_ticket_protocol TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'voalle'
  );
  CREATE INDEX IF NOT EXISTS idx_vcc_serial ON voalle_contracts_cache(serial_key);
  CREATE INDEX IF NOT EXISTS idx_vcc_contract ON voalle_contracts_cache(contract_id);
  CREATE INDEX IF NOT EXISTS idx_vcc_pppoe ON voalle_contracts_cache(login_pppoe);
  CREATE INDEX IF NOT EXISTS idx_vcc_mac ON voalle_contracts_cache(mac_addr);
  CREATE INDEX IF NOT EXISTS idx_vcc_status ON voalle_contracts_cache(contract_status_norm);
  CREATE INDEX IF NOT EXISTS idx_vcc_cto ON voalle_contracts_cache(cto_code);

  CREATE TABLE IF NOT EXISTS onu_voalle_link (
    serial_key TEXT PRIMARY KEY,
    contract_cache_key TEXT NOT NULL DEFAULT '',
    contract_id TEXT NOT NULL DEFAULT '',
    match_method TEXT NOT NULL DEFAULT 'exact_serial',
    confidence_score REAL NOT NULL DEFAULT 0,
    manual_override INTEGER NOT NULL DEFAULT 0,
    linked_by TEXT NOT NULL DEFAULT 'system',
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ovl_contract ON onu_voalle_link(contract_id);
  CREATE INDEX IF NOT EXISTS idx_ovl_manual ON onu_voalle_link(manual_override);

  CREATE TABLE IF NOT EXISTS manual_annotations (
    id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    olt_id TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    cto_caixa TEXT NOT NULL DEFAULT '',
    note_type TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    vip INTEGER NOT NULL DEFAULT 0,
    ignore_in_massiva INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    created_by TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ma_scope ON manual_annotations(scope_type, scope_key);
  CREATE INDEX IF NOT EXISTS idx_ma_ignore_massiva ON manual_annotations(ignore_in_massiva);
  CREATE INDEX IF NOT EXISTS idx_ma_cto ON manual_annotations(cto_caixa);
  CREATE INDEX IF NOT EXISTS idx_ma_vip ON manual_annotations(vip);

  CREATE TABLE IF NOT EXISTS analysis_findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_key TEXT NOT NULL UNIQUE,
    scope_type TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    olt_id TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    serial_key TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warn',
    title TEXT NOT NULL,
    facts_json TEXT NOT NULL DEFAULT '{}',
    hypothesis_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL DEFAULT 'open',
    occurrences_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    resolved_at TEXT,
    ack_by TEXT,
    ack_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_af_state_cat_sev ON analysis_findings(state, category, severity);
  CREATE INDEX IF NOT EXISTS idx_af_olt_pon ON analysis_findings(olt_id, gpon_iface);
  CREATE INDEX IF NOT EXISTS idx_af_serial ON analysis_findings(serial_key);

  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL DEFAULT '["read:alerts"]',
    rate_limit_rpm INTEGER NOT NULL DEFAULT 120,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    expires_at TEXT,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS external_incidents_cache (
    incident_key TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'hub',
    external_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    olt_hint TEXT NOT NULL DEFAULT '',
    pon_hint TEXT NOT NULL DEFAULT '',
    affected_count INTEGER NOT NULL DEFAULT 0,
    restored_count INTEGER NOT NULL DEFAULT 0,
    started_at TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ext_inc_source_status ON external_incidents_cache(source, status, updated_at DESC);

  CREATE VIRTUAL TABLE IF NOT EXISTS onu_search_fts USING fts5(
    serial_key UNINDEXED,
    serial,
    olt_id,
    olt_name,
    gpon_iface,
    alias,
    customer_name,
    contract_id,
    pppoe_login,
    cto_caixa,
    macs,
    tags,
    notes,
    tokenize='unicode61 remove_diacritics 2'
  );
`;

const MIGRATION_V3_SQL = `
  CREATE TABLE IF NOT EXISTS olt_health_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    olt_id TEXT NOT NULL,
    olt_name TEXT NOT NULL DEFAULT '',
    reachable INTEGER NOT NULL DEFAULT 1,
    latency_ms REAL,
    cpu_pct REAL,
    ram_pct REAL,
    temp_c REAL,
    total_onus INTEGER NOT NULL DEFAULT 0,
    online_onus INTEGER NOT NULL DEFAULT 0,
    offline_onus INTEGER NOT NULL DEFAULT 0,
    invalid_onus INTEGER NOT NULL DEFAULT 0,
    unconf_onus INTEGER NOT NULL DEFAULT 0,
    rx_mbps REAL,
    tx_mbps REAL,
    sample_reason TEXT NOT NULL DEFAULT 'periodic',
    sampled_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_olt_health_olt_ts ON olt_health_history(olt_id, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_olt_health_ts ON olt_health_history(sampled_at);

  CREATE TABLE IF NOT EXISTS olt_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    olt_id TEXT NOT NULL,
    olt_name TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    details_json TEXT NOT NULL DEFAULT '{}',
    occurred_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_olt_events_olt_ts ON olt_events(olt_id, occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_olt_events_ts ON olt_events(occurred_at DESC);
`;

const MIGRATION_V4_SQL = `
  CREATE TABLE IF NOT EXISTS onu_error_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serial_key TEXT NOT NULL,
    olt_id TEXT NOT NULL DEFAULT '',
    gpon_iface TEXT NOT NULL DEFAULT '',
    bip8_errors INTEGER NOT NULL DEFAULT 0,
    fec_corrected INTEGER NOT NULL DEFAULT 0,
    fec_uncorrected INTEGER NOT NULL DEFAULT 0,
    ploam_crc INTEGER NOT NULL DEFAULT 0,
    omci_crc INTEGER NOT NULL DEFAULT 0,
    eth_rx_errors INTEGER NOT NULL DEFAULT 0,
    eth_tx_errors INTEGER NOT NULL DEFAULT 0,
    eth_dropped INTEGER NOT NULL DEFAULT 0,
    bip8_delta INTEGER NOT NULL DEFAULT 0,
    fec_uncorr_delta INTEGER NOT NULL DEFAULT 0,
    crc_delta INTEGER NOT NULL DEFAULT 0,
    sample_reason TEXT NOT NULL DEFAULT 'periodic',
    sampled_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_onu_err_serial_ts ON onu_error_history(serial_key, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_onu_err_pon_ts ON onu_error_history(olt_id, gpon_iface, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_onu_err_ts ON onu_error_history(sampled_at);

  CREATE TABLE IF NOT EXISTS pon_error_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    olt_id TEXT NOT NULL,
    gpon_iface TEXT NOT NULL,
    input_errors INTEGER NOT NULL DEFAULT 0,
    output_errors INTEGER NOT NULL DEFAULT 0,
    input_dropped INTEGER NOT NULL DEFAULT 0,
    rx_kbps INTEGER NOT NULL DEFAULT 0,
    tx_kbps INTEGER NOT NULL DEFAULT 0,
    sfp_temp_c REAL,
    sfp_tx_dbm REAL,
    delta_in_err INTEGER NOT NULL DEFAULT 0,
    delta_out_err INTEGER NOT NULL DEFAULT 0,
    delta_drop INTEGER NOT NULL DEFAULT 0,
    sampled_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_pon_err_pon_ts ON pon_error_history(olt_id, gpon_iface, sampled_at DESC);
  CREATE INDEX IF NOT EXISTS idx_pon_err_ts ON pon_error_history(sampled_at);
`;

const MIGRATION_V5_SQL = `
  CREATE INDEX IF NOT EXISTS idx_alarm_created_at ON alarm_events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_outage_active_kind_upd ON outage_incidents(active, kind, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_drop_root_cause ON onu_drop_events(root_cause);
`;

const MIGRATIONS = [
  { version: 1, name: 'v1_baseline_tables', sql: MIGRATION_V1_SQL },
  { version: 2, name: 'v2_normalized_inventory_voalle_annotations_findings_fts', sql: MIGRATION_V2_SQL },
  { version: 3, name: 'v3_olt_health_history_and_events', sql: MIGRATION_V3_SQL },
  { version: 4, name: 'v4_onu_and_pon_error_history_precision_drops', sql: MIGRATION_V4_SQL },
  { version: 5, name: 'v5_lean_storage_indexes_and_noise_cleanup', sql: MIGRATION_V5_SQL }
];

class SqliteStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'state.sqlite');
    this.db = null;
    this.available = false;
    this.engine = 'json-fallback';
    this.walActive = false;
    this.schemaVersion = 0;
    this.ftsAvailable = false;
    this.lastMigrationBackupPath = null;
    this.lastInitError = null;
    this._stmts = {};
    this._lastSigSample = new Map();
    this._lastOltHealthSample = new Map();
    this._lastOnuErrorSample = new Map();
    this._lastPonErrorSample = new Map();
    this._chronicSet = new Set();
    this._manualNotesCache = null;
    this._backfillRunning = false;
    this._backfillPromise = null;
    this._queryLatenciesMs = [];
    this._init();
  }

  _recordQueryLatency(ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    this._queryLatenciesMs.push(ms);
    if (this._queryLatenciesMs.length > 400) {
      this._queryLatenciesMs.splice(0, this._queryLatenciesMs.length - 400);
    }
  }

  getLatencyPercentiles() {
    const arr = this._queryLatenciesMs.slice().sort((a, b) => a - b);
    if (arr.length === 0) return { count: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
    const pick = (q) => Number(arr[Math.min(arr.length - 1, Math.floor(arr.length * q))].toFixed(2));
    return {
      count: arr.length,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      p99Ms: pick(0.99)
    };
  }

  _hasExistingUserRows(db) {
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'")
        .all()
        .map((r) => r.name);
      if (tables.length === 0) return false;
      for (const tbl of ['onu_records', 'olt_cache', 'voalle_cache', 'manual_notes', 'known_users', 'outage_incidents', 'onu_drop_events']) {
        if (!tables.includes(tbl)) continue;
        const row = db.prepare(`SELECT 1 AS has_row FROM ${tbl} LIMIT 1`).get();
        if (row?.has_row) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  _createPreMigrationBackup(db, fromVer, toVer) {
    const backupDir = path.join(this.dataDir, 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    }
    try {
      fs.chmodSync(backupDir, 0o700);
    } catch {}
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `pre-migration-v${fromVer}-to-v${toVer}-${ts}.sqlite`);
    if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
    const dbSizeBytes = fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;
    if (dbSizeBytes >= 32 * 1024 * 1024) {
      fs.copyFileSync(this.dbPath, backupPath);
    } else {
      const escaped = backupPath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}';`);
    }
    try {
      fs.chmodSync(backupPath, 0o600);
    } catch {}
    const stat = fs.existsSync(backupPath) ? fs.statSync(backupPath) : null;
    if (!stat || stat.size <= 0) {
      throw new Error(`Backup pre-migration vazio ou ausente em ${backupPath}`);
    }
    const verifyDb = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const qc = verifyDb.prepare('PRAGMA quick_check(1);').get();
      const val = String(qc?.quick_check || Object.values(qc || {})[0] || '').toLowerCase();
      if (val !== 'ok') {
        throw new Error(`Falha no quick_check do backup pre-migration (${val})`);
      }
    } finally {
      try {
        verifyDb.close();
      } catch {}
    }
    try {
      const files = fs
        .readdirSync(backupDir)
        .filter((f) => f.startsWith('pre-migration-') && f.endsWith('.sqlite'))
        .map((f) => {
          const full = path.join(backupDir, f);
          return { full, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const old of files.slice(5)) {
        try {
          fs.unlinkSync(old.full);
        } catch {}
      }
    } catch {}
    this.lastMigrationBackupPath = backupPath;
    return backupPath;
  }

  _runMigrations(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        checksum TEXT NOT NULL DEFAULT ''
      );
    `);
    const uvRow = db.prepare('PRAGMA user_version;').get();
    const currentVer = Number(uvRow?.user_version || 0);
    const appliedSet = new Set(
      db
        .prepare('SELECT version FROM schema_migrations')
        .all()
        .map((r) => Number(r.version))
    );

    const pending = MIGRATIONS.filter((m) => m.version > currentVer || !appliedSet.has(m.version));
    if (pending.length > 0) {
      if (currentVer < TARGET_SCHEMA_VERSION && this._hasExistingUserRows(db)) {
        const bkp = this._createPreMigrationBackup(db, currentVer, TARGET_SCHEMA_VERSION);
        console.log(`[ParksNM][SQLITE] Backup pre-migration validado (quick_check=ok): ${bkp}`);
      }
      const insertMig = db.prepare(`
        INSERT INTO schema_migrations (version, name, applied_at, duration_ms, checksum)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(version) DO UPDATE SET
          name = excluded.name,
          applied_at = excluded.applied_at,
          duration_ms = excluded.duration_ms,
          checksum = excluded.checksum
      `);
      for (const mig of pending) {
        const t0 = Date.now();
        const checksum = crypto.createHash('sha256').update(mig.sql).digest('hex').slice(0, 16);
        db.exec('BEGIN IMMEDIATE;');
        try {
          db.exec(mig.sql);
          const dur = Math.max(0, Date.now() - t0);
          insertMig.run(mig.version, mig.name, new Date().toISOString(), dur, checksum);
          db.exec(`PRAGMA user_version = ${Number(mig.version)};`);
          db.exec('COMMIT;');
        } catch (err) {
          try {
            db.exec('ROLLBACK;');
          } catch {}
          throw new Error(`Migration v${mig.version} (${mig.name}) falhou: ${err?.message || err}`);
        }
      }
    }
    const finalUv = Number(db.prepare('PRAGMA user_version;').get()?.user_version || 0);
    this.schemaVersion = finalUv;
    try {
      db.prepare('SELECT COUNT(*) AS cnt FROM onu_search_fts LIMIT 1').get();
      this.ftsAvailable = true;
    } catch {
      this.ftsAvailable = false;
    }
  }

  _init() {
    if (process.env.PARKSNM_DISABLE_SQLITE === '1') {
      return;
    }
    if (!DatabaseSync) {
      console.error(
        `[ParksNM][CRITICAL] Módulo embutido node:sqlite indisponível no Node ${process.version}. Requer Node >= 22.13 (recomendado Node 24 LTS). Persistência operando em json-fallback degradado.`
      );
      return;
    }
    let db = null;
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      db = new DatabaseSync(this.dbPath);
      db.exec('PRAGMA busy_timeout = 5000;');
      const jmRow = db.prepare('PRAGMA journal_mode = WAL;').get();
      db.exec('PRAGMA synchronous = NORMAL;');
      db.exec('PRAGMA temp_store = MEMORY;');
      db.exec('PRAGMA foreign_keys = ON;');
      db.exec('PRAGMA wal_autocheckpoint = 1000;');
      db.exec('PRAGMA journal_size_limit = 67108864;');
      db.exec('PRAGMA cache_size = -32768;');

      this._runMigrations(db);
      this._ensureAdditiveInventoryColumns(db);

      this.db = db;
      this.available = true;
      this.engine = 'sqlite-wal';
      this.walActive = String(jmRow?.journal_mode || '').toLowerCase() === 'wal';
      this._prepareStatements();
      this._hydrateBootCaches();
      this._maybeRunV4PingPongPurge();
      this._scheduleV5LeanCleanup();
      this._scheduleBackfillIfNeeded();
    } catch (err) {
      this.lastInitError = err?.message || String(err);
      console.error(`[ParksNM][SQLITE_CRITICAL] Falha ao inicializar SQLite em ${this.dbPath}: ${this.lastInitError}`);
      try {
        if (db) db.close();
      } catch {}
      this.db = null;
      this.available = false;
      this.engine = 'json-fallback';
      this.walActive = false;
      if (process.env.UNM_REQUIRE_SQLITE === '1') {
        throw err;
      }
    }
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {}
    }
    this.db = null;
    this.available = false;
    instances.delete(path.resolve(String(this.dataDir || '.')));
  }

  _prepareStatements() {
    const db = this.db;
    this._stmts = {
      getMeta: db.prepare('SELECT value, updated_at FROM kv_meta WHERE key = ?'),
      setMeta: db.prepare(
        'INSERT INTO kv_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      ),
      upsertOlt: db.prepare(
        'INSERT INTO olt_cache (olt_id, summary_json, updated_at, seq) VALUES (?, ?, ?, ?) ON CONFLICT(olt_id) DO UPDATE SET summary_json = excluded.summary_json, updated_at = excluded.updated_at, seq = excluded.seq'
      ),
      deleteOlt: db.prepare('DELETE FROM olt_cache WHERE olt_id = ?'),
      deleteOltPons: db.prepare('DELETE FROM pon_cache WHERE olt_id = ?'),
      upsertPon: db.prepare(
        'INSERT INTO pon_cache (olt_id, iface, detail_json, collected_at, seq) VALUES (?, ?, ?, ?, ?) ON CONFLICT(olt_id, iface) DO UPDATE SET detail_json = excluded.detail_json, collected_at = excluded.collected_at, seq = excluded.seq'
      ),
      allOlts: db.prepare('SELECT olt_id, summary_json, updated_at, seq FROM olt_cache'),
      allPons: db.prepare('SELECT olt_id, iface, detail_json, collected_at, seq FROM pon_cache'),
      upsertOnu: db.prepare(
        'INSERT INTO onu_records (serial_key, record_json, last_seen_at, seq) VALUES (?, ?, ?, ?) ON CONFLICT(serial_key) DO UPDATE SET record_json = excluded.record_json, last_seen_at = excluded.last_seen_at, seq = excluded.seq'
      ),
      deleteOnu: db.prepare('DELETE FROM onu_records WHERE serial_key = ?'),
      allOnus: db.prepare('SELECT serial_key, record_json, seq FROM onu_records'),
      upsertAux: db.prepare(
        'INSERT INTO onu_aux (bucket, item_key, payload_json, updated_at, seq) VALUES (?, ?, ?, ?, ?) ON CONFLICT(bucket, item_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, seq = excluded.seq'
      ),
      deleteAuxBucket: db.prepare('DELETE FROM onu_aux WHERE bucket = ?'),
      deleteAuxItem: db.prepare('DELETE FROM onu_aux WHERE bucket = ? AND item_key = ?'),
      allAux: db.prepare('SELECT bucket, item_key, payload_json, seq FROM onu_aux'),
      upsertMaint: db.prepare(
        'INSERT INTO maintenance_jobs (id, job_json, status, scheduled_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET job_json = excluded.job_json, status = excluded.status, scheduled_at = excluded.scheduled_at, updated_at = excluded.updated_at'
      ),
      deleteMaint: db.prepare('DELETE FROM maintenance_jobs WHERE id = ?'),
      allMaint: db.prepare('SELECT id, job_json FROM maintenance_jobs ORDER BY scheduled_at DESC LIMIT 500'),
      upsertAlarm: db.prepare(
        'INSERT INTO alarm_events (id, alarm_json, created_at, resolved_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET alarm_json = excluded.alarm_json, resolved_at = excluded.resolved_at'
      ),
      allAlarms: db.prepare('SELECT id, alarm_json FROM alarm_events ORDER BY created_at DESC LIMIT 1000'),
      upsertOutage: db.prepare(
        'INSERT INTO outage_incidents (id, scope_key, kind, severity, olt_id, iface, active, started_at, updated_at, resolved_at, incident_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, severity = excluded.severity, active = excluded.active, updated_at = excluded.updated_at, resolved_at = excluded.resolved_at, incident_json = excluded.incident_json'
      ),
      allOutages: db.prepare('SELECT id, incident_json FROM outage_incidents ORDER BY updated_at DESC LIMIT 600'),
      upsertDropEvent: db.prepare(
        'INSERT INTO onu_drop_events (id, serial, olt_id, iface, dropped_at, recovered_at, root_cause, incident_id, event_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET recovered_at = excluded.recovered_at, root_cause = excluded.root_cause, incident_id = excluded.incident_id, event_json = excluded.event_json'
      ),
      deleteDropEventStmt: db.prepare('DELETE FROM onu_drop_events WHERE id = ?'),
      allDropEvents: db.prepare('SELECT id, event_json FROM onu_drop_events ORDER BY dropped_at DESC LIMIT 1500'),
      pruneDropEventsStmt: db.prepare('DELETE FROM onu_drop_events WHERE dropped_at < ?'),
      pruneExcessDropEventsStmt: db.prepare(
        'DELETE FROM onu_drop_events WHERE id IN (SELECT id FROM onu_drop_events ORDER BY dropped_at DESC LIMIT -1 OFFSET ?)'
      ),
      pruneAlarmsStmt: db.prepare('DELETE FROM alarm_events WHERE created_at < ?'),
      pruneExcessAlarmsStmt: db.prepare(
        'DELETE FROM alarm_events WHERE id IN (SELECT id FROM alarm_events ORDER BY created_at DESC LIMIT -1 OFFSET ?)'
      ),
      pruneClosedPossibleOutagesStmt: db.prepare(
        "DELETE FROM outage_incidents WHERE active = 0 AND kind LIKE 'possible_%' AND updated_at < ?"
      ),
      pruneOutagesStmt: db.prepare('DELETE FROM outage_incidents WHERE active = 0 AND updated_at < ?'),
      countOutages: db.prepare('SELECT COUNT(*) AS cnt FROM outage_incidents'),
      countActiveOutages: db.prepare('SELECT COUNT(*) AS cnt FROM outage_incidents WHERE active = 1'),
      countDropEvents: db.prepare('SELECT COUNT(*) AS cnt FROM onu_drop_events'),
      getKnownUserStmt: db.prepare('SELECT * FROM known_users WHERE username = ?'),
      listKnownUsersStmt: db.prepare('SELECT * FROM known_users ORDER BY last_login_at DESC'),
      upsertKnownUserLoginStmt: db.prepare(`
        INSERT INTO known_users (
          username, display_name, first_login_at, last_login_at, login_count,
          last_origin_role, last_client_ip, last_workstation_host, last_workstation_user,
          last_validated_olt, access_status, notes, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', '', ?)
        ON CONFLICT(username) DO UPDATE SET
          last_login_at = CASE WHEN excluded.last_login_at > known_users.last_login_at THEN excluded.last_login_at ELSE known_users.last_login_at END,
          first_login_at = CASE WHEN excluded.first_login_at < known_users.first_login_at THEN excluded.first_login_at ELSE known_users.first_login_at END,
          login_count = known_users.login_count + ?,
          last_origin_role = CASE WHEN excluded.last_origin_role != '' THEN excluded.last_origin_role ELSE known_users.last_origin_role END,
          last_client_ip = CASE WHEN excluded.last_client_ip != '' THEN excluded.last_client_ip ELSE known_users.last_client_ip END,
          last_workstation_host = CASE WHEN excluded.last_workstation_host != '' THEN excluded.last_workstation_host ELSE known_users.last_workstation_host END,
          last_workstation_user = CASE WHEN excluded.last_workstation_user != '' THEN excluded.last_workstation_user ELSE known_users.last_workstation_user END,
          last_validated_olt = CASE WHEN excluded.last_validated_olt != '' THEN excluded.last_validated_olt ELSE known_users.last_validated_olt END,
          updated_at = excluded.updated_at
      `),
      updateKnownUserAccessStmt: db.prepare(`
        INSERT INTO known_users (
          username, display_name, first_login_at, last_login_at, login_count,
          last_origin_role, last_client_ip, last_workstation_host, last_workstation_user,
          last_validated_olt, access_status, notes, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, 0, '', '', '', '', '', ?, ?, ?, ?)
        ON CONFLICT(username) DO UPDATE SET
          display_name = COALESCE(NULLIF(excluded.display_name, ''), known_users.display_name),
          access_status = excluded.access_status,
          notes = excluded.notes,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `),
      countKnownUsers: db.prepare('SELECT COUNT(*) AS cnt FROM known_users'),
      upsertVoalleCacheStmt: db.prepare(`
        INSERT INTO voalle_cache (
          cache_key, serial_key, pppoe_key, contract_id, client_name,
          payload_json, updated_at, updated_by, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          serial_key = CASE WHEN excluded.serial_key != '' THEN excluded.serial_key ELSE voalle_cache.serial_key END,
          pppoe_key = CASE WHEN excluded.pppoe_key != '' THEN excluded.pppoe_key ELSE voalle_cache.pppoe_key END,
          contract_id = CASE WHEN excluded.contract_id != '' THEN excluded.contract_id ELSE voalle_cache.contract_id END,
          client_name = CASE WHEN excluded.client_name != '' THEN excluded.client_name ELSE voalle_cache.client_name END,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by,
          source = excluded.source
      `),
      listVoalleCacheStmt: db.prepare(
        'SELECT cache_key, serial_key, pppoe_key, contract_id, client_name, payload_json, updated_at, updated_by, source FROM voalle_cache ORDER BY updated_at DESC LIMIT ?'
      ),
      deleteVoalleCacheOlderStmt: db.prepare('DELETE FROM voalle_cache WHERE updated_at < ?'),
      countVoalleCacheStmt: db.prepare('SELECT COUNT(*) AS cnt FROM voalle_cache'),
      upsertNocScriptStmt: db.prepare(`
        INSERT INTO noc_scripts (
          id, name, category, description, commands_json, variables_json,
          risk_level, allow_port_bounce, save_startup, auto_backup_before,
          created_by, updated_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          category = excluded.category,
          description = excluded.description,
          commands_json = excluded.commands_json,
          variables_json = excluded.variables_json,
          risk_level = excluded.risk_level,
          allow_port_bounce = excluded.allow_port_bounce,
          save_startup = excluded.save_startup,
          auto_backup_before = excluded.auto_backup_before,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `),
      listNocScriptsStmt: db.prepare('SELECT * FROM noc_scripts ORDER BY updated_at DESC LIMIT 300'),
      deleteNocScriptStmt: db.prepare('DELETE FROM noc_scripts WHERE id = ?'),
      insertSignalSampleStmt: db.prepare(`
        INSERT INTO onu_signal_history (serial_key, olt_id, iface, rx_dbm, tx_dbm, status, sampled_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getSignalHistoryStmt: db.prepare(`
        SELECT serial_key, olt_id, iface, rx_dbm, tx_dbm, status, sampled_at
        FROM onu_signal_history
        WHERE serial_key = ?
        ORDER BY sampled_at DESC
        LIMIT ?
      `),
      pruneSignalHistoryStmt: db.prepare('DELETE FROM onu_signal_history WHERE sampled_at < ?'),
      countSignalHistoryStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_signal_history'),
      upsertChronicStmt: db.prepare(`
        INSERT INTO onu_chronic_inactive (serial_key, olt_id, iface, alias, first_inactive_at, last_active_at, days_offline, is_chronic, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial_key) DO UPDATE SET
          olt_id = excluded.olt_id,
          iface = excluded.iface,
          alias = excluded.alias,
          first_inactive_at = COALESCE(excluded.first_inactive_at, onu_chronic_inactive.first_inactive_at),
          last_active_at = COALESCE(excluded.last_active_at, onu_chronic_inactive.last_active_at),
          days_offline = excluded.days_offline,
          is_chronic = excluded.is_chronic,
          updated_at = excluded.updated_at
      `),
      listChronicActiveKeysStmt: db.prepare('SELECT serial_key FROM onu_chronic_inactive WHERE is_chronic = 1'),
      listChronicRowsStmt: db.prepare(`
        SELECT * FROM onu_chronic_inactive
        WHERE is_chronic = 1
        ORDER BY days_offline DESC, updated_at DESC
        LIMIT ?
      `),
      countChronicStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_chronic_inactive WHERE is_chronic = 1'),
      upsertPonFlapStmt: db.prepare(`
        INSERT INTO pon_flaps (scope_key, olt_id, iface, drops_1h, drops_24h, flapping_count, top_serials_json, last_flap_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_key) DO UPDATE SET
          olt_id = excluded.olt_id,
          iface = excluded.iface,
          drops_1h = excluded.drops_1h,
          drops_24h = excluded.drops_24h,
          flapping_count = excluded.flapping_count,
          top_serials_json = excluded.top_serials_json,
          last_flap_at = excluded.last_flap_at,
          updated_at = excluded.updated_at
      `),
      listPonFlapsStmt: db.prepare('SELECT * FROM pon_flaps WHERE drops_24h > 0 ORDER BY drops_24h DESC, drops_1h DESC LIMIT ?'),
      clearPonFlapsStmt: db.prepare('DELETE FROM pon_flaps'),
      upsertManualNoteStmt: db.prepare(`
        INSERT INTO manual_notes (
          id, target_type, target_key, olt_id, iface, note_type, title, body,
          is_vip, suppress_massiva, created_by, updated_by, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          target_type = excluded.target_type,
          target_key = excluded.target_key,
          olt_id = excluded.olt_id,
          iface = excluded.iface,
          note_type = excluded.note_type,
          title = excluded.title,
          body = excluded.body,
          is_vip = excluded.is_vip,
          suppress_massiva = excluded.suppress_massiva,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `),
      listManualNotesStmt: db.prepare('SELECT * FROM manual_notes ORDER BY updated_at DESC LIMIT 500'),
      deleteManualNoteStmt: db.prepare('DELETE FROM manual_notes WHERE id = ?'),

      // V2 Normalized Statements
      upsertOnuInventoryStmt: db.prepare(`
        INSERT INTO onu_inventory (
          serial_key, serial, olt_id, olt_name, gpon_iface, onu_index, alias, model, status,
          rx_dbm, olt_rssi_dbm, tx_dbm, distance_m, flow_profile, vlans_json, iphost, wan_mac,
          first_seen_at, last_seen_at, last_online_at, last_offline_at, days_inactive, is_chronic_inactive, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial_key) DO UPDATE SET
          serial = excluded.serial,
          olt_id = CASE WHEN excluded.olt_id != '' THEN excluded.olt_id ELSE onu_inventory.olt_id END,
          olt_name = CASE WHEN excluded.olt_name != '' THEN excluded.olt_name ELSE onu_inventory.olt_name END,
          gpon_iface = CASE WHEN excluded.gpon_iface != '' THEN excluded.gpon_iface ELSE onu_inventory.gpon_iface END,
          onu_index = COALESCE(excluded.onu_index, onu_inventory.onu_index),
          alias = CASE WHEN excluded.alias != '' THEN excluded.alias ELSE onu_inventory.alias END,
          model = CASE WHEN excluded.model != '' THEN excluded.model ELSE onu_inventory.model END,
          status = CASE WHEN excluded.status != 'UNKNOWN' AND excluded.status != 'INDEX' THEN excluded.status ELSE onu_inventory.status END,
          rx_dbm = COALESCE(excluded.rx_dbm, onu_inventory.rx_dbm),
          olt_rssi_dbm = COALESCE(excluded.olt_rssi_dbm, onu_inventory.olt_rssi_dbm),
          tx_dbm = COALESCE(excluded.tx_dbm, onu_inventory.tx_dbm),
          distance_m = COALESCE(excluded.distance_m, onu_inventory.distance_m),
          flow_profile = CASE WHEN excluded.flow_profile != '' THEN excluded.flow_profile ELSE onu_inventory.flow_profile END,
          vlans_json = CASE WHEN excluded.vlans_json != '[]' THEN excluded.vlans_json ELSE onu_inventory.vlans_json END,
          iphost = CASE WHEN excluded.iphost != '' THEN excluded.iphost ELSE onu_inventory.iphost END,
          wan_mac = CASE WHEN excluded.wan_mac != '' THEN excluded.wan_mac ELSE onu_inventory.wan_mac END,
          first_seen_at = CASE WHEN excluded.first_seen_at < onu_inventory.first_seen_at THEN excluded.first_seen_at ELSE onu_inventory.first_seen_at END,
          last_seen_at = CASE WHEN excluded.last_seen_at > onu_inventory.last_seen_at THEN excluded.last_seen_at ELSE onu_inventory.last_seen_at END,
          last_online_at = COALESCE(excluded.last_online_at, onu_inventory.last_online_at),
          last_offline_at = COALESCE(excluded.last_offline_at, onu_inventory.last_offline_at),
          days_inactive = excluded.days_inactive,
          is_chronic_inactive = excluded.is_chronic_inactive,
          updated_at = excluded.updated_at
      `),
      touchPonInventorySeenStmt: db.prepare(`
        UPDATE onu_inventory
        SET last_seen_at = ?,
            last_online_at = CASE WHEN status = 'ACTIVE' THEN ? ELSE last_online_at END,
            updated_at = ?
        WHERE olt_id = ? AND gpon_iface = ?
      `),
      updateInventoryChronicStmt: db.prepare(`
        UPDATE onu_inventory
        SET days_inactive = ?, is_chronic_inactive = ?, updated_at = ?
        WHERE serial_key = ?
      `),
      deleteOnuInventoryStmt: db.prepare('DELETE FROM onu_inventory WHERE serial_key = ?'),
      getOnuInventoryBySerialStmt: db.prepare('SELECT * FROM onu_inventory WHERE serial_key = ?'),
      countOnuInventoryStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_inventory'),
      countInventoryChronicStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_inventory WHERE is_chronic_inactive = 1'),
      listInventoryChronicKeysStmt: db.prepare('SELECT serial_key FROM onu_inventory WHERE is_chronic_inactive = 1'),

      insertOpticalHistoryStmt: db.prepare(`
        INSERT INTO onu_optical_history (
          serial_key, olt_id, gpon_iface, rx_dbm, olt_rssi_dbm, tx_dbm, status, sample_reason, sampled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getOpticalHistoryStmt: db.prepare(`
        SELECT serial_key, olt_id, gpon_iface, rx_dbm, olt_rssi_dbm, tx_dbm, status, sample_reason, sampled_at
        FROM onu_optical_history
        WHERE serial_key = ?
        ORDER BY sampled_at DESC
        LIMIT ?
      `),
      pruneOpticalHistoryStmt: db.prepare('DELETE FROM onu_optical_history WHERE sampled_at < ?'),
      countOpticalHistoryStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_optical_history'),

      insertPonEventStmt: db.prepare(`
        INSERT INTO pon_events (olt_id, gpon_iface, event_type, affected_count, details_json, occurred_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      prunePonEventsStmt: db.prepare('DELETE FROM pon_events WHERE occurred_at < ?'),
      clearOnuFlapsStmt: db.prepare('DELETE FROM onu_flaps'),
      upsertOnuFlapStmt: db.prepare(`
        INSERT INTO onu_flaps (
          serial_key, olt_id, gpon_iface, alias, flaps_1h, flaps_24h, flaps_7d, last_drop_at, last_recover_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial_key) DO UPDATE SET
          olt_id = excluded.olt_id,
          gpon_iface = excluded.gpon_iface,
          alias = excluded.alias,
          flaps_1h = excluded.flaps_1h,
          flaps_24h = excluded.flaps_24h,
          flaps_7d = excluded.flaps_7d,
          last_drop_at = excluded.last_drop_at,
          last_recover_at = excluded.last_recover_at,
          updated_at = excluded.updated_at
      `),

      upsertVoalleContractStmt: db.prepare(`
        INSERT INTO voalle_contracts_cache (
          cache_key, contract_id, client_id, auth_contract_id, client_name, cpf_cnpj_hash,
          contract_status_norm, erp_status_raw, plan_name, login_pppoe, serial_key, mac_addr,
          cto_code, address, neighborhood, city, open_tickets_count, last_ticket_protocol,
          payload_json, updated_at, updated_by, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          contract_id = CASE WHEN excluded.contract_id != '' THEN excluded.contract_id ELSE voalle_contracts_cache.contract_id END,
          client_id = CASE WHEN excluded.client_id != '' THEN excluded.client_id ELSE voalle_contracts_cache.client_id END,
          auth_contract_id = CASE WHEN excluded.auth_contract_id != '' THEN excluded.auth_contract_id ELSE voalle_contracts_cache.auth_contract_id END,
          client_name = CASE WHEN excluded.client_name != '' THEN excluded.client_name ELSE voalle_contracts_cache.client_name END,
          cpf_cnpj_hash = CASE WHEN excluded.cpf_cnpj_hash != '' THEN excluded.cpf_cnpj_hash ELSE voalle_contracts_cache.cpf_cnpj_hash END,
          contract_status_norm = CASE WHEN excluded.contract_status_norm != 'unknown' THEN excluded.contract_status_norm ELSE voalle_contracts_cache.contract_status_norm END,
          erp_status_raw = CASE WHEN excluded.erp_status_raw != '' THEN excluded.erp_status_raw ELSE voalle_contracts_cache.erp_status_raw END,
          plan_name = CASE WHEN excluded.plan_name != '' THEN excluded.plan_name ELSE voalle_contracts_cache.plan_name END,
          login_pppoe = CASE WHEN excluded.login_pppoe != '' THEN excluded.login_pppoe ELSE voalle_contracts_cache.login_pppoe END,
          serial_key = CASE WHEN excluded.serial_key != '' THEN excluded.serial_key ELSE voalle_contracts_cache.serial_key END,
          mac_addr = CASE WHEN excluded.mac_addr != '' THEN excluded.mac_addr ELSE voalle_contracts_cache.mac_addr END,
          cto_code = CASE WHEN excluded.cto_code != '' THEN excluded.cto_code ELSE voalle_contracts_cache.cto_code END,
          address = CASE WHEN excluded.address != '' THEN excluded.address ELSE voalle_contracts_cache.address END,
          neighborhood = CASE WHEN excluded.neighborhood != '' THEN excluded.neighborhood ELSE voalle_contracts_cache.neighborhood END,
          city = CASE WHEN excluded.city != '' THEN excluded.city ELSE voalle_contracts_cache.city END,
          open_tickets_count = excluded.open_tickets_count,
          last_ticket_protocol = CASE WHEN excluded.last_ticket_protocol != '' THEN excluded.last_ticket_protocol ELSE voalle_contracts_cache.last_ticket_protocol END,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by,
          source = excluded.source
      `),
      listVoalleContractsStmt: db.prepare('SELECT * FROM voalle_contracts_cache ORDER BY updated_at DESC LIMIT ?'),
      countVoalleContractsStmt: db.prepare('SELECT COUNT(*) AS cnt FROM voalle_contracts_cache'),
      deleteVoalleContractsOlderStmt: db.prepare('DELETE FROM voalle_contracts_cache WHERE updated_at < ?'),

      upsertOnuVoalleLinkStmt: db.prepare(`
        INSERT INTO onu_voalle_link (
          serial_key, contract_cache_key, contract_id, match_method, confidence_score, manual_override, linked_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial_key) DO UPDATE SET
          contract_cache_key = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.contract_cache_key ELSE excluded.contract_cache_key END,
          contract_id = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.contract_id ELSE excluded.contract_id END,
          match_method = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.match_method ELSE excluded.match_method END,
          confidence_score = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.confidence_score ELSE excluded.confidence_score END,
          manual_override = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN 1 ELSE excluded.manual_override END,
          linked_by = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.linked_by ELSE excluded.linked_by END,
          updated_at = CASE WHEN onu_voalle_link.manual_override = 1 AND excluded.manual_override = 0 THEN onu_voalle_link.updated_at ELSE excluded.updated_at END
      `),
      forceOnuVoalleLinkStmt: db.prepare(`
        INSERT INTO onu_voalle_link (
          serial_key, contract_cache_key, contract_id, match_method, confidence_score, manual_override, linked_by, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(serial_key) DO UPDATE SET
          contract_cache_key = excluded.contract_cache_key,
          contract_id = excluded.contract_id,
          match_method = excluded.match_method,
          confidence_score = excluded.confidence_score,
          manual_override = excluded.manual_override,
          linked_by = excluded.linked_by,
          updated_at = excluded.updated_at
      `),
      deleteOnuVoalleLinkStmt: db.prepare('DELETE FROM onu_voalle_link WHERE serial_key = ?'),
      getOnuVoalleLinkJoinedStmt: db.prepare(`
        SELECT l.*, c.client_name, c.contract_status_norm, c.erp_status_raw, c.plan_name,
               c.login_pppoe, c.cto_code, c.address, c.neighborhood, c.city,
               c.open_tickets_count, c.last_ticket_protocol, c.payload_json
        FROM onu_voalle_link l
        LEFT JOIN voalle_contracts_cache c ON c.cache_key = l.contract_cache_key
        WHERE l.serial_key = ?
      `),
      countOnuVoalleLinksStmt: db.prepare('SELECT COUNT(*) AS cnt FROM onu_voalle_link'),

      upsertManualAnnotationStmt: db.prepare(`
        INSERT INTO manual_annotations (
          id, scope_type, scope_key, olt_id, gpon_iface, cto_caixa, note_type, title, content,
          tags_json, vip, ignore_in_massiva, expires_at, created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          scope_type = excluded.scope_type,
          scope_key = excluded.scope_key,
          olt_id = excluded.olt_id,
          gpon_iface = excluded.gpon_iface,
          cto_caixa = excluded.cto_caixa,
          note_type = excluded.note_type,
          title = excluded.title,
          content = excluded.content,
          tags_json = excluded.tags_json,
          vip = excluded.vip,
          ignore_in_massiva = excluded.ignore_in_massiva,
          expires_at = excluded.expires_at,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `),
      listManualAnnotationsStmt: db.prepare('SELECT * FROM manual_annotations ORDER BY updated_at DESC LIMIT 2000'),
      deleteManualAnnotationStmt: db.prepare('DELETE FROM manual_annotations WHERE id = ?'),

      upsertFindingStmt: db.prepare(`
        INSERT INTO analysis_findings (
          finding_key, scope_type, scope_key, olt_id, gpon_iface, serial_key, category, severity,
          title, facts_json, hypothesis_json, state, occurrences_count, first_seen_at, last_seen_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, NULL)
        ON CONFLICT(finding_key) DO UPDATE SET
          olt_id = excluded.olt_id,
          gpon_iface = excluded.gpon_iface,
          serial_key = excluded.serial_key,
          severity = excluded.severity,
          title = excluded.title,
          facts_json = excluded.facts_json,
          hypothesis_json = excluded.hypothesis_json,
          state = CASE
            WHEN analysis_findings.state = 'suppressed' THEN 'suppressed'
            WHEN analysis_findings.state = 'acknowledged' THEN 'acknowledged'
            ELSE 'open'
          END,
          occurrences_count = analysis_findings.occurrences_count + 1,
          last_seen_at = excluded.last_seen_at,
          resolved_at = CASE WHEN analysis_findings.state = 'resolved' THEN NULL ELSE analysis_findings.resolved_at END
      `),
      resolveFindingByKeyStmt: db.prepare(`
        UPDATE analysis_findings
        SET state = 'resolved', resolved_at = ?
        WHERE finding_key = ? AND state IN ('open', 'acknowledged')
      `),
      ackFindingByIdStmt: db.prepare(`
        UPDATE analysis_findings
        SET state = 'acknowledged', ack_by = ?, ack_at = ?
        WHERE (CAST(id AS TEXT) = ? OR finding_key = ?) AND state != 'resolved'
      `),
      pruneResolvedFindingsStmt: db.prepare("DELETE FROM analysis_findings WHERE state = 'resolved' AND resolved_at < ?"),
      countOpenFindingsStmt: db.prepare("SELECT COUNT(*) AS cnt FROM analysis_findings WHERE state IN ('open', 'acknowledged')"),

      upsertExternalIncidentStmt: db.prepare(`
        INSERT INTO external_incidents_cache (
          incident_key, source, external_id, category, status, city, olt_hint, pon_hint,
          affected_count, restored_count, started_at, payload_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(incident_key) DO UPDATE SET
          category = excluded.category,
          status = excluded.status,
          city = excluded.city,
          olt_hint = excluded.olt_hint,
          pon_hint = excluded.pon_hint,
          affected_count = excluded.affected_count,
          restored_count = excluded.restored_count,
          started_at = COALESCE(excluded.started_at, external_incidents_cache.started_at),
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `),

      insertOltHealthStmt: db.prepare(`
        INSERT INTO olt_health_history (
          olt_id, olt_name, reachable, latency_ms, cpu_pct, ram_pct, temp_c,
          total_onus, online_onus, offline_onus, invalid_onus, unconf_onus,
          rx_mbps, tx_mbps, sample_reason, sampled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      insertOltEventStmt: db.prepare(`
        INSERT INTO olt_events (olt_id, olt_name, event_type, severity, details_json, occurred_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `),
      pruneOltHealthStmt: db.prepare('DELETE FROM olt_health_history WHERE sampled_at < ?'),
      pruneOltEventsStmt: db.prepare('DELETE FROM olt_events WHERE occurred_at < ?'),
      insertOnuErrorStmt: db.prepare(`
        INSERT INTO onu_error_history (
          serial_key, olt_id, gpon_iface, bip8_errors, fec_corrected, fec_uncorrected,
          ploam_crc, omci_crc, eth_rx_errors, eth_tx_errors, eth_dropped,
          bip8_delta, fec_uncorr_delta, crc_delta, sample_reason, sampled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      insertPonErrorStmt: db.prepare(`
        INSERT INTO pon_error_history (
          olt_id, gpon_iface, input_errors, output_errors, input_dropped,
          rx_kbps, tx_kbps, sfp_temp_c, sfp_tx_dbm,
          delta_in_err, delta_out_err, delta_drop, sampled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      pruneOnuErrorStmt: db.prepare('DELETE FROM onu_error_history WHERE sampled_at < ?'),
      prunePonErrorStmt: db.prepare('DELETE FROM pon_error_history WHERE sampled_at < ?')
    };

    if (this.ftsAvailable) {
      this._stmts.deleteFtsBySerialStmt = db.prepare('DELETE FROM onu_search_fts WHERE serial_key = ?');
      this._stmts.insertFtsRowStmt = db.prepare(`
        INSERT INTO onu_search_fts (
          serial_key, serial, olt_id, olt_name, gpon_iface, alias,
          customer_name, contract_id, pppoe_login, cto_caixa, macs, tags, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
    }
  }

  _hydrateBootCaches() {
    this._refreshChronicSet();
    if (!this.available || !this.db) return;
    try {
      const latestOpt = this.db
        .prepare(`
          SELECT serial_key, rx_dbm, olt_rssi_dbm, status, sampled_at
          FROM onu_optical_history
          WHERE id IN (SELECT MAX(id) FROM onu_optical_history GROUP BY serial_key)
        `)
        .all();
      for (const r of latestOpt) {
        const tsMs = Date.parse(r.sampled_at || '') || 0;
        if (r.serial_key && tsMs > 0) {
          this._lastSigSample.set(String(r.serial_key).toLowerCase(), {
            tsMs,
            rx: r.rx_dbm ?? null,
            rssi: r.olt_rssi_dbm ?? null,
            status: r.status || ''
          });
        }
      }
      if (this._lastSigSample.size === 0) {
        const legacyOpt = this.db
          .prepare(`
            SELECT serial_key, rx_dbm, status, sampled_at
            FROM onu_signal_history
            WHERE id IN (SELECT MAX(id) FROM onu_signal_history GROUP BY serial_key)
          `)
          .all();
        for (const r of legacyOpt) {
          const tsMs = Date.parse(r.sampled_at || '') || 0;
          if (r.serial_key && tsMs > 0) {
            this._lastSigSample.set(String(r.serial_key).toLowerCase(), {
              tsMs,
              rx: r.rx_dbm ?? null,
              rssi: null,
              status: r.status || ''
            });
          }
        }
      }
    } catch {}
  }

  _scheduleBackfillIfNeeded() {
    if (!this.available || !this.db) return;
    const doneMeta = this.getMeta('v2_backfill_done');
    if (doneMeta?.value === '2') return;
    const totalOnus = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM onu_records').get()?.cnt || 0);
    const totalNotes = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM manual_notes').get()?.cnt || 0);
    const totalVoalle = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM voalle_cache').get()?.cnt || 0);
    const totalSig = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM onu_signal_history').get()?.cnt || 0);
    if (totalOnus === 0 && totalNotes === 0 && totalVoalle === 0 && totalSig === 0) {
      this.setMeta('v2_backfill_done', '2');
      return;
    }
    if (totalOnus + totalNotes + totalVoalle <= 1500) {
      this.ensureBackfillComplete();
      return;
    }
    this._backfillRunning = true;
    this._backfillPromise = this._runBackfillChunkedAsync(400).finally(() => {
      this._backfillRunning = false;
    });
  }

  _mapLegacyOnuRecordToInventory(serialKey, rec, chronicMap) {
    const nowIso = new Date().toISOString();
    const sKey = String(serialKey || rec?.serial || '').trim().toLowerCase();
    const ch = chronicMap ? chronicMap.get(sKey) : null;
    const status = String(rec?.status || 'UNKNOWN').toUpperCase();
    const vlansArr = Array.isArray(rec?.vlans) ? rec.vlans : [];
    const daysInact = ch ? Number(ch.days_offline || 0) : 0;
    const isChronic = ch ? (ch.is_chronic ? 1 : 0) : 0;
    return [
      sKey,
      String(rec?.serial || serialKey || sKey),
      String(rec?.oltId || ch?.olt_id || ''),
      String(rec?.oltName || ''),
      String(rec?.iface || ch?.iface || ''),
      rec?.onuIndex !== undefined && rec?.onuIndex !== null ? Number(rec.onuIndex) : null,
      String(rec?.alias || ch?.alias || ''),
      String(rec?.model || ''),
      status,
      typeof rec?.powerLevelDbm === 'number' && Number.isFinite(rec.powerLevelDbm) ? rec.powerLevelDbm : null,
      typeof rec?.rssiDbm === 'number' && Number.isFinite(rec.rssiDbm) ? rec.rssiDbm : null,
      typeof rec?.txDbm === 'number' && Number.isFinite(rec.txDbm) ? rec.txDbm : null,
      typeof rec?.distanceM === 'number' && Number.isFinite(rec.distanceM) ? rec.distanceM : null,
      String(rec?.flowProfile || ''),
      JSON.stringify(vlansArr),
      String(rec?.iphost || ''),
      String(rec?.wanMac || ''),
      String(rec?.firstSeenAt || rec?.lastSeenAt || nowIso),
      String(rec?.lastSeenAt || nowIso),
      rec?.lastActiveAt || (status === 'ACTIVE' ? rec?.lastSeenAt || nowIso : null),
      rec?.lastInactiveAt || ch?.first_inactive_at || null,
      daysInact,
      isChronic,
      nowIso
    ];
  }

  _backfillStaticTablesSync() {
    const db = this.db;
    const nowIso = new Date().toISOString();
    const notes = db.prepare('SELECT * FROM manual_notes').all();
    if (notes.length > 0) {
      this.runTransaction((stmts) => {
        for (const n of notes) {
          const scopeType = String(n.target_type || 'onu').toLowerCase();
          const scopeKey = String(n.target_key || '');
          const ctoCaixa = scopeType === 'cto' ? scopeKey : '';
          stmts.upsertManualAnnotationStmt.run(
            String(n.id),
            scopeType,
            scopeKey,
            String(n.olt_id || ''),
            String(n.iface || ''),
            ctoCaixa,
            String(n.note_type || 'note'),
            String(n.title || ''),
            String(n.body || ''),
            '[]',
            n.is_vip ? 1 : 0,
            n.suppress_massiva ? 1 : 0,
            null,
            String(n.created_by || ''),
            String(n.updated_by || ''),
            String(n.created_at || nowIso),
            String(n.updated_at || nowIso)
          );
        }
      });
      this._manualNotesCache = null;
    }

    const vRows = db.prepare('SELECT * FROM voalle_cache').all();
    for (let i = 0; i < vRows.length; i += 400) {
      const slice = vRows.slice(i, i + 400);
      this.runTransaction((stmts) => {
        for (const r of slice) {
          let p = {};
          try {
            p = JSON.parse(r.payload_json || '{}');
          } catch {}
          const rawStatus = String(p.contractStatus || p.erpStatusRaw || p.status || '');
          const normStatus = normalizeContractStatus(p.contractStatusNorm || rawStatus);
          const cpfHash = p.cpfCnpjHash || (p.cpfCnpj ? sha256Short(compactKey(p.cpfCnpj)) : '');
          stmts.upsertVoalleContractStmt.run(
            String(r.cache_key),
            String(r.contract_id || p.contractId || ''),
            String(p.clientId || ''),
            String(p.authContractId || p.connectionId || ''),
            String(r.client_name || p.clientName || ''),
            cpfHash,
            normStatus,
            rawStatus,
            String(p.planName || p.serviceTitle || ''),
            String(r.pppoe_key || p.pppoeLogin || p.loginPppoe || ''),
            compactKey(r.serial_key || p.onuSerial || p.serial || ''),
            compactKey(p.mac || p.macAddr || ''),
            String(p.cto || p.ctoCode || p.splitter || ''),
            String(p.address || ''),
            String(p.neighborhood || ''),
            String(p.city || ''),
            Number(p.openTicketsCount || 0),
            String(p.lastTicketProtocol || ''),
            r.payload_json || '{}',
            String(r.updated_at || nowIso),
            String(r.updated_by || ''),
            String(r.source || 'voalle')
          );
        }
      });
    }

    const curOptCnt = Number(this._stmts.countOpticalHistoryStmt.get()?.cnt || 0);
    if (curOptCnt === 0) {
      db.exec(`
        INSERT INTO onu_optical_history (serial_key, olt_id, gpon_iface, rx_dbm, olt_rssi_dbm, tx_dbm, status, sample_reason, sampled_at)
        SELECT serial_key, olt_id, iface, rx_dbm, NULL, tx_dbm, COALESCE(status, ''), 'migrated_v1', sampled_at
        FROM onu_signal_history
        ORDER BY id ASC
      `);
    }
  }

  ensureBackfillComplete() {
    if (!this.available || !this.db) return false;
    if (this.getMeta('v2_backfill_done')?.value === '2') return true;
    this._backfillStaticTablesSync();
    const chronicMap = new Map();
    for (const c of this.db.prepare('SELECT * FROM onu_chronic_inactive').all()) {
      if (c.serial_key) chronicMap.set(String(c.serial_key).toLowerCase(), c);
    }
    const onus = this.db.prepare('SELECT serial_key, record_json FROM onu_records').all();
    for (let i = 0; i < onus.length; i += 400) {
      const chunk = onus.slice(i, i + 400);
      this.runTransaction((stmts) => {
        for (const r of chunk) {
          let rec = null;
          try {
            rec = JSON.parse(r.record_json);
          } catch {}
          if (!rec) continue;
          const args = this._mapLegacyOnuRecordToInventory(r.serial_key, rec, chronicMap);
          stmts.upsertOnuInventoryStmt.run(...args);
        }
      });
    }
    this.recomputeOnuVoalleLinks();
    this.rebuildSearchFts();
    this._hydrateBootCaches();
    this.setMeta('v2_backfill_done', '2');
    return true;
  }

  async _runBackfillChunkedAsync(chunkSize = 400) {
    if (!this.available || !this.db) return;
    const yieldLoop = () => new Promise((resolve) => setImmediate(resolve));
    this._backfillStaticTablesSync();
    await yieldLoop();
    if (!this.available || !this.db) return;
    const chronicMap = new Map();
    for (const c of this.db.prepare('SELECT * FROM onu_chronic_inactive').all()) {
      if (c.serial_key) chronicMap.set(String(c.serial_key).toLowerCase(), c);
    }
    const onus = this.db.prepare('SELECT serial_key, record_json FROM onu_records').all();
    for (let i = 0; i < onus.length; i += chunkSize) {
      if (!this.available || !this.db) return;
      if (this.getMeta('v2_backfill_done')?.value === '2') return;
      const chunk = onus.slice(i, i + chunkSize);
      this.runTransaction((stmts) => {
        for (const r of chunk) {
          let rec = null;
          try {
            rec = JSON.parse(r.record_json);
          } catch {}
          if (!rec) continue;
          const args = this._mapLegacyOnuRecordToInventory(r.serial_key, rec, chronicMap);
          stmts.upsertOnuInventoryStmt.run(...args);
        }
      });
      await yieldLoop();
    }
    if (!this.available || !this.db) return;
    this.recomputeOnuVoalleLinks();
    await yieldLoop();
    if (!this.available || !this.db) return;
    this.rebuildSearchFts();
    this._hydrateBootCaches();
    this.setMeta('v2_backfill_done', '2');
  }

  runTransaction(fn) {
    if (!this.available || !this.db) return false;
    const t0 = performance.now();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      fn(this._stmts, this.db);
      this.db.exec('COMMIT;');
      this._recordQueryLatency(performance.now() - t0);
      return true;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {}
      throw err;
    }
  }

  getMeta(key) {
    if (!this.available) return null;
    try {
      return this._stmts.getMeta.get(String(key)) || null;
    } catch {
      return null;
    }
  }

  setMeta(key, value) {
    if (!this.available) return false;
    try {
      this._stmts.setMeta.run(String(key), String(value ?? ''), Date.now());
      return true;
    } catch {
      return false;
    }
  }

  checkpoint() {
    if (!this.available || !this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    } catch {}
  }

  // --- V2 ONU Inventory & FTS5 ---
  upsertOnuInventoryFromTracker(serialKey, rec, syncFts = true) {
    if (!this.available || !serialKey || !rec) return false;
    try {
      const sKey = String(serialKey).trim().toLowerCase();
      const isCh = this._chronicSet.has(sKey) ? 1 : 0;
      const nowIso = new Date().toISOString();
      const status = String(rec.status || 'UNKNOWN').toUpperCase();
      const lastOnline = rec.lastActiveAt || (status === 'ACTIVE' ? rec.lastSeenAt || nowIso : null);
      const lastOffline = rec.lastInactiveAt || (status === 'INACTIVE' || status === 'INVALID' ? rec.lastSeenAt || null : null);
      let daysInactive = 0;
      if (status !== 'ACTIVE') {
        const refMs = Date.parse(lastOnline || rec.firstSeenAt || '') || 0;
        if (refMs > 0) daysInactive = Math.max(0, Number(((Date.now() - refMs) / 86400000).toFixed(2)));
      }
      this._stmts.upsertOnuInventoryStmt.run(
        sKey,
        String(rec.serial || serialKey),
        String(rec.oltId || ''),
        String(rec.oltName || ''),
        String(rec.iface || ''),
        rec.onuIndex !== undefined && rec.onuIndex !== null ? Number(rec.onuIndex) : null,
        String(rec.alias || ''),
        String(rec.model || ''),
        status,
        typeof rec.powerLevelDbm === 'number' && Number.isFinite(rec.powerLevelDbm) ? rec.powerLevelDbm : null,
        typeof rec.rssiDbm === 'number' && Number.isFinite(rec.rssiDbm) ? rec.rssiDbm : null,
        typeof rec.txDbm === 'number' && Number.isFinite(rec.txDbm) ? rec.txDbm : null,
        typeof rec.distanceM === 'number' && Number.isFinite(rec.distanceM) ? rec.distanceM : null,
        String(rec.flowProfile || ''),
        JSON.stringify(Array.isArray(rec.vlans) ? rec.vlans : []),
        String(rec.iphost || ''),
        String(rec.wanMac || ''),
        String(rec.firstSeenAt || rec.lastSeenAt || nowIso),
        String(rec.lastSeenAt || nowIso),
        lastOnline,
        lastOffline,
        daysInactive,
        isCh,
        nowIso
      );
      if (syncFts && this.ftsAvailable) {
        this.refreshFtsForSerial(sKey, rec);
      }
      return true;
    } catch {
      return false;
    }
  }

  touchPonInventorySeenBatch(ponTouches = []) {
    if (!this.available || !Array.isArray(ponTouches) || ponTouches.length === 0) return 0;
    let count = 0;
    try {
      this.runTransaction((stmts) => {
        for (const t of ponTouches) {
          if (!t?.oltId || !t?.iface) continue;
          const iso = String(t.ts || new Date().toISOString());
          stmts.touchPonInventorySeenStmt.run(iso, iso, iso, String(t.oltId), String(t.iface));
          count++;
        }
      });
    } catch {}
    return count;
  }

  getOnuInventoryBySerial(serial) {
    if (!this.available || !serial) return null;
    try {
      const sKey = String(serial).trim().toLowerCase();
      const r = this._stmts.getOnuInventoryBySerialStmt.get(sKey);
      return r ? this._mapOnuInventoryRow(r) : null;
    } catch {
      return null;
    }
  }

  _mapOnuInventoryRow(r) {
    let vlans = [];
    try {
      vlans = JSON.parse(r.vlans_json || '[]');
    } catch {}
    return {
      serialKey: r.serial_key,
      serial: r.serial,
      oltId: r.olt_id,
      oltName: r.olt_name,
      gponIface: r.gpon_iface,
      iface: r.gpon_iface,
      onuIndex: r.onu_index,
      alias: r.alias,
      model: r.model,
      status: r.status,
      rxDbm: r.rx_dbm,
      oltRssiDbm: r.olt_rssi_dbm,
      txDbm: r.tx_dbm,
      distanceM: r.distance_m,
      flowProfile: r.flow_profile,
      vlans,
      iphost: r.iphost,
      wanMac: r.wan_mac,
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      lastOnlineAt: r.last_online_at,
      lastOfflineAt: r.last_offline_at,
      daysInactive: Number(r.days_inactive || 0),
      isChronicInactive: Boolean(r.is_chronic_inactive),
      updatedAt: r.updated_at
    };
  }

  queryOnuInventory({ oltId = '', pon = '', status = '', chronic = null, q = '', limit = 200, offset = 0 } = {}) {
    if (!this.available || !this.db) return { total: 0, items: [] };
    const t0 = performance.now();
    try {
      const where = [];
      const args = [];
      if (oltId) {
        where.push('i.olt_id = ?');
        args.push(String(oltId));
      }
      if (pon) {
        where.push('LOWER(i.gpon_iface) = ?');
        args.push(String(pon).trim().toLowerCase());
      }
      if (status) {
        where.push('UPPER(i.status) = ?');
        args.push(String(status).trim().toUpperCase());
      }
      if (chronic === true || chronic === '1' || chronic === 'true') {
        where.push('i.is_chronic_inactive = 1');
      } else if (chronic === false || chronic === '0' || chronic === 'false') {
        where.push('i.is_chronic_inactive = 0');
      }
      if (q) {
        const pat = `%${String(q).trim().toLowerCase()}%`;
        where.push('(i.serial_key LIKE ? OR LOWER(i.alias) LIKE ? OR LOWER(COALESCE(c.client_name, \'\')) LIKE ? OR LOWER(COALESCE(c.cto_code, \'\')) LIKE ?)');
        args.push(pat, pat, pat, pat);
      }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(
        this.db
          .prepare(`
            SELECT COUNT(*) AS cnt
            FROM onu_inventory i
            LEFT JOIN onu_voalle_link l ON l.serial_key = i.serial_key
            LEFT JOIN voalle_contracts_cache c ON c.cache_key = l.contract_cache_key
            ${wSql}
          `)
          .get(...args)?.cnt || 0
      );
      const lim = Math.max(1, Math.min(2000, Number(limit) || 200));
      const off = Math.max(0, Number(offset) || 0);
      const rows = this.db
        .prepare(`
          SELECT i.*, l.contract_id AS linked_contract_id, l.match_method, l.confidence_score, l.manual_override,
                 c.client_name AS voalle_client_name, c.contract_status_norm AS voalle_status_norm,
                 c.login_pppoe AS voalle_pppoe, c.cto_code AS voalle_cto
          FROM onu_inventory i
          LEFT JOIN onu_voalle_link l ON l.serial_key = i.serial_key
          LEFT JOIN voalle_contracts_cache c ON c.cache_key = l.contract_cache_key
          ${wSql}
          ORDER BY i.olt_id ASC, i.gpon_iface ASC, i.onu_index ASC
          LIMIT ? OFFSET ?
        `)
        .all(...args, lim, off);
      this._recordQueryLatency(performance.now() - t0);
      return {
        total,
        items: rows.map((r) => ({
          ...this._mapOnuInventoryRow(r),
          voalleLink: r.linked_contract_id
            ? {
                contractId: r.linked_contract_id,
                matchMethod: r.match_method,
                confidenceScore: Number(r.confidence_score || 0),
                manualOverride: Boolean(r.manual_override),
                clientName: r.voalle_client_name || '',
                contractStatusNorm: r.voalle_status_norm || 'unknown',
                loginPppoe: r.voalle_pppoe || '',
                ctoCode: r.voalle_cto || ''
              }
            : null
        }))
      };
    } catch {
      return { total: 0, items: [] };
    }
  }

  refreshFtsForSerial(serialKey, trackerRec = null) {
    if (!this.available || !this.ftsAvailable || !serialKey) return false;
    try {
      const sKey = String(serialKey).trim().toLowerCase();
      const inv = this._stmts.getOnuInventoryBySerialStmt.get(sKey);
      this._stmts.deleteFtsBySerialStmt.run(sKey);
      if (!inv) return true;
      const link = this._stmts.getOnuVoalleLinkJoinedStmt.get(sKey);
      const notes = this._loadManualNotesAll().filter(
        (n) =>
          (n.scopeType === 'onu' && String(n.scopeKey).toLowerCase() === sKey) ||
          (link?.cto_code && n.scopeType === 'cto' && String(n.scopeKey).toLowerCase() === String(link.cto_code).toLowerCase())
      );
      const macList = [];
      if (inv.wan_mac) macList.push(inv.wan_mac, compactKey(inv.wan_mac));
      if (trackerRec && Array.isArray(trackerRec.learnedMacs)) {
        for (const m of trackerRec.learnedMacs) {
          if (m?.mac) macList.push(m.mac, compactKey(m.mac));
        }
      }
      const tagsStr = notes
        .flatMap((n) => [...(Array.isArray(n.tags) ? n.tags : []), n.isVip ? 'vip' : '', n.ctoCaixa || ''])
        .filter(Boolean)
        .join(' ');
      const notesStr = notes
        .map((n) => `${n.title || ''} ${n.content || ''}`.trim())
        .filter(Boolean)
        .join(' ');
      const ctoStr = [link?.cto_code || '', ...notes.map((n) => n.ctoCaixa || '')].filter(Boolean).join(' ');
      this._stmts.insertFtsRowStmt.run(
        sKey,
        `${inv.serial} ${compactKey(inv.serial)}`,
        inv.olt_id || '',
        inv.olt_name || '',
        inv.gpon_iface || '',
        inv.alias || '',
        link?.client_name || '',
        link?.contract_id || '',
        link?.login_pppoe || '',
        ctoStr,
        macList.join(' '),
        tagsStr,
        notesStr
      );
      return true;
    } catch {
      return false;
    }
  }

  rebuildSearchFts() {
    if (!this.available || !this.ftsAvailable || !this.db) return 0;
    const t0 = performance.now();
    let indexed = 0;
    try {
      const rows = this.db
        .prepare(`
          SELECT i.serial_key, i.serial, i.olt_id, i.olt_name, i.gpon_iface, i.alias, i.wan_mac,
                 l.contract_id, c.client_name, c.login_pppoe, c.cto_code, c.mac_addr
          FROM onu_inventory i
          LEFT JOIN onu_voalle_link l ON l.serial_key = i.serial_key
          LEFT JOIN voalle_contracts_cache c ON c.cache_key = l.contract_cache_key
        `)
        .all();
      const notesByOnu = new Map();
      const notesByCto = new Map();
      for (const n of this._loadManualNotesAll()) {
        const k = String(n.scopeKey || '').trim().toLowerCase();
        if (!k) continue;
        if (n.scopeType === 'onu') {
          if (!notesByOnu.has(k)) notesByOnu.set(k, []);
          notesByOnu.get(k).push(n);
        } else if (n.scopeType === 'cto') {
          if (!notesByCto.has(k)) notesByCto.set(k, []);
          notesByCto.get(k).push(n);
        }
      }
      this.runTransaction((stmts, db) => {
        db.exec('DELETE FROM onu_search_fts;');
        for (const r of rows) {
          const sKey = String(r.serial_key).toLowerCase();
          const onuNotes = notesByOnu.get(sKey) || [];
          const ctoNotes = r.cto_code ? notesByCto.get(String(r.cto_code).toLowerCase()) || [] : [];
          const allNotes = onuNotes.concat(ctoNotes);
          const macs = [r.wan_mac, compactKey(r.wan_mac), r.mac_addr, compactKey(r.mac_addr)].filter(Boolean).join(' ');
          const tags = allNotes
            .flatMap((n) => [...(Array.isArray(n.tags) ? n.tags : []), n.isVip ? 'vip' : '', n.ctoCaixa || ''])
            .filter(Boolean)
            .join(' ');
          const noteText = allNotes
            .map((n) => `${n.title || ''} ${n.content || ''}`.trim())
            .filter(Boolean)
            .join(' ');
          const ctoStr = [r.cto_code || '', ...allNotes.map((n) => n.ctoCaixa || '')].filter(Boolean).join(' ');
          stmts.insertFtsRowStmt.run(
            sKey,
            `${r.serial} ${compactKey(r.serial)}`,
            r.olt_id || '',
            r.olt_name || '',
            r.gpon_iface || '',
            r.alias || '',
            r.client_name || '',
            r.contract_id || '',
            r.login_pppoe || '',
            ctoStr,
            macs,
            tags,
            noteText
          );
          indexed++;
        }
      });
      this._recordQueryLatency(performance.now() - t0);
    } catch {}
    return indexed;
  }

  searchGlobalFts(rawQuery, limit = 40) {
    if (!this.available || !this.ftsAvailable || !this.db) return [];
    const qTrim = String(rawQuery || '').trim();
    if (!qTrim) return [];
    const t0 = performance.now();
    try {
      const tokens = qTrim
        .replace(/["'()*^:]/g, ' ')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 1)
        .slice(0, 6);
      if (tokens.length === 0) return [];
      const ftsExpr = tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' AND ');
      const cq = compactKey(qTrim);
      const exprFinal = cq && cq.length >= 3 && !tokens.includes(cq) ? `(${ftsExpr}) OR "${cq}"*` : ftsExpr;
      const lim = Math.max(1, Math.min(200, Number(limit) || 40));
      const rows = this.db
        .prepare(`
          SELECT f.serial_key, f.customer_name, f.contract_id, f.pppoe_login, f.cto_caixa, f.macs, f.tags, f.notes,
                 bm25(onu_search_fts) AS rank_score,
                 i.serial, i.olt_id, i.olt_name, i.gpon_iface, i.onu_index, i.alias, i.status, i.rx_dbm, i.olt_rssi_dbm,
                 c.contract_status_norm
          FROM onu_search_fts f
          LEFT JOIN onu_inventory i ON i.serial_key = f.serial_key
          LEFT JOIN onu_voalle_link l ON l.serial_key = f.serial_key
          LEFT JOIN voalle_contracts_cache c ON c.cache_key = l.contract_cache_key
          WHERE onu_search_fts MATCH ?
          ORDER BY rank_score ASC
          LIMIT ?
        `)
        .all(exprFinal, lim);
      const qLow = qTrim.toLowerCase();
      const out = rows.map((r) => {
        const matchSources = [];
        if (String(r.serial || '').toLowerCase().includes(qLow) || compactKey(r.serial).includes(cq)) matchSources.push('ONU');
        if (String(r.alias || '').toLowerCase().includes(qLow)) matchSources.push('Alias');
        if (
          String(r.customer_name || '').toLowerCase().includes(qLow) ||
          String(r.contract_id || '').toLowerCase().includes(qLow) ||
          String(r.pppoe_login || '').toLowerCase().includes(qLow)
        ) {
          matchSources.push('Voalle');
        }
        if (String(r.cto_caixa || '').toLowerCase().includes(qLow)) matchSources.push('CTO');
        if (cq.length >= 4 && String(r.macs || '').toLowerCase().includes(cq)) matchSources.push('MAC');
        if (String(r.tags || '').toLowerCase().includes(qLow) || String(r.notes || '').toLowerCase().includes(qLow)) {
          matchSources.push(String(r.tags || '').toLowerCase().includes('vip') ? 'VIP/Nota' : 'Nota');
        }
        if (matchSources.length === 0) matchSources.push('FTS5');
        return {
          serialKey: r.serial_key,
          serial: r.serial || r.serial_key,
          oltId: r.olt_id || '',
          oltName: r.olt_name || '',
          iface: r.gpon_iface || '',
          onuIndex: r.onu_index,
          alias: r.alias || '',
          status: r.status || 'UNKNOWN',
          rxDbm: r.rx_dbm ?? null,
          oltRssiDbm: r.olt_rssi_dbm ?? null,
          customerName: r.customer_name || '',
          contractId: r.contract_id || '',
          contractStatusNorm: r.contract_status_norm || '',
          pppoeLogin: r.pppoe_login || '',
          ctoCaixa: String(r.cto_caixa || '').split(/\s+/)[0] || '',
          isVip: /\bvip\b/i.test(String(r.tags || '')),
          matchSources
        };
      });
      this._recordQueryLatency(performance.now() - t0);
      return out;
    } catch {
      return [];
    }
  }

  // --- Outages & Drop Events ---
  upsertOutageIncident(inc) {
    if (!this.available || !inc?.id) return false;
    try {
      this._stmts.upsertOutage.run(
        String(inc.id),
        String(inc.scopeKey || inc.id),
        String(inc.kind || 'onu_individual'),
        String(inc.severity || 'minor'),
        inc.oltId ? String(inc.oltId) : null,
        inc.iface ? String(inc.iface) : null,
        inc.resolvedAt ? 0 : 1,
        String(inc.startedAt || new Date().toISOString()),
        String(inc.updatedAt || inc.startedAt || new Date().toISOString()),
        inc.resolvedAt ? String(inc.resolvedAt) : null,
        JSON.stringify(inc)
      );
      return true;
    } catch {
      return false;
    }
  }

  listOutageIncidents() {
    if (!this.available) return [];
    try {
      return this._stmts.allOutages
        .all()
        .map((r) => {
          try {
            return JSON.parse(r.incident_json);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  upsertOnuDropEvent(ev) {
    if (!this.available || !ev?.id) return false;
    try {
      this._stmts.upsertDropEvent.run(
        String(ev.id),
        String(ev.serial || '').toLowerCase(),
        ev.oltId ? String(ev.oltId) : null,
        ev.iface ? String(ev.iface) : null,
        String(ev.droppedAt || new Date().toISOString()),
        ev.recoveredAt ? String(ev.recoveredAt) : null,
        ev.rootCause ? String(ev.rootCause) : 'unknown',
        ev.incidentId ? String(ev.incidentId) : null,
        JSON.stringify(ev)
      );
      return true;
    } catch {
      return false;
    }
  }

  deleteOnuDropEvent(id) {
    if (!this.available || !id) return false;
    try {
      this._stmts.deleteDropEventStmt?.run(String(id));
      return true;
    } catch {
      return false;
    }
  }

  listOnuDropEvents() {
    if (!this.available) return [];
    try {
      return this._stmts.allDropEvents
        .all()
        .map((r) => {
          try {
            return JSON.parse(r.event_json);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  pruneDropEvents(retentionDays = 30) {
    if (!this.available) return 0;
    try {
      const cutoffIso = new Date(Date.now() - Math.max(1, retentionDays) * 86400 * 1000).toISOString();
      const info = this._stmts.pruneDropEventsStmt.run(cutoffIso);
      return Number(info?.changes || 0);
    } catch {
      return 0;
    }
  }

  // --- Known Users ---
  _mapKnownUserRow(row) {
    if (!row) return null;
    return {
      username: row.username,
      displayName: row.display_name || row.username,
      firstLoginAt: row.first_login_at,
      lastLoginAt: row.last_login_at,
      loginCount: Number(row.login_count || 0),
      lastOriginRole: row.last_origin_role || '',
      lastClientIp: row.last_client_ip || '',
      lastWorkstationHost: row.last_workstation_host || '',
      lastWorkstationUser: row.last_workstation_user || '',
      lastValidatedOlt: row.last_validated_olt || '',
      accessStatus: row.access_status || 'active',
      notes: row.notes || '',
      updatedBy: row.updated_by || '',
      updatedAt: row.updated_at || row.last_login_at
    };
  }

  getKnownUser(username) {
    if (!this.available || !username) return null;
    try {
      return this._mapKnownUserRow(this._stmts.getKnownUserStmt.get(String(username).trim().toLowerCase()));
    } catch {
      return null;
    }
  }

  listKnownUsers() {
    if (!this.available) return [];
    try {
      return this._stmts.listKnownUsersStmt.all().map((r) => this._mapKnownUserRow(r)).filter(Boolean);
    } catch {
      return [];
    }
  }

  upsertKnownUserLogin({
    username,
    originRole = 'client',
    clientIp = '',
    workstationHost = '',
    workstationUser = '',
    validatedOnOltName = '',
    ts = new Date().toISOString(),
    incrementCount = true
  }) {
    if (!this.available || !username) return null;
    const uname = String(username).trim().toLowerCase().slice(0, 64);
    const inc = incrementCount ? 1 : 0;
    try {
      this._stmts.upsertKnownUserLoginStmt.run(
        uname,
        uname,
        String(ts),
        String(ts),
        inc,
        String(originRole || ''),
        String(clientIp || ''),
        String(workstationHost || ''),
        String(workstationUser || ''),
        String(validatedOnOltName || ''),
        String(ts),
        inc
      );
      return this.getKnownUser(uname);
    } catch {
      return null;
    }
  }

  updateKnownUserAccess(username, patch = {}) {
    if (!this.available || !username) return null;
    const uname = String(username).trim().toLowerCase().slice(0, 64);
    const prev = this.getKnownUser(uname);
    const nowIso = new Date().toISOString();
    const nextStatus = patch.accessStatus || prev?.accessStatus || 'active';
    const nextDisplay = patch.displayName !== undefined ? String(patch.displayName || '').trim() : prev?.displayName || uname;
    const nextNotes = patch.notes !== undefined ? String(patch.notes || '').trim() : prev?.notes || '';
    const updatedBy = patch.updatedBy !== undefined ? String(patch.updatedBy || '').trim() : prev?.updatedBy || '';
    try {
      this._stmts.updateKnownUserAccessStmt.run(
        uname,
        nextDisplay || uname,
        prev?.firstLoginAt || nowIso,
        prev?.lastLoginAt || nowIso,
        nextStatus,
        nextNotes,
        updatedBy,
        nowIso
      );
      return this.getKnownUser(uname);
    } catch {
      return null;
    }
  }

  // --- Voalle Contracts Cache & Automatic / Manual Links ---
  upsertVoalleCacheRow(row) {
    if (!this.available || !row?.cacheKey) return false;
    try {
      const p = row.payload || {};
      const nowIso = String(row.updatedAt || new Date().toISOString());
      const rawStatus = String(p.erpStatusRaw || p.contractStatus || p.status || '');
      const normStatus = normalizeContractStatus(p.contractStatusNorm || rawStatus);
      const cpfHash = p.cpfCnpjHash || (p.cpfCnpj ? sha256Short(compactKey(p.cpfCnpj)) : '');
      const serialNorm = compactKey(row.serialKey || p.onuSerial || p.serial || '');
      const macNorm = compactKey(p.mac || p.macAddr || '');
      const pppoe = String(row.pppoeKey || p.pppoeLogin || p.loginPppoe || '').trim().toLowerCase();

      this._stmts.upsertVoalleCacheStmt.run(
        String(row.cacheKey),
        serialNorm,
        pppoe,
        String(row.contractId || p.contractId || ''),
        String(row.clientName || p.clientName || ''),
        JSON.stringify(p),
        nowIso,
        String(row.updatedBy || ''),
        String(row.source || 'client_sync')
      );

      this._stmts.upsertVoalleContractStmt.run(
        String(row.cacheKey),
        String(row.contractId || p.contractId || ''),
        String(p.clientId || ''),
        String(p.authContractId || p.connectionId || ''),
        String(row.clientName || p.clientName || ''),
        cpfHash,
        normStatus,
        rawStatus,
        String(p.planName || p.serviceTitle || ''),
        pppoe,
        serialNorm,
        macNorm,
        String(p.cto || p.ctoCode || p.splitter || ''),
        String(p.address || ''),
        String(p.neighborhood || ''),
        String(p.city || ''),
        Number(p.openTicketsCount || 0),
        String(p.lastTicketProtocol || ''),
        JSON.stringify(p),
        nowIso,
        String(row.updatedBy || ''),
        String(row.source || 'voalle')
      );
      return true;
    } catch {
      return false;
    }
  }

  listVoalleCacheRows(limit = 50000) {
    if (!this.available) return [];
    try {
      const lim = Math.max(1, Math.min(100000, Number(limit) || 50000));
      const v2Rows = this._stmts.listVoalleContractsStmt.all(lim);
      if (v2Rows.length > 0) {
        return v2Rows.map((r) => {
          let payload = {};
          try {
            payload = JSON.parse(r.payload_json || '{}');
          } catch {}
          return {
            ...payload,
            cacheKey: r.cache_key,
            serialKey: r.serial_key || payload.onuSerial || '',
            onuSerial: payload.onuSerial || r.serial_key || '',
            pppoeKey: r.login_pppoe || payload.pppoeLogin || '',
            pppoeLogin: payload.pppoeLogin || r.login_pppoe || '',
            contractId: r.contract_id || payload.contractId || '',
            clientId: r.client_id || payload.clientId || '',
            authContractId: r.auth_contract_id || payload.authContractId || '',
            clientName: r.client_name || payload.clientName || '',
            cpfCnpjHash: r.cpf_cnpj_hash || '',
            contractStatusNorm: r.contract_status_norm || 'unknown',
            contractStatus:
              r.contract_status_norm === 'normal'
                ? 'active'
                : r.contract_status_norm && r.contract_status_norm !== 'unknown'
                ? r.contract_status_norm
                : payload.contractStatus || 'unknown',
            erpStatusRaw: r.erp_status_raw || payload.erpStatusRaw || '',
            planName: r.plan_name || payload.planName || '',
            mac: r.mac_addr || payload.mac || '',
            cto: r.cto_code || payload.cto || '',
            address: r.address || payload.address || '',
            neighborhood: r.neighborhood || payload.neighborhood || '',
            city: r.city || payload.city || '',
            openTicketsCount: Number(r.open_tickets_count ?? payload.openTicketsCount ?? 0),
            lastTicketProtocol: r.last_ticket_protocol || payload.lastTicketProtocol || '',
            updatedAt: r.updated_at,
            updatedBy: r.updated_by || '',
            source: r.source || ''
          };
        });
      }
      return this._stmts.listVoalleCacheStmt.all(Math.min(20000, lim)).map((r) => {
        let payload = {};
        try {
          payload = JSON.parse(r.payload_json || '{}');
        } catch {}
        return {
          cacheKey: r.cache_key,
          serialKey: r.serial_key || '',
          pppoeKey: r.pppoe_key || '',
          contractId: r.contract_id || '',
          clientName: r.client_name || '',
          updatedAt: r.updated_at,
          updatedBy: r.updated_by || '',
          source: r.source || '',
          ...payload
        };
      });
    } catch {
      return [];
    }
  }

  deleteVoalleCacheOlderThan(isoCutoff) {
    if (!this.available || !isoCutoff) return 0;
    try {
      const c1 = Number(this._stmts.deleteVoalleCacheOlderStmt.run(String(isoCutoff))?.changes || 0);
      const c2 = Number(this._stmts.deleteVoalleContractsOlderStmt.run(String(isoCutoff))?.changes || 0);
      return Math.max(c1, c2);
    } catch {
      return 0;
    }
  }

  recomputeOnuVoalleLinks({ refreshFts = false } = {}) {
    if (!this.available || !this.db) return { linked: 0, preservedManual: 0 };
    const t0 = performance.now();
    let linked = 0;
    let preservedManual = 0;
    try {
      const contracts = this.db
        .prepare(`
          SELECT cache_key, contract_id, contract_status_norm, login_pppoe, serial_key, mac_addr, updated_at
          FROM voalle_contracts_cache
          ORDER BY CASE WHEN contract_status_norm = 'normal' THEN 0 ELSE 1 END ASC, updated_at DESC
        `)
        .all();
      const bySerial = new Map();
      const byMac = new Map();
      const byPppoe = new Map();
      const byContract = new Map();

      for (const c of contracts) {
        const sk = compactKey(c.serial_key);
        if (sk && !bySerial.has(sk)) bySerial.set(sk, c);
        const mk = compactKey(c.mac_addr);
        if (mk && mk.length >= 10 && !byMac.has(mk)) byMac.set(mk, c);
        const pk = String(c.login_pppoe || '').trim().toLowerCase();
        if (pk && !byPppoe.has(pk)) byPppoe.set(pk, c);
        const pkBase = pk.includes('@') ? pk.split('@')[0] : '';
        if (pkBase && pkBase.length >= 4 && !byPppoe.has(pkBase)) byPppoe.set(pkBase, c);
        const ck = String(c.contract_id || '').trim();
        if (ck && !byContract.has(ck)) byContract.set(ck, c);
      }

      const existingLinks = new Map();
      for (const l of this.db.prepare('SELECT serial_key, contract_cache_key, manual_override FROM onu_voalle_link').all()) {
        existingLinks.set(String(l.serial_key).toLowerCase(), l);
      }

      const onus = this.db.prepare('SELECT serial_key, serial, alias, wan_mac FROM onu_inventory').all();
      const nowIso = new Date().toISOString();
      const changedSerials = [];

      this.runTransaction((stmts) => {
        for (const u of onus) {
          const sKey = String(u.serial_key).toLowerCase();
          const prev = existingLinks.get(sKey);
          if (prev && Number(prev.manual_override) === 1) {
            preservedManual++;
            continue;
          }
          const serNorm = compactKey(u.serial || sKey);
          const macNorm = compactKey(u.wan_mac);
          const aliasLow = String(u.alias || '').trim().toLowerCase();
          let hit = null;
          let method = '';
          let conf = 0;

          if (serNorm && bySerial.has(serNorm)) {
            hit = bySerial.get(serNorm);
            method = 'exact_serial';
            conf = 0.98;
          } else if (macNorm && macNorm.length >= 10 && byMac.has(macNorm)) {
            hit = byMac.get(macNorm);
            method = 'wan_mac';
            conf = 0.9;
          } else if (aliasLow) {
            if (byPppoe.has(aliasLow)) {
              hit = byPppoe.get(aliasLow);
              method = 'pppoe_alias';
              conf = 0.85;
            } else {
              const aliasClean = aliasLow.replace(/[^a-z0-9._-]/g, ' ').trim().split(/\s+/)[0] || '';
              if (aliasClean.length >= 4 && byPppoe.has(aliasClean)) {
                hit = byPppoe.get(aliasClean);
                method = 'pppoe_alias';
                conf = 0.85;
              } else {
                const numMatch = aliasLow.match(/(?:^|\b|#|-|_)(\d{3,9})(?:\b|-|_|$)/);
                if (numMatch && byContract.has(numMatch[1])) {
                  hit = byContract.get(numMatch[1]);
                  method = 'contract_alias';
                  conf = 0.7;
                }
              }
            }
          }

          if (hit) {
            stmts.upsertOnuVoalleLinkStmt.run(
              sKey,
              String(hit.cache_key),
              String(hit.contract_id || ''),
              method,
              conf,
              0,
              'system',
              nowIso
            );
            linked++;
            if (!prev || prev.contract_cache_key !== hit.cache_key) {
              changedSerials.push(sKey);
            }
          } else if (prev && Number(prev.manual_override) === 0) {
            stmts.deleteOnuVoalleLinkStmt.run(sKey);
            changedSerials.push(sKey);
          }
        }
      });

      if (refreshFts && this.ftsAvailable && changedSerials.length > 0) {
        if (changedSerials.length > 500) {
          this.rebuildSearchFts();
        } else {
          for (const sk of changedSerials) this.refreshFtsForSerial(sk);
        }
      }
      this._recordQueryLatency(performance.now() - t0);
    } catch {}
    return { linked, preservedManual };
  }

  getOnuVoalleLink(serial) {
    if (!this.available || !serial) return null;
    try {
      const sKey = String(serial).trim().toLowerCase();
      const row = this._stmts.getOnuVoalleLinkJoinedStmt.get(sKey);
      if (!row) return null;
      let payload = {};
      try {
        payload = JSON.parse(row.payload_json || '{}');
      } catch {}
      return {
        serialKey: row.serial_key,
        contractCacheKey: row.contract_cache_key,
        contractId: row.contract_id || '',
        matchMethod: row.match_method,
        confidenceScore: Number(row.confidence_score || 0),
        manualOverride: Boolean(row.manual_override),
        linkedBy: row.linked_by || 'system',
        updatedAt: row.updated_at,
        clientName: row.client_name || payload.clientName || '',
        contractStatusNorm: row.contract_status_norm || 'unknown',
        erpStatusRaw: row.erp_status_raw || '',
        planName: row.plan_name || '',
        loginPppoe: row.login_pppoe || '',
        ctoCode: row.cto_code || '',
        address: row.address || '',
        neighborhood: row.neighborhood || '',
        city: row.city || '',
        openTicketsCount: Number(row.open_tickets_count || 0),
        lastTicketProtocol: row.last_ticket_protocol || ''
      };
    } catch {
      return null;
    }
  }

  setManualOnuVoalleLink({ serial, contractId = '', contractCacheKey = '', clear = false, actorUser = 'operador' } = {}) {
    if (!this.available || !this.db || !serial) return null;
    const sKey = String(serial).trim().toLowerCase();
    const nowIso = new Date().toISOString();
    if (clear) {
      this._stmts.deleteOnuVoalleLinkStmt.run(sKey);
      this.recomputeOnuVoalleLinks({ refreshFts: false });
      this.refreshFtsForSerial(sKey);
      return this.getOnuVoalleLink(sKey);
    }
    let targetRow = null;
    if (contractCacheKey) {
      targetRow = this.db.prepare('SELECT cache_key, contract_id FROM voalle_contracts_cache WHERE cache_key = ?').get(String(contractCacheKey));
    }
    if (!targetRow && contractId) {
      targetRow = this.db
        .prepare('SELECT cache_key, contract_id FROM voalle_contracts_cache WHERE contract_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(String(contractId).trim());
    }
    const finalCacheKey = targetRow?.cache_key || String(contractCacheKey || `manual:${contractId}`);
    const finalContractId = targetRow?.contract_id || String(contractId || '').trim();
    if (!finalContractId && !targetRow) {
      throw new Error('Informe contractId ou contractCacheKey válido para vínculo manual.');
    }
    this._stmts.forceOnuVoalleLinkStmt.run(
      sKey,
      finalCacheKey,
      finalContractId,
      'manual_override',
      1.0,
      1,
      String(actorUser || 'operador').slice(0, 64),
      nowIso
    );
    this.refreshFtsForSerial(sKey);
    return this.getOnuVoalleLink(sKey);
  }

  // --- NOC Scripts ---
  listNocScripts() {
    if (!this.available) return [];
    try {
      return this._stmts.listNocScriptsStmt.all().map((r) => {
        let commands = [];
        let variables = [];
        try {
          commands = JSON.parse(r.commands_json || '[]');
        } catch {}
        try {
          variables = JSON.parse(r.variables_json || '[]');
        } catch {}
        return {
          id: r.id,
          name: r.name,
          category: r.category || 'custom',
          description: r.description || '',
          commands: Array.isArray(commands) ? commands : [],
          variables: Array.isArray(variables) ? variables : [],
          riskLevel: r.risk_level || 'moderate',
          allowPortBounce: Boolean(r.allow_port_bounce),
          saveStartup: Boolean(r.save_startup),
          autoBackupBefore: Boolean(r.auto_backup_before),
          createdBy: r.created_by || '',
          updatedBy: r.updated_by || '',
          updatedAt: r.updated_at
        };
      });
    } catch {
      return [];
    }
  }

  upsertNocScript(s) {
    if (!this.available || !s?.id) return false;
    try {
      this._stmts.upsertNocScriptStmt.run(
        String(s.id),
        String(s.name || s.id),
        String(s.category || 'custom'),
        String(s.description || ''),
        JSON.stringify(Array.isArray(s.commands) ? s.commands : []),
        JSON.stringify(Array.isArray(s.variables) ? s.variables : []),
        String(s.riskLevel || 'moderate'),
        s.allowPortBounce ? 1 : 0,
        s.saveStartup ? 1 : 0,
        s.autoBackupBefore !== false ? 1 : 0,
        String(s.createdBy || ''),
        String(s.updatedBy || ''),
        String(s.updatedAt || new Date().toISOString())
      );
      return true;
    } catch {
      return false;
    }
  }

  deleteNocScript(id) {
    if (!this.available || !id) return false;
    try {
      return Number(this._stmts.deleteNocScriptStmt.run(String(id))?.changes || 0) > 0;
    } catch {
      return false;
    }
  }

  // --- Chronic Inactive & Optical History ---
  _refreshChronicSet() {
    if (!this.available) return;
    try {
      const next = new Set();
      for (const r of this._stmts.listChronicActiveKeysStmt.all()) {
        if (r?.serial_key) next.add(String(r.serial_key).toLowerCase());
      }
      if (this._stmts.listInventoryChronicKeysStmt) {
        for (const r of this._stmts.listInventoryChronicKeysStmt.all()) {
          if (r?.serial_key) next.add(String(r.serial_key).toLowerCase());
        }
      }
      this._chronicSet = next;
    } catch {}
  }

  isChronicInactiveOnu(serial) {
    const sLow = String(serial || '').trim().toLowerCase();
    if (!sLow) return false;
    return this._chronicSet.has(sLow);
  }

  recordSignalSample({
    serial,
    oltId = '',
    iface = '',
    rxDbm = null,
    oltRssiDbm = null,
    txDbm = null,
    status = '',
    sampleReason = '',
    sampledAt = ''
  } = {}) {
    if (!this.available || !serial) return false;
    const sKey = String(serial).trim().toLowerCase();
    const rx = typeof rxDbm === 'number' && Number.isFinite(rxDbm) ? Number(rxDbm.toFixed(2)) : null;
    const rssi = typeof oltRssiDbm === 'number' && Number.isFinite(oltRssiDbm) ? Number(oltRssiDbm.toFixed(2)) : null;
    const tx = typeof txDbm === 'number' && Number.isFinite(txDbm) ? Number(txDbm.toFixed(2)) : null;
    if (rx === null && rssi === null && tx === null) return false;
    const nowMs = sampledAt ? Date.parse(sampledAt) || Date.now() : Date.now();
    const statusNorm = String(status || '').toUpperCase();
    const prev = this._lastSigSample.get(sKey);
    let reason = sampleReason || 'initial';
    if (prev) {
      const elapsedMs = nowMs - prev.tsMs;
      const deltaRx = rx !== null && prev.rx !== null ? Math.abs(rx - prev.rx) : 0;
      const deltaRssi = rssi !== null && prev.rssi !== null ? Math.abs(rssi - prev.rssi) : 0;
      const statusChanged = Boolean(statusNorm && prev.status && statusNorm !== prev.status);
      if (!statusChanged && deltaRx < 0.5 && deltaRssi < 0.5 && elapsedMs < 6 * 3600 * 1000) {
        return false;
      }
      reason = statusChanged ? 'status_change' : deltaRx >= 0.5 || deltaRssi >= 0.5 ? 'optical_delta' : 'periodic_window';
    }
    const iso = sampledAt || new Date(nowMs).toISOString();
    try {
      this._stmts.insertOpticalHistoryStmt.run(
        sKey,
        String(oltId || ''),
        String(iface || ''),
        rx,
        rssi,
        tx,
        statusNorm,
        reason,
        iso
      );
      this._lastSigSample.set(sKey, { tsMs: nowMs, rx, rssi, status: statusNorm });
      if (this._lastSigSample.size > 20000) {
        const firstKey = this._lastSigSample.keys().next().value;
        if (firstKey) this._lastSigSample.delete(firstKey);
      }
      return true;
    } catch {
      return false;
    }
  }

  getOnuSignalHistory(serial, limit = 48) {
    if (!this.available || !serial) return [];
    try {
      const sKey = String(serial).trim().toLowerCase();
      const lim = Math.max(1, Math.min(300, Number(limit) || 48));
      const v2 = this._stmts.getOpticalHistoryStmt.all(sKey, lim);
      if (v2.length > 0) {
        return v2.map((r) => ({
          serial: r.serial_key,
          oltId: r.olt_id,
          iface: r.gpon_iface,
          rxDbm: r.rx_dbm,
          oltRssiDbm: r.olt_rssi_dbm,
          txDbm: r.tx_dbm ?? r.olt_rssi_dbm,
          status: r.status,
          sampleReason: r.sample_reason,
          sampledAt: r.sampled_at
        }));
      }
      return this._stmts.getSignalHistoryStmt.all(sKey, lim).map((r) => ({
        serial: r.serial_key,
        oltId: r.olt_id,
        iface: r.iface,
        rxDbm: r.rx_dbm,
        oltRssiDbm: null,
        txDbm: r.tx_dbm,
        status: r.status,
        sampleReason: 'legacy',
        sampledAt: r.sampled_at
      }));
    } catch {
      return [];
    }
  }

  getOpticalComparativeReport({ days = 7, oltId = '', minDeltaDb = 1.5, limit = 200 } = {}) {
    if (!this.available || !this.db) return { days, degradedOnus: [], ponSummary: [] };
    const t0 = performance.now();
    const safeDays = Math.max(1, Math.min(60, Number(days) || 7));
    const cutoffIso = new Date(Date.now() - safeDays * 86400 * 1000).toISOString();
    const minDelta = Math.max(0.5, Number(minDeltaDb) || 1.5);
    const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
    try {
      const args = [cutoffIso];
      let oltFilter = '';
      if (oltId) {
        oltFilter = 'AND i.olt_id = ?';
        args.push(String(oltId));
      }
      const rows = this.db
        .prepare(`
          SELECT i.serial_key, i.serial, i.olt_id, i.olt_name, i.gpon_iface, i.alias, i.status,
                 i.rx_dbm AS current_rx_dbm, i.olt_rssi_dbm AS current_rssi_dbm,
                 ROUND(AVG(h.rx_dbm), 2) AS avg_rx_dbm,
                 ROUND(MAX(h.rx_dbm), 2) AS best_rx_dbm,
                 COUNT(h.id) AS samples_count
          FROM onu_inventory i
          JOIN onu_optical_history h ON h.serial_key = i.serial_key AND h.sampled_at >= ? AND h.rx_dbm IS NOT NULL
          WHERE i.rx_dbm IS NOT NULL ${oltFilter}
          GROUP BY i.serial_key
          HAVING (AVG(h.rx_dbm) - i.rx_dbm) >= ?
          ORDER BY (AVG(h.rx_dbm) - i.rx_dbm) DESC
          LIMIT ?
        `)
        .all(...args, minDelta, lim);

      const ponArgs = [cutoffIso];
      let ponOltFilter = '';
      if (oltId) {
        ponOltFilter = 'AND i.olt_id = ?';
        ponArgs.push(String(oltId));
      }
      const ponRows = this.db
        .prepare(`
          SELECT i.olt_id, i.olt_name, i.gpon_iface,
                 COUNT(DISTINCT i.serial_key) AS onus_with_signal,
                 ROUND(AVG(i.rx_dbm), 2) AS current_avg_rx_dbm,
                 ROUND(AVG(h.rx_dbm), 2) AS window_avg_rx_dbm,
                 ROUND(AVG(i.rx_dbm) - AVG(h.rx_dbm), 2) AS delta_db
          FROM onu_inventory i
          LEFT JOIN onu_optical_history h ON h.serial_key = i.serial_key AND h.sampled_at >= ? AND h.rx_dbm IS NOT NULL
          WHERE i.rx_dbm IS NOT NULL ${ponOltFilter}
          GROUP BY i.olt_id, i.gpon_iface
          ORDER BY delta_db ASC
          LIMIT 250
        `)
        .all(...ponArgs);

      this._recordQueryLatency(performance.now() - t0);
      return {
        days: safeDays,
        cutoffIso,
        degradedOnus: rows.map((r) => ({
          serial: r.serial,
          oltId: r.olt_id,
          oltName: r.olt_name,
          iface: r.gpon_iface,
          alias: r.alias,
          status: r.status,
          currentRxDbm: r.current_rx_dbm,
          currentRssiDbm: r.current_rssi_dbm,
          avgRxDbm: r.avg_rx_dbm,
          bestRxDbm: r.best_rx_dbm,
          lossDeltaDb: Number((r.avg_rx_dbm - r.current_rx_dbm).toFixed(2)),
          samplesCount: Number(r.samples_count || 0)
        })),
        ponSummary: ponRows.map((p) => ({
          oltId: p.olt_id,
          oltName: p.olt_name,
          iface: p.gpon_iface,
          onusWithSignal: Number(p.onus_with_signal || 0),
          currentAvgRxDbm: p.current_avg_rx_dbm,
          windowAvgRxDbm: p.window_avg_rx_dbm,
          deltaDb: p.delta_db
        }))
      };
    } catch {
      return { days: safeDays, degradedOnus: [], ponSummary: [] };
    }
  }

  upsertChronicInactiveBatch(rows = []) {
    if (!this.available || !Array.isArray(rows) || rows.length === 0) return 0;
    let saved = 0;
    try {
      this.runTransaction((stmts) => {
        for (const r of rows) {
          const sKey = String(r?.serial || r?.serialKey || '').trim().toLowerCase();
          if (!sKey) continue;
          const isCh = r.isChronic ? 1 : 0;
          const days = Number(r.daysOffline || 0);
          const iso = String(r.updatedAt || new Date().toISOString());
          stmts.upsertChronicStmt.run(
            sKey,
            String(r.oltId || ''),
            String(r.iface || ''),
            String(r.alias || ''),
            r.firstInactiveAt || null,
            r.lastActiveAt || null,
            days,
            isCh,
            iso
          );
          stmts.updateInventoryChronicStmt.run(days, isCh, iso, sKey);
          if (isCh) this._chronicSet.add(sKey);
          else this._chronicSet.delete(sKey);
          saved++;
        }
      });
    } catch {}
    return saved;
  }

  listChronicInactiveOnus(limit = 300) {
    if (!this.available) return [];
    try {
      return this._stmts.listChronicRowsStmt
        .all(Math.max(1, Math.min(1000, Number(limit) || 300)))
        .map((r) => ({
          serial: r.serial_key,
          oltId: r.olt_id || '',
          iface: r.iface || '',
          alias: r.alias || '',
          firstInactiveAt: r.first_inactive_at || null,
          lastActiveAt: r.last_active_at || null,
          daysOffline: Number(r.days_offline || 0),
          isChronic: Boolean(r.is_chronic),
          updatedAt: r.updated_at
        }));
    } catch {
      return [];
    }
  }

  // --- SQL-Computed ONU & PON Flaps (1h, 24h, 7d) ---
  recomputeFlapsFromDrops(nowMs = Date.now()) {
    if (!this.available || !this.db) return { onuFlapsCount: 0, ponFlapsCount: 0, ponRows: [], onuRows: [] };
    const t0 = performance.now();
    const cut1h = new Date(nowMs - 3600 * 1000).toISOString();
    const cut24h = new Date(nowMs - 24 * 3600 * 1000).toISOString();
    const cut7d = new Date(nowMs - 7 * 86400 * 1000).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    try {
      const onuAgg = this.db
        .prepare(`
          SELECT d.serial AS serial_key,
                 COALESCE(NULLIF(i.olt_id, ''), MAX(d.olt_id), '') AS olt_id,
                 COALESCE(NULLIF(i.gpon_iface, ''), MAX(d.iface), '') AS gpon_iface,
                 COALESCE(i.alias, '') AS alias,
                 SUM(CASE WHEN d.dropped_at >= ? THEN 1 ELSE 0 END) AS flaps_1h,
                 SUM(CASE WHEN d.dropped_at >= ? THEN 1 ELSE 0 END) AS flaps_24h,
                 COUNT(*) AS flaps_7d,
                 MAX(d.dropped_at) AS last_drop_at,
                 MAX(d.recovered_at) AS last_recover_at
          FROM onu_drop_events d
          LEFT JOIN onu_inventory i ON i.serial_key = LOWER(d.serial)
          WHERE d.dropped_at >= ?
          GROUP BY LOWER(d.serial)
        `)
        .all(cut1h, cut24h, cut7d);

      const ponMap = new Map();
      for (const r of onuAgg) {
        if (!r.olt_id || !r.gpon_iface) continue;
        const f24 = Number(r.flaps_24h || 0);
        if (f24 <= 0) continue;
        const sk = `${r.olt_id}:${r.gpon_iface}`;
        if (!ponMap.has(sk)) {
          ponMap.set(sk, {
            scopeKey: sk,
            oltId: r.olt_id,
            iface: r.gpon_iface,
            drops1h: 0,
            drops24h: 0,
            flappingCount: 0,
            serialCounts: [],
            lastFlapAt: null
          });
        }
        const b = ponMap.get(sk);
        b.drops1h += Number(r.flaps_1h || 0);
        b.drops24h += f24;
        if (f24 >= 3) b.flappingCount += 1;
        b.serialCounts.push({ serial: r.serial_key, count24h: f24 });
        if (!b.lastFlapAt || (r.last_drop_at && r.last_drop_at > b.last_drop_at)) {
          b.lastFlapAt = r.last_drop_at;
        }
      }

      const ponRows = Array.from(ponMap.values()).map((b) => ({
        scopeKey: b.scopeKey,
        oltId: b.oltId,
        iface: b.iface,
        drops1h: b.drops1h,
        drops24h: b.drops24h,
        flappingCount: b.flappingCount,
        topSerials: b.serialCounts.sort((a, c) => c.count24h - a.count24h).slice(0, 8),
        lastFlapAt: b.lastFlapAt,
        updatedAt: nowIso
      }));

      this.runTransaction((stmts) => {
        stmts.clearOnuFlapsStmt.run();
        for (const r of onuAgg) {
          stmts.upsertOnuFlapStmt.run(
            String(r.serial_key).toLowerCase(),
            String(r.olt_id || ''),
            String(r.gpon_iface || ''),
            String(r.alias || ''),
            Number(r.flaps_1h || 0),
            Number(r.flaps_24h || 0),
            Number(r.flaps_7d || 0),
            r.last_drop_at || null,
            r.last_recover_at || null,
            nowIso
          );
        }
        stmts.clearPonFlapsStmt.run();
        for (const p of ponRows) {
          stmts.upsertPonFlapStmt.run(
            p.scopeKey,
            p.oltId,
            p.iface,
            p.drops1h,
            p.drops24h,
            p.flappingCount,
            JSON.stringify(p.topSerials),
            p.lastFlapAt,
            p.updatedAt
          );
        }
      });

      this._recordQueryLatency(performance.now() - t0);
      return {
        onuFlapsCount: onuAgg.length,
        ponFlapsCount: ponRows.length,
        ponRows,
        onuRows: onuAgg.map((r) => ({
          serialKey: String(r.serial_key).toLowerCase(),
          oltId: r.olt_id,
          iface: r.gpon_iface,
          alias: r.alias,
          flaps1h: Number(r.flaps_1h || 0),
          flaps24h: Number(r.flaps_24h || 0),
          flaps7d: Number(r.flaps_7d || 0),
          lastDropAt: r.last_drop_at || null,
          lastRecoverAt: r.last_recover_at || null
        }))
      };
    } catch {
      return { onuFlapsCount: 0, ponFlapsCount: 0, ponRows: [], onuRows: [] };
    }
  }

  insertPonEvent({ oltId, iface = '', eventType, affectedCount = 0, details = {}, occurredAt = '' } = {}) {
    if (!this.available || !oltId || !eventType) return false;
    try {
      this._stmts.insertPonEventStmt.run(
        String(oltId),
        String(iface || ''),
        String(eventType),
        Number(affectedCount || 0),
        JSON.stringify(details || {}),
        String(occurredAt || new Date().toISOString())
      );
      return true;
    } catch {
      return false;
    }
  }

  listOnuFlaps({ oltId = '', iface = '', minFlaps24h = 1, limit = 100 } = {}) {
    if (!this.available || !this.db) return [];
    try {
      const where = ['flaps_24h >= ?'];
      const args = [Math.max(0, Number(minFlaps24h) || 0)];
      if (oltId) {
        where.push('olt_id = ?');
        args.push(String(oltId));
      }
      if (iface) {
        where.push('LOWER(gpon_iface) = ?');
        args.push(String(iface).trim().toLowerCase());
      }
      const lim = Math.max(1, Math.min(500, Number(limit) || 100));
      return this.db
        .prepare(`SELECT * FROM onu_flaps WHERE ${where.join(' AND ')} ORDER BY flaps_24h DESC, flaps_1h DESC, flaps_7d DESC LIMIT ?`)
        .all(...args, lim)
        .map((r) => ({
          serial: r.serial_key,
          serialKey: r.serial_key,
          oltId: r.olt_id,
          iface: r.gpon_iface,
          alias: r.alias,
          flaps1h: Number(r.flaps_1h || 0),
          flaps24h: Number(r.flaps_24h || 0),
          flaps7d: Number(r.flaps_7d || 0),
          lastDropAt: r.last_drop_at,
          lastRecoverAt: r.last_recover_at,
          updatedAt: r.updated_at
        }));
    } catch {
      return [];
    }
  }

  getOnuFlapsBySerial(serial) {
    if (!this.available || !this.db || !serial) return null;
    try {
      const r = this.db.prepare('SELECT * FROM onu_flaps WHERE serial_key = ?').get(String(serial).trim().toLowerCase());
      if (!r) return null;
      return {
        serial: r.serial_key,
        flaps1h: Number(r.flaps_1h || 0),
        flaps24h: Number(r.flaps_24h || 0),
        flaps7d: Number(r.flaps_7d || 0),
        lastDropAt: r.last_drop_at,
        lastRecoverAt: r.last_recover_at
      };
    } catch {
      return null;
    }
  }

  upsertPonFlapsBatch(rows = []) {
    if (!this.available || !Array.isArray(rows)) return 0;
    let saved = 0;
    try {
      this.runTransaction((stmts) => {
        stmts.clearPonFlapsStmt.run();
        for (const r of rows) {
          if (!r?.scopeKey || Number(r.drops24h || 0) <= 0) continue;
          stmts.upsertPonFlapStmt.run(
            String(r.scopeKey),
            String(r.oltId || ''),
            String(r.iface || ''),
            Number(r.drops1h || 0),
            Number(r.drops24h || 0),
            Number(r.flappingCount || 0),
            JSON.stringify(Array.isArray(r.topSerials) ? r.topSerials.slice(0, 10) : []),
            r.lastFlapAt || null,
            String(r.updatedAt || new Date().toISOString())
          );
          saved++;
        }
      });
    } catch {}
    return saved;
  }

  listPonFlaps(limit = 100) {
    if (!this.available) return [];
    try {
      return this._stmts.listPonFlapsStmt
        .all(Math.max(1, Math.min(500, Number(limit) || 100)))
        .map((r) => {
          let topSerials = [];
          try {
            topSerials = JSON.parse(r.top_serials_json || '[]');
          } catch {}
          return {
            scopeKey: r.scope_key,
            oltId: r.olt_id,
            iface: r.iface,
            drops1h: Number(r.drops_1h || 0),
            drops24h: Number(r.drops_24h || 0),
            flappingCount: Number(r.flapping_count || 0),
            topSerials,
            lastFlapAt: r.last_flap_at || null,
            updatedAt: r.updated_at
          };
        });
    } catch {
      return [];
    }
  }

  // --- Universal Manual Annotations (Unified with manual_notes) ---
  _loadManualNotesAll() {
    if (!this.available) return [];
    if (Array.isArray(this._manualNotesCache)) return this._manualNotesCache;
    try {
      const v2Rows = this._stmts.listManualAnnotationsStmt.all();
      const rows = v2Rows.map((r) => {
        let tags = [];
        try {
          tags = JSON.parse(r.tags_json || '[]');
        } catch {}
        if (!Array.isArray(tags)) tags = [];
        return {
          id: r.id,
          scopeType: r.scope_type || 'onu',
          targetType: r.scope_type || 'onu',
          scopeKey: r.scope_key || '',
          targetKey: r.scope_key || '',
          oltId: r.olt_id || '',
          gponIface: r.gpon_iface || '',
          iface: r.gpon_iface || '',
          ctoCaixa: r.cto_caixa || '',
          noteType: r.note_type || 'note',
          title: r.title || '',
          content: r.content || '',
          body: r.content || '',
          tags,
          vip: Boolean(r.vip),
          isVip: Boolean(r.vip),
          ignoreInMassiva: Boolean(r.ignore_in_massiva),
          suppressMassiva: Boolean(r.ignore_in_massiva),
          expiresAt: r.expires_at || null,
          createdBy: r.created_by || '',
          updatedBy: r.updated_by || '',
          createdAt: r.created_at,
          updatedAt: r.updated_at
        };
      });
      this._manualNotesCache = rows;
      return rows;
    } catch {
      return [];
    }
  }

  listManualAnnotations({
    scopeType = '',
    targetType = '',
    scopeKey = '',
    targetKey = '',
    oltId = '',
    noteType = '',
    vipOnly = false,
    ignoreInMassivaOnly = false,
    includeExpired = true,
    limit = 500
  } = {}) {
    let rows = this._loadManualNotesAll();
    const st = String(scopeType || targetType || '').trim().toLowerCase();
    const sk = String(scopeKey || targetKey || '').trim().toLowerCase();
    const nt = String(noteType || '').trim().toLowerCase();
    const oid = String(oltId || '').trim();
    const nowMs = Date.now();
    if (!includeExpired) {
      rows = rows.filter((r) => !r.expiresAt || (Date.parse(r.expiresAt) || Infinity) > nowMs);
    }
    if (st) rows = rows.filter((r) => String(r.scopeType || '').toLowerCase() === st);
    if (sk) rows = rows.filter((r) => String(r.scopeKey || '').toLowerCase().includes(sk) || String(r.ctoCaixa || '').toLowerCase().includes(sk));
    if (nt) rows = rows.filter((r) => String(r.noteType || '').toLowerCase() === nt);
    if (oid) rows = rows.filter((r) => !r.oltId || r.oltId === oid);
    if (vipOnly) rows = rows.filter((r) => r.vip);
    if (ignoreInMassivaOnly) rows = rows.filter((r) => r.ignoreInMassiva);
    const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
    return rows.slice(0, lim);
  }

  listManualNotes(filters = {}) {
    return this.listManualAnnotations(filters);
  }

  upsertManualAnnotation(input = {}, actorUser = '') {
    if (!this.available) return null;
    const nowIso = new Date().toISOString();
    const id = String(input.id || '').trim() || `ma-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const allowedScopes = new Set(['olt', 'pon', 'onu', 'cto', 'global', 'client']);
    const rawScope = String(input.scopeType || input.targetType || 'onu').trim().toLowerCase().slice(0, 24);
    const scopeType = allowedScopes.has(rawScope) ? rawScope : 'onu';
    let scopeKey = String(input.scopeKey || input.targetKey || (scopeType === 'global' ? 'global' : '')).trim().slice(0, 120);
    if (scopeType === 'global' && !scopeKey) scopeKey = 'global';
    if (!scopeKey) throw new Error('Informe scopeKey/targetKey (serial, PON, CTO, OLT ou global).');

    const noteType = String(input.noteType || 'info').trim().toLowerCase().slice(0, 32);
    const effectiveActor = String(actorUser || input.updatedBy || 'operador').trim().slice(0, 64);
    const content = String(
      input.content !== undefined
        ? input.content
        : input.body !== undefined
        ? input.body
        : input.observacoes || ''
    )
      .trim()
      .slice(0, 2000);
    const rawTags = Array.isArray(input.tags)
      ? input.tags
      : typeof input.tags === 'string'
      ? input.tags.split(',').map((t) => t.trim())
      : [];
    const tags = [...new Set(rawTags.map((t) => String(t || '').trim().slice(0, 40)).filter(Boolean))].slice(0, 16);
    const ctoCaixa = String(input.ctoCaixa || input.cto_caixa || (scopeType === 'cto' ? scopeKey : '')).trim().slice(0, 64);
    const vip = Boolean(input.vip ?? input.isVip ?? noteType === 'vip');
    const ignoreInMassiva = Boolean(
      input.ignoreInMassiva ?? input.ignore_in_massiva ?? input.suppressMassiva ?? noteType === 'outage_exception'
    );
    const gponIface = String(input.gponIface || input.iface || '').trim().slice(0, 40);
    const oltId = String(input.oltId || '').trim().slice(0, 60);
    const title = String(input.title || '').trim().slice(0, 140);
    const expiresAt = input.expiresAt ? String(input.expiresAt).trim() : null;

    const existing = this._loadManualNotesAll().find((x) => x.id === id);
    const createdBy = String(existing?.createdBy || input.createdBy || effectiveActor).trim().slice(0, 64);
    const createdAt = String(existing?.createdAt || input.createdAt || nowIso);

    const record = {
      id,
      scopeType,
      targetType: scopeType,
      scopeKey,
      targetKey: scopeKey,
      oltId,
      gponIface,
      iface: gponIface,
      ctoCaixa,
      noteType,
      title,
      content,
      body: content,
      tags,
      vip,
      isVip: vip,
      ignoreInMassiva,
      suppressMassiva: ignoreInMassiva,
      expiresAt,
      createdBy,
      updatedBy: effectiveActor,
      createdAt,
      updatedAt: nowIso
    };

    this.runTransaction((stmts) => {
      stmts.upsertManualAnnotationStmt.run(
        record.id,
        record.scopeType,
        record.scopeKey,
        record.oltId,
        record.gponIface,
        record.ctoCaixa,
        record.noteType,
        record.title,
        record.content,
        JSON.stringify(record.tags),
        record.vip ? 1 : 0,
        record.ignoreInMassiva ? 1 : 0,
        record.expiresAt,
        record.createdBy,
        record.updatedBy,
        record.createdAt,
        record.updatedAt
      );
      stmts.upsertManualNoteStmt.run(
        record.id,
        record.targetType,
        record.targetKey,
        record.oltId,
        record.iface,
        record.noteType,
        record.title,
        record.body,
        record.isVip ? 1 : 0,
        record.suppressMassiva ? 1 : 0,
        record.createdBy,
        record.updatedBy,
        record.createdAt,
        record.updatedAt
      );
    });
    this._manualNotesCache = null;
    if (this.ftsAvailable) {
      if (scopeType === 'onu') this.refreshFtsForSerial(scopeKey);
      else if (scopeType === 'cto') this.rebuildSearchFts();
    }
    return record;
  }

  upsertManualNote(input = {}, actorUser = '') {
    return this.upsertManualAnnotation(input, actorUser);
  }

  deleteManualAnnotation(id) {
    if (!this.available || !id) return false;
    try {
      const existing = this._loadManualNotesAll().find((x) => x.id === String(id));
      let ch = 0;
      this.runTransaction((stmts) => {
        ch += Number(stmts.deleteManualAnnotationStmt.run(String(id))?.changes || 0);
        ch += Number(stmts.deleteManualNoteStmt.run(String(id))?.changes || 0);
      });
      if (ch > 0) {
        this._manualNotesCache = null;
        if (existing && this.ftsAvailable && existing.scopeType === 'onu') {
          this.refreshFtsForSerial(existing.scopeKey);
        }
      }
      return ch > 0;
    } catch {
      return false;
    }
  }

  deleteManualNote(id) {
    return this.deleteManualAnnotation(id);
  }

  isOutageSuppressedByManualNote({ oltId = '', iface = '', serial = '', cto = '' } = {}) {
    if (!this.available) return false;
    const rows = this._loadManualNotesAll();
    const cleanOlt = String(oltId || '').trim();
    const cleanOltLow = cleanOlt.toLowerCase();
    const cleanIface = String(iface || '').trim().toLowerCase();
    const cleanSer = String(serial || '').trim().toLowerCase();
    const cleanCto = String(cto || '').trim().toLowerCase();
    const nowMs = Date.now();

    for (const r of rows) {
      if (!r.ignoreInMassiva && !r.suppressMassiva) continue;
      if (r.expiresAt && (Date.parse(r.expiresAt) || Infinity) <= nowMs) continue;
      const st = String(r.scopeType || r.targetType || '').toLowerCase();
      const tk = String(r.scopeKey || r.targetKey || '').trim().toLowerCase();
      if (st === 'global' && (tk === '*' || tk === 'global' || tk === 'all' || tk === 'network')) return true;
      if (st === 'olt' && cleanOltLow && tk === cleanOltLow) return true;
      if (st === 'pon' && cleanOltLow && cleanIface && (!r.oltId || r.oltId.toLowerCase() === cleanOltLow) && tk === cleanIface) {
        return true;
      }
      if (st === 'pon' && cleanOltLow && cleanIface && tk === `${cleanOltLow}:${cleanIface}`) return true;
      if (st === 'onu' && cleanSer && tk === cleanSer) return true;
      if (st === 'cto' && cleanCto && (tk === cleanCto || String(r.ctoCaixa || '').trim().toLowerCase() === cleanCto)) return true;
    }
    return false;
  }

  // --- Autonomous Analysis Findings (Read-Only Advisory) ---
  syncAnalysisFindingsCycle(findings = [], missingCycleCounts = new Map(), hysteresisCycles = 2) {
    if (!this.available || !this.db) return { upserted: 0, resolved: 0 };
    const nowIso = new Date().toISOString();
    const seenKeys = new Set();
    let upserted = 0;
    let resolved = 0;
    try {
      this.runTransaction((stmts, db) => {
        for (const f of findings) {
          if (!f?.findingKey) continue;
          const fk = String(f.findingKey);
          seenKeys.add(fk);
          missingCycleCounts.delete(fk);
          stmts.upsertFindingStmt.run(
            fk,
            String(f.scopeType || 'onu'),
            String(f.scopeKey || ''),
            String(f.oltId || ''),
            String(f.gponIface || f.iface || ''),
            String(f.serialKey || f.serial || '').toLowerCase(),
            String(f.category || 'general'),
            String(f.severity || 'warn'),
            String(f.title || ''),
            JSON.stringify(f.facts || {}),
            JSON.stringify(f.hypothesis || {}),
            nowIso,
            nowIso
          );
          upserted++;
        }

        const openRows = db
          .prepare("SELECT finding_key FROM analysis_findings WHERE state IN ('open', 'acknowledged')")
          .all();
        for (const row of openRows) {
          const fk = row.finding_key;
          if (seenKeys.has(fk)) continue;
          const misses = (missingCycleCounts.get(fk) || 0) + 1;
          if (misses >= Math.max(1, hysteresisCycles)) {
            const ch = Number(stmts.resolveFindingByKeyStmt.run(nowIso, fk)?.changes || 0);
            if (ch > 0) resolved += ch;
            missingCycleCounts.delete(fk);
          } else {
            missingCycleCounts.set(fk, misses);
          }
        }
      });
    } catch {}
    return { upserted, resolved };
  }

  listAnalysisFindings({ state = 'open', category = '', severity = '', oltId = '', serial = '', limit = 200 } = {}) {
    if (!this.available || !this.db) return [];
    try {
      const where = [];
      const args = [];
      if (state && state !== 'all') {
        if (state === 'active' || state === 'open_or_ack') {
          where.push("state IN ('open', 'acknowledged')");
        } else {
          where.push('state = ?');
          args.push(String(state));
        }
      }
      if (category) {
        where.push('category = ?');
        args.push(String(category));
      }
      if (severity) {
        where.push('severity = ?');
        args.push(String(severity));
      }
      if (oltId) {
        where.push('olt_id = ?');
        args.push(String(oltId));
      }
      if (serial) {
        where.push('serial_key = ?');
        args.push(String(serial).trim().toLowerCase());
      }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
      return this.db
        .prepare(`
          SELECT * FROM analysis_findings
          ${wSql}
          ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END ASC, last_seen_at DESC
          LIMIT ?
        `)
        .all(...args, lim)
        .map((r) => {
          let facts = {};
          let hypothesis = {};
          try {
            facts = JSON.parse(r.facts_json || '{}');
          } catch {}
          try {
            hypothesis = JSON.parse(r.hypothesis_json || '{}');
          } catch {}
          return {
            id: r.id,
            findingKey: r.finding_key,
            scopeType: r.scope_type,
            scopeKey: r.scope_key,
            oltId: r.olt_id,
            gponIface: r.gpon_iface,
            serialKey: r.serial_key,
            category: r.category,
            severity: r.severity,
            title: r.title,
            facts,
            hypothesis,
            state: r.state,
            occurrencesCount: Number(r.occurrences_count || 1),
            firstSeenAt: r.first_seen_at,
            lastSeenAt: r.last_seen_at,
            resolvedAt: r.resolved_at,
            ackBy: r.ack_by,
            ackAt: r.ack_at
          };
        });
    } catch {
      return [];
    }
  }

  ackAnalysisFinding(idOrKey, actorUser = 'operador') {
    if (!this.available || !idOrKey) return false;
    try {
      const k = String(idOrKey).trim();
      const ch = Number(
        this._stmts.ackFindingByIdStmt.run(String(actorUser || 'operador').slice(0, 64), new Date().toISOString(), k, k)?.changes || 0
      );
      return ch > 0;
    } catch {
      return false;
    }
  }

  // --- External Incidents Cache (Hub / External NOC) ---
  upsertExternalIncidentsBatch(items = [], source = 'hub') {
    if (!this.available || !Array.isArray(items) || items.length === 0) return 0;
    const nowIso = new Date().toISOString();
    let count = 0;
    try {
      this.runTransaction((stmts) => {
        for (const it of items) {
          const extId = String(it?.id || it?.externalId || '').trim();
          if (!extId) continue;
          const incKey = `${source}:${extId}`;
          stmts.upsertExternalIncidentStmt.run(
            incKey,
            String(source),
            extId,
            String(it.category || it.cause || it.kind || 'network'),
            String(it.status || 'active'),
            String(it.city || ''),
            String(it.olt || it.oltHint || ''),
            String(it.pon || it.ponHint || ''),
            Number(it.affected || it.customers_down || it.affectedCount || 0),
            Number(it.restored || it.restoredCount || 0),
            it.started_at || it.startedAt || null,
            JSON.stringify(it),
            nowIso
          );
          count++;
        }
      });
    } catch {}
    return count;
  }

  listExternalIncidents(source = '', limit = 50) {
    if (!this.available || !this.db) return [];
    try {
      const lim = Math.max(1, Math.min(200, Number(limit) || 50));
      const rows = source
        ? this.db
            .prepare('SELECT * FROM external_incidents_cache WHERE source = ? ORDER BY updated_at DESC LIMIT ?')
            .all(String(source), lim)
        : this.db.prepare('SELECT * FROM external_incidents_cache ORDER BY updated_at DESC LIMIT ?').all(lim);
      return rows.map((r) => {
        let payload = {};
        try {
          payload = JSON.parse(r.payload_json || '{}');
        } catch {}
        return {
          incidentKey: r.incident_key,
          source: r.source,
          externalId: r.external_id,
          category: r.category,
          status: r.status,
          city: r.city,
          oltHint: r.olt_hint,
          ponHint: r.pon_hint,
          affectedCount: Number(r.affected_count || 0),
          restoredCount: Number(r.restored_count || 0),
          startedAt: r.started_at,
          updatedAt: r.updated_at,
          payload
        };
      });
    } catch {
      return [];
    }
  }

  // --- Drop Events SQL Query & Periodic WAL Maintenance ---
  queryOnuDropEventsSql({ serial = '', oltId = '', iface = '', cause = '', from = '', to = '', includeRecovered = true, limit = 500, offset = 0 } = {}) {
    if (!this.available || !this.db) return null;
    try {
      const where = [];
      const args = [];
      if (!includeRecovered) where.push('recovered_at IS NULL');
      if (oltId) {
        where.push('olt_id = ?');
        args.push(String(oltId));
      }
      if (iface) {
        where.push('iface = ?');
        args.push(String(iface));
      }
      if (cause) {
        where.push('LOWER(root_cause) = ?');
        args.push(String(cause).trim().toLowerCase());
      }
      if (from) {
        where.push('dropped_at >= ?');
        args.push(String(from));
      }
      if (to) {
        const toNorm = /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim()) ? `${String(to).trim()}T23:59:59.999Z` : String(to);
        where.push('dropped_at <= ?');
        args.push(toNorm);
      }
      if (serial) {
        where.push('(LOWER(serial) LIKE ? OR LOWER(event_json) LIKE ?)');
        const pat = `%${String(serial).trim().toLowerCase()}%`;
        args.push(pat, pat);
      }
      const wSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const totalRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM onu_drop_events ${wSql}`).get(...args);
      const off = Math.max(0, Number(offset) || 0);
      const lim = Math.max(1, Math.min(5000, Number(limit) || 500));
      const rows = this.db
        .prepare(`SELECT event_json FROM onu_drop_events ${wSql} ORDER BY dropped_at DESC LIMIT ? OFFSET ?`)
        .all(...args, lim, off);
      const items = rows
        .map((r) => {
          try {
            return JSON.parse(r.event_json);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      return { total: Number(totalRow?.cnt || items.length), items };
    } catch {
      return null;
    }
  }

  recordOltHealthSample({
    oltId,
    oltName = '',
    reachable = true,
    latencyMs = null,
    cpuPct = null,
    ramPct = null,
    tempC = null,
    totalOnus = 0,
    onlineOnus = 0,
    offlineOnus = 0,
    invalidOnus = 0,
    unconfOnus = 0,
    rxMbps = null,
    txMbps = null,
    sampleReason = '',
    sampledAt = ''
  } = {}) {
    if (!this.available || !oltId || !this._stmts.insertOltHealthStmt) return false;
    const id = String(oltId).trim();
    const reachInt = reachable ? 1 : 0;
    const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(2)) : null);
    const lat = numOrNull(latencyMs);
    const cpu = numOrNull(cpuPct);
    const ram = numOrNull(ramPct);
    const temp = numOrNull(tempC);
    const rx = numOrNull(rxMbps);
    const tx = numOrNull(txMbps);
    const tot = Math.max(0, Number(totalOnus) || 0);
    const onl = Math.max(0, Number(onlineOnus) || 0);
    const off = Math.max(0, Number(offlineOnus) || 0);
    const inv = Math.max(0, Number(invalidOnus) || 0);
    const unc = Math.max(0, Number(unconfOnus) || 0);
    const nowMs = sampledAt ? Date.parse(sampledAt) || Date.now() : Date.now();
    const prev = this._lastOltHealthSample.get(id);
    let reason = sampleReason || 'initial';

    if (prev && !sampleReason) {
      const elapsedMs = nowMs - prev.tsMs;
      const reachChanged = reachInt !== prev.reachable;
      const onuDelta = Math.abs(onl - prev.onlineOnus) >= 2 || Math.abs(off - prev.offlineOnus) >= 2;
      const cpuDelta = cpu !== null && prev.cpuPct !== null ? Math.abs(cpu - prev.cpuPct) >= 8 : false;
      const ramDelta = ram !== null && prev.ramPct !== null ? Math.abs(ram - prev.ramPct) >= 8 : false;
      const latDelta = lat !== null && prev.latencyMs !== null ? Math.abs(lat - prev.latencyMs) >= 25 : false;
      const rxDelta =
        rx !== null && prev.rxMbps !== null && prev.rxMbps > 5
          ? Math.abs(rx - prev.rxMbps) / prev.rxMbps >= 0.15
          : rx !== null && prev.rxMbps !== null
          ? Math.abs(rx - prev.rxMbps) >= 25
          : false;
      const txDelta =
        tx !== null && prev.txMbps !== null && prev.txMbps > 5
          ? Math.abs(tx - prev.txMbps) / prev.txMbps >= 0.15
          : tx !== null && prev.txMbps !== null
          ? Math.abs(tx - prev.txMbps) >= 25
          : false;
      if (!reachChanged && !onuDelta && !cpuDelta && !ramDelta && !latDelta && !rxDelta && !txDelta && elapsedMs < 15 * 60 * 1000) {
        return false;
      }
      reason = reachChanged ? 'reachability_change' : onuDelta ? 'onu_delta' : cpuDelta || ramDelta || latDelta ? 'resource_delta' : rxDelta || txDelta ? 'traffic_delta' : 'periodic_window';
    }

    const iso = sampledAt || new Date(nowMs).toISOString();
    try {
      this._stmts.insertOltHealthStmt.run(
        id,
        String(oltName || id),
        reachInt,
        lat,
        cpu,
        ram,
        temp,
        tot,
        onl,
        off,
        inv,
        unc,
        rx,
        tx,
        reason,
        iso
      );
      this._lastOltHealthSample.set(id, {
        tsMs: nowMs,
        reachable: reachInt,
        latencyMs: lat,
        cpuPct: cpu,
        ramPct: ram,
        onlineOnus: onl,
        offlineOnus: off,
        rxMbps: rx,
        txMbps: tx
      });
      return true;
    } catch {
      return false;
    }
  }

  recordOltEvent({ oltId, oltName = '', eventType, severity = 'info', details = {}, occurredAt = '' } = {}) {
    if (!this.available || !oltId || !eventType || !this._stmts.insertOltEventStmt) return false;
    try {
      this._stmts.insertOltEventStmt.run(
        String(oltId),
        String(oltName || oltId),
        String(eventType),
        String(severity || 'info'),
        JSON.stringify(details && typeof details === 'object' ? details : {}),
        occurredAt || new Date().toISOString()
      );
      return true;
    } catch {
      return false;
    }
  }

  _downsampleSeries(items, maxPoints = 240) {
    if (!Array.isArray(items) || items.length <= maxPoints) return items || [];
    const out = [];
    const step = (items.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i++) {
      out.push(items[Math.round(i * step)]);
    }
    return out;
  }

  _ensureAdditiveInventoryColumns(db) {
    try {
      const existing = new Set(
        db.prepare('PRAGMA table_info(onu_inventory)').all().map((c) => String(c.name || '').toLowerCase())
      );
      const cols = [
        ['bip8_errors', 'INTEGER NOT NULL DEFAULT 0'],
        ['fec_uncorrected', 'INTEGER NOT NULL DEFAULT 0'],
        ['crc_errors', 'INTEGER NOT NULL DEFAULT 0'],
        ['last_error_delta', 'INTEGER NOT NULL DEFAULT 0'],
        ['last_drop_reason', "TEXT NOT NULL DEFAULT ''"],
        ['duplicate_locations_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['stability_score', 'INTEGER NOT NULL DEFAULT 100'],
        ['last_deep_check_at', 'TEXT'],
        ['firmware_version', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [name, ddl] of cols) {
        if (!existing.has(name)) {
          db.exec(`ALTER TABLE onu_inventory ADD COLUMN ${name} ${ddl};`);
        }
      }
    } catch (err) {
      console.warn('[ParksNM][SQLITE] Aviso ao garantir colunas aditivas em onu_inventory:', err?.message || err);
    }
  }

  _scheduleV5LeanCleanup() {
    try {
      const flag = this.getMeta('v5_lean_cleanup_done')?.value;
      if (flag === '1') return;
      if (this._v5CleanupTimer) clearTimeout(this._v5CleanupTimer);
      this._v5CleanupTimer = setTimeout(() => {
        this._v5CleanupTimer = null;
        if (this.available && this.db) this._maybeRunV5LeanCleanup();
      }, 8000);
      if (typeof this._v5CleanupTimer.unref === 'function') this._v5CleanupTimer.unref();
    } catch {}
  }

  runV5LeanCleanupNow() {
    return this._maybeRunV5LeanCleanup();
  }

  _maybeRunV5LeanCleanup() {
    try {
      const flag = this.getMeta('v5_lean_cleanup_done')?.value;
      if (flag === '1') return;
      const stats = {
        legacySignalCleared: 0,
        noiseTransientDeleted: 0,
        duplicateDropsDeleted: 0,
        closedPossibleOutagesPruned: 0,
        alarmsPruned: 0,
        oltHealthReachFixed: 0,
        vacuumed: false
      };
      // 1) Elimina duplicação na tabela legada onu_signal_history quando onu_optical_history já existe
      const optCnt = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM onu_optical_history').get()?.cnt || 0);
      if (optCnt > 0) {
        stats.legacySignalCleared = Number(this.db.prepare('DELETE FROM onu_signal_history').run()?.changes || 0);
      }
      // 2) Limpa noise_transient e re-executa purga de quedas de duplicatas
      stats.noiseTransientDeleted = Number(
        this.db.prepare("DELETE FROM onu_drop_events WHERE root_cause = 'noise_transient'").run()?.changes || 0
      );
      const dupRes = this.purgeDuplicatePingPongDrops();
      stats.duplicateDropsDeleted = Number(dupRes?.deletedDuplicateDrops || 0) + Number(dupRes?.deletedTransientDrops || 0);
      // 3) Poda possible_* fechados > 7d e alarm_events > 30d / excedente > 5000
      const posCut = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
      stats.closedPossibleOutagesPruned = Number(this._stmts.pruneClosedPossibleOutagesStmt.run(posCut)?.changes || 0);
      const almCut = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
      stats.alarmsPruned += Number(this._stmts.pruneAlarmsStmt.run(almCut)?.changes || 0);
      stats.alarmsPruned += Number(this._stmts.pruneExcessAlarmsStmt.run(5000)?.changes || 0);
      // 4) Corrige reachable=0 falsos onde a própria OLT reportou RAM via SNMP/SSH
      stats.oltHealthReachFixed = Number(
        this.db.prepare('UPDATE olt_health_history SET reachable = 1 WHERE reachable = 0 AND ram_pct IS NOT NULL').run()?.changes || 0
      );
      const oldBogusCut = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
      this.db.prepare("DELETE FROM olt_health_history WHERE sample_reason = 'olt_unreachable' AND sampled_at < ?").run(oldBogusCut);
      // 5) Recupera espaço em disco (521 MB -> < 70 MB)
      try {
        this.db.exec('PRAGMA optimize;');
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        if (stats.legacySignalCleared > 1000 || stats.noiseTransientDeleted > 100 || stats.closedPossibleOutagesPruned > 500) {
          this.db.exec('VACUUM;');
          this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          stats.vacuumed = true;
        }
      } catch (vacErr) {
        console.warn('[ParksNM][SQLITE] Aviso ao compactar banco na V5:', vacErr?.message || vacErr);
      }
      this.setMeta('v5_lean_cleanup_done', '1');
      this.setMeta('v5_lean_cleanup_stats', JSON.stringify(stats));
      console.log(`[ParksNM][SQLITE] Limpeza V5 concluída: ${JSON.stringify(stats)}`);
    } catch (err) {
      console.warn('[ParksNM][SQLITE] Aviso na limpeza V5:', err?.message || err);
    }
  }

  _maybeRunV4PingPongPurge() {
    try {
      const flag = this.getMeta('v4_pingpong_purged_v2')?.value;
      if (flag === '1') return;
      const res = this.purgeDuplicatePingPongDrops();
      this.setMeta('v4_pingpong_purged_v2', '1');
      this.setMeta('v4_pingpong_purge_stats', JSON.stringify(res));
      if (res.deletedDuplicateDrops > 0 || res.deletedTransientDrops > 0) {
        console.log(
          `[ParksNM][SQLITE] Purga V4 (v2) concluída: ${res.deletedDuplicateDrops} quedas falsas de duplicidade e ${res.deletedTransientDrops} transientes <15s removidas (restam ${res.remainingDrops} reais).`
        );
      }
    } catch (err) {
      console.warn('[ParksNM][SQLITE] Aviso na purga V4:', err?.message || err);
    }
  }

  purgeDuplicatePingPongDrops() {
    if (!this.available || !this.db) {
      return { ok: false, deletedDuplicateDrops: 0, deletedTransientDrops: 0, remainingDrops: 0 };
    }
    let deletedDuplicateDrops = 0;
    let deletedTransientDrops = 0;
    try {
      // 1) Coleta todos os seriais candidatos a duplicidade (multi-OLT em drops, finding, ou duplicate_locations_json)
      const multiOltRows = this.db.prepare(`
        SELECT lower(serial) AS serial_key
        FROM onu_drop_events
        WHERE olt_id IS NOT NULL AND olt_id != ''
        GROUP BY lower(serial)
        HAVING COUNT(DISTINCT olt_id) >= 2
      `).all();
      const dupFindingRows = this.db.prepare(`
        SELECT DISTINCT lower(serial_key) AS serial_key
        FROM analysis_findings
        WHERE category = 'duplicate_serial_across_olts' AND serial_key IS NOT NULL AND serial_key != ''
      `).all();
      const dupInvRows = this.db.prepare(`
        SELECT lower(serial_key) AS serial_key
        FROM onu_inventory
        WHERE duplicate_locations_json IS NOT NULL
          AND duplicate_locations_json != ''
          AND duplicate_locations_json != '[]'
      `).all();

      const candidateKeys = new Set();
      for (const r of multiOltRows) if (r.serial_key) candidateKeys.add(r.serial_key);
      for (const f of dupFindingRows) if (f.serial_key) candidateKeys.add(f.serial_key);
      for (const r of dupInvRows) if (r.serial_key) candidateKeys.add(r.serial_key);

      const invStmt = this.db.prepare(`
        SELECT olt_id, gpon_iface, status FROM onu_inventory WHERE serial_key = ?
      `);
      const optPrimaryStmt = this.db.prepare(`
        SELECT olt_id FROM onu_optical_history
        WHERE serial_key = ?
          AND olt_id IS NOT NULL AND olt_id != ''
          AND upper(status) LIKE '%ACTIVE%'
          AND upper(status) NOT LIKE '%INACTIVE%'
          AND upper(status) NOT LIKE '%INVALID%'
          AND rx_dbm IS NOT NULL
        ORDER BY sampled_at DESC
        LIMIT 1
      `);
      const delOtherOlt = this.db.prepare(`
        DELETE FROM onu_drop_events
        WHERE lower(serial) = ? AND olt_id != ?
      `);

      this.db.exec('BEGIN IMMEDIATE;');
      try {
        for (const sk of candidateKeys) {
          let primaryOltId = '';
          const inv = invStmt.get(sk);
          if (inv && /^ACTIVE/i.test(String(inv.status || '')) && !/INACTIVE|INVALID/i.test(String(inv.status || '')) && inv.olt_id) {
            primaryOltId = String(inv.olt_id);
          } else {
            const opt = optPrimaryStmt.get(sk);
            if (opt?.olt_id) primaryOltId = String(opt.olt_id);
          }
          if (!primaryOltId) continue;
          deletedDuplicateDrops += Number(delOtherOlt.run(sk, primaryOltId)?.changes || 0);
        }

        // 2) Remove micro-oscilações transitórias <15s sem causa real e sem incidente
        const candShort = this.db.prepare(`
          SELECT id, dropped_at, recovered_at, root_cause, event_json
          FROM onu_drop_events
          WHERE recovered_at IS NOT NULL AND (incident_id IS NULL OR incident_id = '')
        `).all();
        const delById = this.db.prepare('DELETE FROM onu_drop_events WHERE id = ?');
        for (const r of candShort) {
          const ms = Date.parse(r.recovered_at) - Date.parse(r.dropped_at);
          if (!Number.isFinite(ms) || ms < 0 || ms >= 15000) continue;
          let ev = {};
          try { ev = JSON.parse(r.event_json || '{}'); } catch {}
          const reason = String(ev.deactivationReason || '').trim();
          const hasRealReason = Boolean(reason && !/^(none|unknown|null)$/i.test(reason));
          const rc = String(r.root_cause || '').toLowerCase();
          if (!hasRealReason && (rc === 'unknown' || rc === 'individual_los' || rc === 'pending_cause' || rc === 'noise_transient' || rc === 'unclassified_drop')) {
            deletedTransientDrops += Number(delById.run(r.id)?.changes || 0);
          }
        }
        this.db.exec('COMMIT;');
      } catch (innerErr) {
        try { this.db.exec('ROLLBACK;'); } catch {}
        throw innerErr;
      }

      this.recomputeFlapsFromDrops(Date.now());
      const remainingDrops = Number(this.db.prepare('SELECT COUNT(*) AS n FROM onu_drop_events').get()?.n || 0);
      return { ok: true, deletedDuplicateDrops, deletedTransientDrops, remainingDrops };
    } catch (err) {
      return { ok: false, error: err?.message || String(err), deletedDuplicateDrops, deletedTransientDrops, remainingDrops: 0 };
    }
  }

  recordOnuErrorSample({
    serial,
    oltId = '',
    iface = '',
    bip8Errors = 0,
    fecCorrected = 0,
    fecUncorrected = 0,
    ploamCrc = 0,
    omciCrc = 0,
    ethRxErrors = 0,
    ethTxErrors = 0,
    ethDropped = 0,
    sampleReason = 'periodic',
    sampledAt = ''
  } = {}) {
    if (!this.available || !serial || !this._stmts.insertOnuErrorStmt) return false;
    const sKey = String(serial).trim().toLowerCase();
    const n = (v) => Math.max(0, Math.round(Number(v) || 0));
    const bip8 = n(bip8Errors);
    const fecC = n(fecCorrected);
    const fecU = n(fecUncorrected);
    const pCrc = n(ploamCrc);
    const oCrc = n(omciCrc);
    const eRx = n(ethRxErrors);
    const eTx = n(ethTxErrors);
    const eDrp = n(ethDropped);
    const nowMs = sampledAt ? Date.parse(sampledAt) || Date.now() : Date.now();
    const iso = sampledAt || new Date(nowMs).toISOString();

    let prev = this._lastOnuErrorSample.get(sKey);
    if (!prev && this.db) {
      try {
        const r = this.db.prepare('SELECT bip8_errors, fec_corrected, fec_uncorrected, ploam_crc, omci_crc, eth_rx_errors, eth_tx_errors, eth_dropped, sampled_at FROM onu_error_history WHERE serial_key = ? ORDER BY sampled_at DESC LIMIT 1').get(sKey);
        if (r) {
          prev = {
            tsMs: Date.parse(r.sampled_at) || 0,
            bip8: Number(r.bip8_errors || 0),
            fecC: Number(r.fec_corrected || 0),
            fecU: Number(r.fec_uncorrected || 0),
            pCrc: Number(r.ploam_crc || 0),
            oCrc: Number(r.omci_crc || 0),
            eRx: Number(r.eth_rx_errors || 0),
            eTx: Number(r.eth_tx_errors || 0),
            eDrp: Number(r.eth_dropped || 0)
          };
        }
      } catch {}
    }

    const calcDelta = (cur, p) => (p === undefined ? 0 : cur >= p ? cur - p : cur);
    const dBip8 = calcDelta(bip8, prev?.bip8);
    const dFecU = calcDelta(fecU, prev?.fecU);
    const dCrc = calcDelta(pCrc, prev?.pCrc) + calcDelta(oCrc, prev?.oCrc);
    const dEth = calcDelta(eRx, prev?.eRx) + calcDelta(eTx, prev?.eTx) + calcDelta(eDrp, prev?.eDrp);
    const totalDelta = dBip8 + dFecU + dCrc + dEth;
    const elapsedMs = prev ? nowMs - prev.tsMs : Infinity;

    try {
      this.db.prepare(`
        UPDATE onu_inventory
        SET bip8_errors = ?, fec_uncorrected = ?, crc_errors = ?, last_error_delta = ?, last_deep_check_at = ?
        WHERE serial_key = ?
      `).run(bip8, fecU, pCrc + oCrc, totalDelta, iso, sKey);
    } catch {}

    if (prev && sampleReason !== 'diagnostic' && totalDelta === 0 && elapsedMs < 6 * 3600 * 1000) {
      return false;
    }

    try {
      this._stmts.insertOnuErrorStmt.run(
        sKey, String(oltId || ''), String(iface || ''),
        bip8, fecC, fecU, pCrc, oCrc, eRx, eTx, eDrp,
        dBip8, dFecU, dCrc,
        totalDelta > 0 ? 'error_delta' : String(sampleReason || 'periodic'),
        iso
      );
      this._lastOnuErrorSample.set(sKey, { tsMs: nowMs, bip8, fecC, fecU, pCrc, oCrc, eRx, eTx, eDrp });
      if (this._lastOnuErrorSample.size > 15000) {
        const fk = this._lastOnuErrorSample.keys().next().value;
        if (fk) this._lastOnuErrorSample.delete(fk);
      }
      return true;
    } catch {
      return false;
    }
  }

  recordPonErrorSample({
    oltId,
    iface,
    inputErrors = 0,
    outputErrors = 0,
    inputDropped = 0,
    rxKbps = 0,
    txKbps = 0,
    sfpTempC = null,
    sfpTxDbm = null,
    sampledAt = ''
  } = {}) {
    if (!this.available || !oltId || !iface || !this._stmts.insertPonErrorStmt) return false;
    const key = `${oltId}:${iface}`;
    const n = (v) => Math.max(0, Math.round(Number(v) || 0));
    const inE = n(inputErrors);
    const outE = n(outputErrors);
    const drp = n(inputDropped);
    const rxK = n(rxKbps);
    const txK = n(txKbps);
    const temp = typeof sfpTempC === 'number' && Number.isFinite(sfpTempC) ? Number(sfpTempC.toFixed(1)) : null;
    const sfpTx = typeof sfpTxDbm === 'number' && Number.isFinite(sfpTxDbm) ? Number(sfpTxDbm.toFixed(2)) : null;
    const nowMs = sampledAt ? Date.parse(sampledAt) || Date.now() : Date.now();
    const iso = sampledAt || new Date(nowMs).toISOString();

    const prev = this._lastPonErrorSample.get(key);
    const calcDelta = (cur, p) => (p === undefined ? 0 : cur >= p ? cur - p : cur);
    const dIn = calcDelta(inE, prev?.inE);
    const dOut = calcDelta(outE, prev?.outE);
    const dDrp = calcDelta(drp, prev?.drp);
    if (prev && dIn === 0 && dOut === 0 && dDrp === 0 && nowMs - prev.tsMs < 30 * 60 * 1000) {
      return false;
    }
    try {
      this._stmts.insertPonErrorStmt.run(
        String(oltId), String(iface), inE, outE, drp, rxK, txK, temp, sfpTx, dIn, dOut, dDrp, iso
      );
      this._lastPonErrorSample.set(key, { tsMs: nowMs, inE, outE, drp });
      return true;
    } catch {
      return false;
    }
  }

  updateOnuDeepMetadata({ serial, model = '', firmwareVersion = '', distanceM = null, lastDropReason = '', duplicateLocations = null, lastDeepCheckAt = '' } = {}) {
    if (!this.available || !this.db || !serial) return false;
    const sKey = String(serial).trim().toLowerCase();
    try {
      const sets = [];
      const args = [];
      if (model && model !== '--') { sets.push('model = ?'); args.push(String(model)); }
      if (firmwareVersion && firmwareVersion !== '--') { sets.push('firmware_version = ?'); args.push(String(firmwareVersion)); }
      if (typeof distanceM === 'number' && Number.isFinite(distanceM) && distanceM > 0) { sets.push('distance_m = ?'); args.push(Math.round(distanceM)); }
      if (lastDropReason && !/^(none|unknown|null)$/i.test(String(lastDropReason).trim())) { sets.push('last_drop_reason = ?'); args.push(String(lastDropReason).trim()); }
      if (Array.isArray(duplicateLocations)) { sets.push('duplicate_locations_json = ?'); args.push(JSON.stringify(duplicateLocations)); }
      if (lastDeepCheckAt) { sets.push('last_deep_check_at = ?'); args.push(String(lastDeepCheckAt)); }
      if (sets.length === 0) return false;
      args.push(sKey);
      this.db.prepare(`UPDATE onu_inventory SET ${sets.join(', ')} WHERE serial_key = ?`).run(...args);
      return true;
    } catch {
      return false;
    }
  }

  getHistoryMaturityDays(oltId = '', iface = '') {
    if (!this.available || !this.db) return { spanDays: 0, earliestAt: null, samplesCount: 0 };
    try {
      let row = null;
      if (oltId && iface) {
        row = this.db.prepare('SELECT MIN(sampled_at) AS min_ts, COUNT(*) AS n FROM onu_optical_history WHERE olt_id = ? AND lower(gpon_iface) = ?').get(String(oltId), String(iface).toLowerCase());
      } else if (oltId) {
        row = this.db.prepare('SELECT MIN(sampled_at) AS min_ts, COUNT(*) AS n FROM onu_optical_history WHERE olt_id = ?').get(String(oltId));
      }
      if (!row?.min_ts) {
        row = this.db.prepare('SELECT MIN(sampled_at) AS min_ts, COUNT(*) AS n FROM onu_optical_history').get();
      }
      if (!row?.min_ts) {
        row = this.db.prepare('SELECT MIN(sampled_at) AS min_ts, COUNT(*) AS n FROM olt_health_history').get();
      }
      if (!row?.min_ts) return { spanDays: 0, earliestAt: null, samplesCount: 0 };
      const spanDays = Math.max(0, (Date.now() - Date.parse(row.min_ts)) / 86400000);
      return {
        spanDays: Math.round(spanDays * 10) / 10,
        earliestAt: row.min_ts,
        samplesCount: Number(row.n || 0)
      };
    } catch {
      return { spanDays: 0, earliestAt: null, samplesCount: 0 };
    }
  }

  listOnusWithErrors({ oltId = '', minDelta = 1, limit = 100 } = {}) {
    if (!this.available || !this.db) return [];
    try {
      const where = ['(last_error_delta >= ? OR fec_uncorrected > 0 OR crc_errors > 0)'];
      const args = [Math.max(1, Number(minDelta) || 1)];
      if (oltId) { where.push('olt_id = ?'); args.push(String(oltId)); }
      args.push(Math.max(1, Math.min(500, Number(limit) || 100)));
      return this.db.prepare(`
        SELECT serial_key, serial, olt_id, olt_name, gpon_iface, alias, status, rx_dbm, olt_rssi_dbm,
               bip8_errors, fec_uncorrected, crc_errors, last_error_delta, last_drop_reason, last_deep_check_at
        FROM onu_inventory
        WHERE ${where.join(' AND ')}
        ORDER BY fec_uncorrected DESC, crc_errors DESC, last_error_delta DESC, bip8_errors DESC
        LIMIT ?
      `).all(...args).map((r) => ({
        serialKey: r.serial_key,
        serial: r.serial,
        oltId: r.olt_id,
        oltName: r.olt_name,
        iface: r.gpon_iface,
        alias: r.alias,
        status: r.status,
        rxDbm: r.rx_dbm,
        oltRssiDbm: r.olt_rssi_dbm,
        bip8Errors: Number(r.bip8_errors || 0),
        fecUncorrected: Number(r.fec_uncorrected || 0),
        crcErrors: Number(r.crc_errors || 0),
        lastErrorDelta: Number(r.last_error_delta || 0),
        lastDropReason: r.last_drop_reason || '',
        lastDeepCheckAt: r.last_deep_check_at || null
      }));
    } catch {
      return [];
    }
  }

  getOnusStabilityBadges(serialKeys = []) {
    if (!this.available || !this.db || !Array.isArray(serialKeys) || serialKeys.length === 0) return {};
    const keys = Array.from(new Set(serialKeys.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))).slice(0, 500);
    if (keys.length === 0) return {};
    const ph = keys.map(() => '?').join(',');
    const out = {};
    try {
      const invRows = this.db.prepare(`
        SELECT serial_key, status, rx_dbm, is_chronic_inactive, bip8_errors, fec_uncorrected, crc_errors,
               last_error_delta, last_drop_reason, duplicate_locations_json, stability_score
        FROM onu_inventory WHERE serial_key IN (${ph})
      `).all(...keys);
      const flapRows = this.db.prepare(`
        SELECT serial_key, flaps_1h, flaps_24h, flaps_7d FROM onu_flaps WHERE serial_key IN (${ph})
      `).all(...keys);
      const flapMap = new Map(flapRows.map((r) => [r.serial_key, r]));
      const optRows = this.db.prepare(`
        SELECT serial_key, rx_dbm FROM (
          SELECT serial_key, rx_dbm, sampled_at,
                 ROW_NUMBER() OVER (PARTITION BY serial_key ORDER BY sampled_at DESC) AS rn
          FROM onu_optical_history
          WHERE serial_key IN (${ph}) AND rx_dbm IS NOT NULL
        ) WHERE rn <= 8 ORDER BY serial_key, sampled_at ASC
      `).all(...keys);
      const sparkMap = new Map();
      for (const r of optRows) {
        if (!sparkMap.has(r.serial_key)) sparkMap.set(r.serial_key, []);
        sparkMap.get(r.serial_key).push(Number(r.rx_dbm));
      }
      for (const r of invRows) {
        const fl = flapMap.get(r.serial_key);
        const f24 = Number(fl?.flaps_24h || 0);
        const f7d = Number(fl?.flaps_7d || 0);
        const f1h = Number(fl?.flaps_1h || 0);
        let dupLocs = [];
        try { dupLocs = JSON.parse(r.duplicate_locations_json || '[]'); } catch {}
        const fecU = Number(r.fec_uncorrected || 0);
        const crc = Number(r.crc_errors || 0);
        const errD = Number(r.last_error_delta || 0);
        const isChronic = Boolean(r.is_chronic_inactive);
        let score = 100 - Math.min(45, f24 * 10) - Math.min(20, f7d * 2) - Math.min(15, f1h * 8);
        if (fecU > 0 || crc > 0 || errD >= 20) score -= 12;
        if (typeof r.rx_dbm === 'number' && r.rx_dbm <= -28) score -= 15;
        else if (typeof r.rx_dbm === 'number' && r.rx_dbm <= -25.5) score -= 6;
        if (isChronic) score = Math.min(score, 20);
        score = Math.max(0, Math.min(100, Math.round(score)));
        let classification = 'estavel';
        if (isChronic) classification = 'inativa_cronica';
        else if (f1h >= 3 || f24 >= 5) classification = 'intermitente';
        else if (f24 >= 2 || f7d >= 4) classification = 'oscilante';
        else if (fecU > 0 || crc >= 5 || errD >= 50) classification = 'erros_linha';
        else if (score < 80) classification = 'atencao';
        out[r.serial_key] = {
          stabilityScore: score,
          classification,
          drops7d: f7d,
          flaps24h: f24,
          lastErrorDelta: errD,
          fecUncorrected: fecU,
          crcErrors: crc,
          lastDropReason: r.last_drop_reason || '',
          isDuplicate: Array.isArray(dupLocs) && dupLocs.length > 0,
          duplicateCount: Array.isArray(dupLocs) ? dupLocs.length : 0,
          sparkRx: sparkMap.get(r.serial_key) || []
        };
      }
    } catch {}
    return out;
  }

  getPonXray(oltId, iface, { days = 7 } = {}) {
    if (!this.available || !this.db || !oltId || !iface) {
      return { ok: false, oltId, iface, error: 'sqlite_unavailable' };
    }
    const id = String(oltId).trim();
    const pIf = String(iface).trim();
    const safeDays = Math.max(1, Math.min(90, Number(days) || 7));
    const cutoffIso = new Date(Date.now() - safeDays * 86400 * 1000).toISOString();

    const invRows = this.db.prepare(`
      SELECT * FROM onu_inventory WHERE olt_id = ? AND lower(gpon_iface) = ? ORDER BY onu_index ASC, alias ASC
    `).all(id, pIf.toLowerCase());
    const serialKeys = invRows.map((r) => r.serial_key);
    const badges = this.getOnusStabilityBadges(serialKeys);

    const dropCountRows = this.db.prepare(`
      SELECT lower(serial) AS sk, COUNT(*) AS cnt
      FROM onu_drop_events
      WHERE olt_id = ? AND lower(iface) = ? AND dropped_at >= ? AND COALESCE(root_cause,'') != 'noise_transient'
      GROUP BY lower(serial)
    `).all(id, pIf.toLowerCase(), cutoffIso);
    const dropMap = new Map(dropCountRows.map((r) => [r.sk, Number(r.cnt || 0)]));

    let healthyCount = 0, warnCount = 0, criticalCount = 0, activeOnus = 0, errorOnusCount = 0, duplicateOnusCount = 0;
    let sumRx = 0, cntRx = 0, sumRssi = 0, cntRssi = 0, realDropsTotal = 0;

    const onus = invRows.map((r) => {
      const b = badges[r.serial_key] || {};
      const stUp = String(r.status || '').toUpperCase();
      const isAct = stUp.includes('ACTIVE') && !stUp.includes('INACTIVE') && !stUp.includes('INVALID');
      if (isAct) activeOnus++;
      const dCount = dropMap.get(r.serial_key) || 0;
      realDropsTotal += dCount;
      if (typeof r.rx_dbm === 'number' && Number.isFinite(r.rx_dbm)) { sumRx += r.rx_dbm; cntRx++; }
      if (typeof r.olt_rssi_dbm === 'number' && Number.isFinite(r.olt_rssi_dbm)) { sumRssi += r.olt_rssi_dbm; cntRssi++; }
      const hasErr = Number(r.fec_uncorrected || 0) > 0 || Number(r.crc_errors || 0) > 0 || Number(r.last_error_delta || 0) >= 20;
      if (hasErr) errorOnusCount++;
      let dupLocs = [];
      try { dupLocs = JSON.parse(r.duplicate_locations_json || '[]'); } catch {}
      const isDup = dupLocs.length > 0;
      if (isDup) duplicateOnusCount++;

      let tileState = 'healthy';
      if (!isAct || (typeof r.rx_dbm === 'number' && r.rx_dbm <= -28.0) || b.classification === 'intermitente') {
        tileState = 'critical';
        criticalCount++;
      } else if (hasErr || b.classification === 'oscilante' || (typeof r.rx_dbm === 'number' && r.rx_dbm <= -25.0) || dCount >= 2) {
        tileState = 'warn';
        warnCount++;
      } else {
        healthyCount++;
      }

      return {
        serialKey: r.serial_key,
        serial: r.serial,
        alias: r.alias || r.serial,
        onuIndex: r.onu_index,
        status: r.status,
        model: r.model || '',
        distanceM: r.distance_m ?? null,
        rxDbm: r.rx_dbm,
        oltRssiDbm: r.olt_rssi_dbm,
        stabilityScore: b.stabilityScore ?? 100,
        classification: b.classification || 'estavel',
        drops7d: dCount,
        flaps24h: b.flaps24h || 0,
        bip8Errors: Number(r.bip8_errors || 0),
        fecUncorrected: Number(r.fec_uncorrected || 0),
        crcErrors: Number(r.crc_errors || 0),
        lastErrorDelta: Number(r.last_error_delta || 0),
        lastDropReason: r.last_drop_reason || '',
        isDuplicate: isDup,
        duplicateLocations: dupLocs,
        sparkRx: b.sparkRx || [],
        tileState
      };
    });

    const ponErrorSeries = this.db.prepare(`
      SELECT sampled_at, input_errors, output_errors, input_dropped, rx_kbps, tx_kbps, sfp_temp_c, sfp_tx_dbm,
             delta_in_err, delta_out_err, delta_drop
      FROM pon_error_history
      WHERE olt_id = ? AND lower(gpon_iface) = ? AND sampled_at >= ?
      ORDER BY sampled_at ASC
      LIMIT 240
    `).all(id, pIf.toLowerCase(), cutoffIso).map((r) => ({
      sampledAt: r.sampled_at,
      inputErrors: Number(r.input_errors || 0),
      outputErrors: Number(r.output_errors || 0),
      inputDropped: Number(r.input_dropped || 0),
      rxKbps: Number(r.rx_kbps || 0),
      txKbps: Number(r.tx_kbps || 0),
      sfpTempC: r.sfp_temp_c,
      sfpTxDbm: r.sfp_tx_dbm,
      deltaInErr: Number(r.delta_in_err || 0),
      deltaOutErr: Number(r.delta_out_err || 0),
      deltaDrop: Number(r.delta_drop || 0)
    }));

    const maturity = this.getHistoryMaturityDays(id, pIf);
    return {
      ok: true,
      oltId: id,
      iface: pIf,
      days: safeDays,
      maturity,
      summary: {
        totalOnus: invRows.length,
        activeOnus,
        healthyCount,
        warnCount,
        criticalCount,
        errorOnusCount,
        duplicateOnusCount,
        realDropsPeriod: realDropsTotal,
        avgRxDbm: cntRx > 0 ? Number((sumRx / cntRx).toFixed(2)) : null,
        avgRssiDbm: cntRssi > 0 ? Number((sumRssi / cntRssi).toFixed(2)) : null,
        ponInputErrorsDelta: ponErrorSeries.reduce((a, r) => a + r.deltaInErr, 0),
        ponOutputErrorsDelta: ponErrorSeries.reduce((a, r) => a + r.deltaOutErr, 0),
        ponDroppedDelta: ponErrorSeries.reduce((a, r) => a + r.deltaDrop, 0)
      },
      onus,
      ponErrorSeries
    };
  }

  getOnuFullHistory(serial, { days = 30, maxPoints = 240 } = {}) {
    if (!this.available || !this.db || !serial) {
      return { ok: false, serial: String(serial || ''), error: 'sqlite_unavailable' };
    }
    const t0 = performance.now();
    const sRaw = String(serial).trim();
    const sKey = sRaw.toLowerCase();
    const safeDays = Math.max(1, Math.min(90, Number(days) || 30));
    const cutoffIso = new Date(Date.now() - safeDays * 86400 * 1000).toISOString();
    const cut24h = new Date(Date.now() - 86400 * 1000).toISOString();
    const cut7d = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
    const cut30d = new Date(Date.now() - 30 * 86400 * 1000).toISOString();

    const inv = this.getOnuInventoryBySerial(sKey);
    const optRows = this.db
      .prepare(`
        SELECT olt_id, gpon_iface, rx_dbm, olt_rssi_dbm, tx_dbm, status, sample_reason, sampled_at
        FROM onu_optical_history
        WHERE serial_key = ? AND sampled_at >= ?
        ORDER BY sampled_at ASC
      `)
      .all(sKey, cutoffIso);

    let minRx = null, maxRx = null, sumRx = 0, cntRx = 0;
    let minRssi = null, maxRssi = null, sumRssi = 0, cntRssi = 0;
    for (const r of optRows) {
      if (typeof r.rx_dbm === 'number' && Number.isFinite(r.rx_dbm)) {
        if (minRx === null || r.rx_dbm < minRx) minRx = r.rx_dbm;
        if (maxRx === null || r.rx_dbm > maxRx) maxRx = r.rx_dbm;
        sumRx += r.rx_dbm;
        cntRx++;
      }
      if (typeof r.olt_rssi_dbm === 'number' && Number.isFinite(r.olt_rssi_dbm)) {
        if (minRssi === null || r.olt_rssi_dbm < minRssi) minRssi = r.olt_rssi_dbm;
        if (maxRssi === null || r.olt_rssi_dbm > maxRssi) maxRssi = r.olt_rssi_dbm;
        sumRssi += r.olt_rssi_dbm;
        cntRssi++;
      }
    }
    const lastOpt = optRows.length > 0 ? optRows[optRows.length - 1] : null;
    const opticalSeries = this._downsampleSeries(optRows, maxPoints).map((r) => ({
      sampledAt: r.sampled_at,
      rxDbm: r.rx_dbm,
      oltRssiDbm: r.olt_rssi_dbm,
      txDbm: r.tx_dbm,
      status: r.status,
      sampleReason: r.sample_reason,
      oltId: r.olt_id,
      iface: r.gpon_iface
    }));

    const flaps = this.getOnuFlapsBySerial(sKey) || { flaps1h: 0, flaps24h: 0, flaps7d: 0, lastDropAt: null, lastRecoverAt: null };
    const dropRows = this.db
      .prepare(`
        SELECT id, olt_id, iface, serial, root_cause, dropped_at, recovered_at, incident_id, event_json
        FROM onu_drop_events
        WHERE lower(serial) = ? AND dropped_at >= ?
        ORDER BY dropped_at DESC
        LIMIT 300
      `)
      .all(sKey, cutoffIso);

    const dropStatsRow = this.db
      .prepare(`
        SELECT
          SUM(CASE WHEN dropped_at >= ? THEN 1 ELSE 0 END) AS drops_24h,
          SUM(CASE WHEN dropped_at >= ? THEN 1 ELSE 0 END) AS drops_7d,
          SUM(CASE WHEN dropped_at >= ? THEN 1 ELSE 0 END) AS drops_30d
        FROM onu_drop_events
        WHERE lower(serial) = ?
      `)
      .get(cut24h, cut7d, cut30d, sKey);

    const drops24h = Number(dropStatsRow?.drops_24h || 0);
    const drops7d = Number(dropStatsRow?.drops_7d || 0);
    const drops30d = Number(dropStatsRow?.drops_30d || 0);

    const parsedDrops = dropRows.map((d) => {
      let ev = {};
      try { ev = JSON.parse(d.event_json || '{}'); } catch {}
      let dur = typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec) ? Math.round(ev.durationSec) : null;
      if (dur === null && d.dropped_at && d.recovered_at) {
        const ms = Date.parse(d.recovered_at) - Date.parse(d.dropped_at);
        if (Number.isFinite(ms) && ms >= 0) dur = Math.round(ms / 1000);
      }
      return {
        id: d.id,
        oltId: d.olt_id || '',
        oltName: ev.oltName || d.olt_id || '',
        iface: d.iface || '',
        serial: d.serial || sRaw.toUpperCase(),
        alias: ev.alias || inv?.alias || '',
        cause: ev.deactivationReason || (d.root_cause && d.root_cause !== 'unknown' ? d.root_cause : '') || ev.cause || 'desconhecida',
        droppedAt: d.dropped_at,
        recoveredAt: d.recovered_at || null,
        durationSec: dur,
        incidentId: d.incident_id || null
      };
    });

    const d30CutMs = Date.parse(cut30d);
    let totalDowntimeSec30d = 0;
    let durCount = 0;
    let durSum = 0;
    for (const pd of parsedDrops) {
      if (pd.durationSec !== null && pd.durationSec > 0) {
        durSum += pd.durationSec;
        durCount++;
        if (Date.parse(pd.droppedAt) >= d30CutMs) totalDowntimeSec30d += pd.durationSec;
      }
    }
    const avgDowntimeSec = durCount > 0 ? Math.round(durSum / durCount) : 0;

    // Buckets per day (or hour if days === 1)
    const bucketMap = new Map();
    for (const d of dropRows) {
      const ts = String(d.dropped_at || '');
      const key = safeDays <= 1 ? ts.slice(0, 13) + ':00Z' : ts.slice(0, 10);
      if (!key || key.length < 10) continue;
      bucketMap.set(key, (bucketMap.get(key) || 0) + 1);
    }
    const dropBuckets = Array.from(bucketMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([bucket, count]) => ({ bucket, count }));

    const isChronic = Boolean(inv?.isChronicInactive || this.isChronicInactiveOnu(sKey));
    let stabilityScore = 100;
    stabilityScore -= Math.min(45, Number(flaps.flaps24h || 0) * 10);
    stabilityScore -= Math.min(25, drops7d * 3);
    stabilityScore -= Math.min(15, Number(flaps.flaps1h || 0) * 8);
    if (minRx !== null && minRx <= -28) stabilityScore -= 15;
    else if (minRx !== null && minRx <= -25.5) stabilityScore -= 6;
    if (isChronic) stabilityScore = Math.min(stabilityScore, 20);
    stabilityScore = Math.max(0, Math.min(100, Math.round(stabilityScore)));

    let classification = 'estavel';
    if (isChronic) classification = 'inativa_cronica';
    else if (Number(flaps.flaps1h || 0) >= 3 || Number(flaps.flaps24h || 0) >= 5) classification = 'intermitente';
    else if (Number(flaps.flaps24h || 0) >= 2 || drops7d >= 4) classification = 'oscilante';
    else if (stabilityScore < 80 || drops24h >= 1) classification = 'atencao';

    const findings = this.listAnalysisFindings({ state: 'all', serial: sKey, limit: 30 });
    const annotations = this.listManualNotes({ scopeType: 'onu', scopeKey: sKey, limit: 30 });

    // Error history (BIP8 / FEC / CRC / Eth)
    const errRows = this.db.prepare(`
      SELECT bip8_errors, fec_corrected, fec_uncorrected, ploam_crc, omci_crc, eth_rx_errors, eth_tx_errors, eth_dropped,
             bip8_delta, fec_uncorr_delta, crc_delta, sample_reason, sampled_at
      FROM onu_error_history
      WHERE serial_key = ? AND sampled_at >= ?
      ORDER BY sampled_at ASC
    `).all(sKey, cutoffIso);
    const errorSeries = this._downsampleSeries(errRows, maxPoints).map((r) => ({
      sampledAt: r.sampled_at,
      bip8Errors: Number(r.bip8_errors || 0),
      fecCorrected: Number(r.fec_corrected || 0),
      fecUncorrected: Number(r.fec_uncorrected || 0),
      ploamCrc: Number(r.ploam_crc || 0),
      omciCrc: Number(r.omci_crc || 0),
      bip8Delta: Number(r.bip8_delta || 0),
      fecUncorrDelta: Number(r.fec_uncorr_delta || 0),
      crcDelta: Number(r.crc_delta || 0),
      sampleReason: r.sample_reason
    }));
    const lastErr = errRows.length > 0 ? errRows[errRows.length - 1] : null;
    const errorSummary = {
      samplesCount: errRows.length,
      totalBip8Delta: errRows.reduce((a, r) => a + Number(r.bip8_delta || 0), 0),
      totalFecUncorrDelta: errRows.reduce((a, r) => a + Number(r.fec_uncorr_delta || 0), 0),
      totalCrcDelta: errRows.reduce((a, r) => a + Number(r.crc_delta || 0), 0),
      latestBip8: Number(lastErr?.bip8_errors || 0),
      latestFecUncorr: Number(lastErr?.fec_uncorrected || 0),
      latestCrc: Number(lastErr ? Number(lastErr.ploam_crc || 0) + Number(lastErr.omci_crc || 0) : 0)
    };

    // Filter out noise_transient from displayed drops & cause breakdown
    const realDrops = parsedDrops.filter((d) => String(d.cause || '').toLowerCase() !== 'noise_transient');
    const causeBreakdown = { fibraLos: 0, energiaDyingGasp: 0, erroLinha: 0, quedaPonOlt: 0, indeterminada: 0 };
    for (const d of realDrops) {
      const c = String(d.cause || '').toLowerCase();
      if (/dying|gasp|power_outage|energia/.test(c)) causeBreakdown.energiaDyingGasp++;
      else if (/pon_cut|olt_down/.test(c)) causeBreakdown.quedaPonOlt++;
      else if (/los|loam|lofi|lopc|alarm|sfi|sd|lcdg|fibra/.test(c)) causeBreakdown.fibraLos++;
      else causeBreakdown.indeterminada++;
    }
    if (errorSummary.totalFecUncorrDelta > 0 || errorSummary.totalCrcDelta > 0 || errorSummary.totalBip8Delta >= 50) {
      causeBreakdown.erroLinha = errorSummary.totalFecUncorrDelta + errorSummary.totalCrcDelta + (errorSummary.totalBip8Delta >= 50 ? 1 : 0);
    }

    // Build contiguous UptimeStatusStrip buckets
    const uptimeBuckets = [];
    const dropByBucket = new Map();
    for (const d of realDrops) {
      const bKey = safeDays <= 1 ? String(d.droppedAt || '').slice(0, 13) : String(d.droppedAt || '').slice(0, 10);
      if (!dropByBucket.has(bKey)) dropByBucket.set(bKey, []);
      dropByBucket.get(bKey).push(d);
    }
    const errByBucket = new Map();
    for (const e of errRows) {
      const bKey = safeDays <= 1 ? String(e.sampled_at || '').slice(0, 13) : String(e.sampled_at || '').slice(0, 10);
      const val = Number(e.bip8_delta || 0) + Number(e.fec_uncorr_delta || 0) * 10 + Number(e.crc_delta || 0) * 10;
      errByBucket.set(bKey, Math.max(errByBucket.get(bKey) || 0, val));
    }
    const optByBucket = new Map();
    for (const o of optRows) {
      if (typeof o.rx_dbm !== 'number') continue;
      const bKey = safeDays <= 1 ? String(o.sampled_at || '').slice(0, 13) : String(o.sampled_at || '').slice(0, 10);
      const cur = optByBucket.get(bKey) || { sum: 0, cnt: 0 };
      cur.sum += o.rx_dbm; cur.cnt++;
      optByBucket.set(bKey, cur);
    }
    const numBuckets = safeDays <= 1 ? 24 : safeDays;
    for (let i = numBuckets - 1; i >= 0; i--) {
      const dt = safeDays <= 1
        ? new Date(Date.now() - i * 3600 * 1000)
        : new Date(Date.now() - i * 86400 * 1000);
      const bKey = safeDays <= 1 ? dt.toISOString().slice(0, 13) : dt.toISOString().slice(0, 10);
      const bDrops = dropByBucket.get(bKey) || [];
      const bErr = errByBucket.get(bKey) || 0;
      const bOpt = optByBucket.get(bKey);
      const avgRx = bOpt && bOpt.cnt > 0 ? Number((bOpt.sum / bOpt.cnt).toFixed(2)) : null;
      let state = 'no_data';
      if (bDrops.length >= 2) state = 'down';
      else if (bDrops.length === 1 || bErr >= 20 || (avgRx !== null && avgRx <= -25.5)) state = 'warn';
      else if (bOpt || errByBucket.has(bKey)) state = 'ok';
      const downSec = bDrops.reduce((a, x) => a + Number(x.durationSec || 0), 0);
      const bucketSec = safeDays <= 1 ? 3600 : 86400;
      uptimeBuckets.push({
        bucket: bKey,
        state,
        uptimePct: state === 'no_data' ? null : Number(Math.max(0, Math.min(100, ((bucketSec - downSec) / bucketSec) * 100)).toFixed(2)),
        dropsCount: bDrops.length,
        primaryCause: bDrops[0]?.cause || '',
        maxErrorDelta: bErr,
        avgRxDbm: avgRx
      });
    }

    let duplicateLocations = [];
    try {
      const rawInv = this.db.prepare('SELECT duplicate_locations_json FROM onu_inventory WHERE serial_key = ?').get(sKey);
      duplicateLocations = JSON.parse(rawInv?.duplicate_locations_json || '[]');
    } catch {}

    const r1 = (n) => (n !== null && Number.isFinite(n) ? Number(n.toFixed(2)) : null);
    this._recordQueryLatency(performance.now() - t0);
    return {
      ok: true,
      serial: inv?.serial || sRaw.toUpperCase(),
      serialKey: sKey,
      days: safeDays,
      inventory: inv,
      classification,
      stabilityScore,
      isChronicInactive: isChronic,
      opticalSummary: {
        samplesCount: optRows.length,
        currentRxDbm: lastOpt?.rx_dbm ?? inv?.rxDbm ?? null,
        minRxDbm: r1(minRx),
        maxRxDbm: r1(maxRx),
        avgRxDbm: cntRx > 0 ? r1(sumRx / cntRx) : null,
        deltaRxDb: minRx !== null && maxRx !== null ? r1(maxRx - minRx) : null,
        currentRssiDbm: lastOpt?.olt_rssi_dbm ?? inv?.oltRssiDbm ?? null,
        minRssiDbm: r1(minRssi),
        maxRssiDbm: r1(maxRssi),
        avgRssiDbm: cntRssi > 0 ? r1(sumRssi / cntRssi) : null
      },
      opticalSeries,
      errorSummary,
      errorSeries,
      causeBreakdown,
      uptimeBuckets,
      duplicateLocations,
      flaps,
      dropSummary: {
        drops24h,
        drops7d,
        drops30d,
        totalDowntimeSec30d,
        avgDowntimeSec
      },
      dropBuckets,
      drops: realDrops.slice(0, 120),
      findings,
      annotations
    };
  }

  getOltFullHistory(oltId, { days = 7, maxPoints = 240 } = {}) {
    if (!this.available || !this.db || !oltId) {
      return { ok: false, oltId: String(oltId || ''), error: 'sqlite_unavailable' };
    }
    const t0 = performance.now();
    const id = String(oltId).trim();
    const safeDays = Math.max(1, Math.min(90, Number(days) || 7));
    const cutoffIso = new Date(Date.now() - safeDays * 86400 * 1000).toISOString();

    const healthRows = this.db
      .prepare(`
        SELECT olt_name, reachable, latency_ms, cpu_pct, ram_pct, temp_c,
               total_onus, online_onus, offline_onus, invalid_onus, unconf_onus,
               rx_mbps, tx_mbps, sample_reason, sampled_at
        FROM olt_health_history
        WHERE olt_id = ? AND sampled_at >= ?
        ORDER BY sampled_at ASC
      `)
      .all(id, cutoffIso);

    let reachOk = 0, sumLat = 0, cntLat = 0;
    let peakCpu = null, peakRam = null, peakRx = null, peakTx = null;
    for (const r of healthRows) {
      if (r.reachable) reachOk++;
      if (typeof r.latency_ms === 'number' && Number.isFinite(r.latency_ms)) { sumLat += r.latency_ms; cntLat++; }
      if (typeof r.cpu_pct === 'number' && (peakCpu === null || r.cpu_pct > peakCpu)) peakCpu = r.cpu_pct;
      if (typeof r.ram_pct === 'number' && (peakRam === null || r.ram_pct > peakRam)) peakRam = r.ram_pct;
      if (typeof r.rx_mbps === 'number' && (peakRx === null || r.rx_mbps > peakRx)) peakRx = r.rx_mbps;
      if (typeof r.tx_mbps === 'number' && (peakTx === null || r.tx_mbps > peakTx)) peakTx = r.tx_mbps;
    }

    const healthSeries = this._downsampleSeries(healthRows, maxPoints).map((r) => ({
      sampledAt: r.sampled_at,
      reachable: Boolean(r.reachable),
      latencyMs: r.latency_ms,
      cpuPct: r.cpu_pct,
      ramPct: r.ram_pct,
      tempC: r.temp_c,
      totalOnus: Number(r.total_onus || 0),
      onlineOnus: Number(r.online_onus || 0),
      offlineOnus: Number(r.offline_onus || 0),
      invalidOnus: Number(r.invalid_onus || 0),
      unconfOnus: Number(r.unconf_onus || 0),
      rxMbps: r.rx_mbps,
      txMbps: r.tx_mbps,
      sampleReason: r.sample_reason
    }));

    const oltEvs = this.db
      .prepare(`
        SELECT 'olt' AS src, event_type, severity, '' AS gpon_iface, 0 AS affected_count, details_json, occurred_at
        FROM olt_events
        WHERE olt_id = ? AND occurred_at >= ?
        ORDER BY occurred_at DESC
        LIMIT 80
      `)
      .all(id, cutoffIso);

    const ponEvs = this.db
      .prepare(`
        SELECT 'pon' AS src, event_type, 'warn' AS severity, gpon_iface, affected_count, details_json, occurred_at
        FROM pon_events
        WHERE olt_id = ? AND occurred_at >= ?
        ORDER BY occurred_at DESC
        LIMIT 80
      `)
      .all(id, cutoffIso);

    const events = [...oltEvs, ...ponEvs]
      .sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')))
      .slice(0, 120)
      .map((ev) => {
        let details = {};
        try { details = JSON.parse(ev.details_json || '{}'); } catch {}
        return {
          source: ev.src,
          eventType: ev.event_type,
          severity: ev.severity,
          iface: ev.gpon_iface || '',
          affectedCount: Number(ev.affected_count || 0),
          details,
          occurredAt: ev.occurred_at
        };
      });

    const oltDropsCount = oltEvs.filter((e) => e.event_type === 'olt_unreachable').length;

    const ponFlaps = this.db
      .prepare(`
        SELECT scope_key, olt_id, iface, drops_1h, drops_24h, flapping_count, top_serials_json, last_flap_at, updated_at
        FROM pon_flaps
        WHERE olt_id = ?
        ORDER BY drops_24h DESC, drops_1h DESC
        LIMIT 30
      `)
      .all(id)
      .map((r) => {
        let topSerials = [];
        try { topSerials = JSON.parse(r.top_serials_json || '[]'); } catch {}
        return {
          scopeKey: r.scope_key,
          oltId: r.olt_id,
          iface: r.iface,
          drops1h: Number(r.drops_1h || 0),
          drops24h: Number(r.drops_24h || 0),
          flappingCount: Number(r.flapping_count || 0),
          topSerials,
          lastFlapAt: r.last_flap_at || null
        };
      });

    const topUnstableOnus = this.listOnuFlaps({ oltId: id, minFlaps24h: 1, limit: 25 });
    const opticalReport = this.getOpticalComparativeReport({ days: safeDays, oltId: id, minDeltaDb: 1.0, limit: 25 });

    const dropBucketRows = this.db
      .prepare(
        safeDays <= 1
          ? `SELECT substr(dropped_at, 1, 13) || ':00Z' AS bucket, COUNT(*) AS cnt FROM onu_drop_events WHERE olt_id = ? AND dropped_at >= ? GROUP BY bucket ORDER BY bucket ASC`
          : `SELECT substr(dropped_at, 1, 10) AS bucket, COUNT(*) AS cnt FROM onu_drop_events WHERE olt_id = ? AND dropped_at >= ? GROUP BY bucket ORDER BY bucket ASC`
      )
      .all(id, cutoffIso);

    const dropCauseRows = this.db
      .prepare(`
        SELECT COALESCE(NULLIF(trim(root_cause), ''), 'desconhecida') AS cause, COUNT(*) AS cnt
        FROM onu_drop_events
        WHERE olt_id = ? AND dropped_at >= ?
        GROUP BY cause
        ORDER BY cnt DESC
        LIMIT 10
      `)
      .all(id, cutoffIso);

    const totalDropsPeriod = dropCauseRows.reduce((acc, r) => acc + Number(r.cnt || 0), 0);
    const findings = this.listAnalysisFindings({ state: 'all', oltId: id, limit: 40 });
    const r2 = (n) => (n !== null && Number.isFinite(n) ? Number(n.toFixed(2)) : null);

    this._recordQueryLatency(performance.now() - t0);
    return {
      ok: true,
      oltId: id,
      days: safeDays,
      summary: {
        samplesCount: healthRows.length,
        availabilityPct: healthRows.length > 0 ? Math.round((reachOk / healthRows.length) * 1000) / 10 : null,
        avgLatencyMs: cntLat > 0 ? Math.round((sumLat / cntLat) * 10) / 10 : null,
        peakCpuPct: r2(peakCpu),
        peakRamPct: r2(peakRam),
        peakRxMbps: r2(peakRx),
        peakTxMbps: r2(peakTx),
        oltDropsCount,
        totalOnuDropsPeriod: totalDropsPeriod
      },
      healthSeries,
      dropBuckets: dropBucketRows.map((r) => ({ bucket: r.bucket, count: Number(r.cnt || 0) })),
      dropCauses: dropCauseRows.map((r) => ({ cause: r.cause, count: Number(r.cnt || 0) })),
      ponFlaps,
      topUnstableOnus,
      opticalDegradation: opticalReport.degradedOnus || [],
      events,
      findings
    };
  }

  runPeriodicMaintenance({
    dropRetentionDays = 90,
    maxDropRows = 100000,
    signalRetentionDays = 90,
    oltHealthRetentionDays = 90,
    ponEventsRetentionDays = 90,
    findingsRetentionDays = 30,
    outageRetentionDays = 60,
    possibleOutageRetentionDays = 14,
    alarmRetentionDays = 30,
    maxAlarmRows = 5000,
    runVacuum = false
  } = {}) {
    if (!this.available || !this.db) return { ok: false };
    const result = {
      ok: true,
      prunedDrops: 0,
      prunedExcessDrops: 0,
      prunedSignals: 0,
      prunedOpticalV2: 0,
      compactedOpticalV2: 0,
      prunedOltHealth: 0,
      compactedOltHealth: 0,
      prunedOltEvents: 0,
      prunedPonEvents: 0,
      prunedResolvedFindings: 0,
      prunedOutages: 0,
      prunedPossibleOutages: 0,
      prunedAlarms: 0,
      optimized: false,
      checkpointed: false,
      vacuumed: false
    };
    try {
      const dropCut = new Date(Date.now() - Math.max(3, dropRetentionDays) * 86400 * 1000).toISOString();
      result.prunedDrops = Number(this._stmts.pruneDropEventsStmt.run(dropCut)?.changes || 0);
      if (maxDropRows > 0) {
        result.prunedExcessDrops = Number(this._stmts.pruneExcessDropEventsStmt.run(Math.max(1000, maxDropRows))?.changes || 0);
      }
      const sigCut = new Date(Date.now() - Math.max(3, Math.min(30, signalRetentionDays)) * 86400 * 1000).toISOString();
      result.prunedSignals = Number(this._stmts.pruneSignalHistoryStmt.run(sigCut)?.changes || 0);
      const optCut = new Date(Date.now() - Math.max(7, signalRetentionDays) * 86400 * 1000).toISOString();
      result.prunedOpticalV2 = Number(this._stmts.pruneOpticalHistoryStmt.run(optCut)?.changes || 0);
      const oltCut = new Date(Date.now() - Math.max(7, oltHealthRetentionDays) * 86400 * 1000).toISOString();
      result.prunedOltHealth = Number(this._stmts.pruneOltHealthStmt?.run(oltCut)?.changes || 0);
      result.prunedOltEvents = Number(this._stmts.pruneOltEventsStmt?.run(oltCut)?.changes || 0);

      // Compactação inteligente (dados com 15..90 dias: mantém no máximo 1 amostra por bucket de 6h)
      const compactCut = new Date(Date.now() - 14 * 86400 * 1000).toISOString();
      result.compactedOpticalV2 = Number(
        this.db.prepare(`
          DELETE FROM onu_optical_history
          WHERE sampled_at < ? AND id NOT IN (
            SELECT MAX(id) FROM onu_optical_history
            WHERE sampled_at < ?
            GROUP BY serial_key, substr(sampled_at, 1, 10), CAST(CAST(substr(sampled_at, 12, 2) AS INTEGER) / 6 AS INTEGER)
          )
        `).run(compactCut, compactCut)?.changes || 0
      );
      result.compactedOltHealth = Number(
        this.db.prepare(`
          DELETE FROM olt_health_history
          WHERE sampled_at < ? AND id NOT IN (
            SELECT MAX(id) FROM olt_health_history
            WHERE sampled_at < ?
            GROUP BY olt_id, substr(sampled_at, 1, 10), CAST(CAST(substr(sampled_at, 12, 2) AS INTEGER) / 6 AS INTEGER)
          )
        `).run(compactCut, compactCut)?.changes || 0
      );

      const ponEvCut = new Date(Date.now() - Math.max(14, ponEventsRetentionDays) * 86400 * 1000).toISOString();
      result.prunedPonEvents = Number(this._stmts.prunePonEventsStmt.run(ponEvCut)?.changes || 0);
      result.prunedOnuErrors = Number(this._stmts.pruneOnuErrorStmt?.run(optCut)?.changes || 0);
      result.prunedPonErrors = Number(this._stmts.prunePonErrorStmt?.run(optCut)?.changes || 0);
      result.compactedOnuErrors = Number(
        this.db.prepare(`
          DELETE FROM onu_error_history
          WHERE sampled_at < ? AND id NOT IN (
            SELECT MAX(id) FROM onu_error_history
            WHERE sampled_at < ?
            GROUP BY serial_key, substr(sampled_at, 1, 10), CAST(CAST(substr(sampled_at, 12, 2) AS INTEGER) / 6 AS INTEGER)
          )
        `).run(compactCut, compactCut)?.changes || 0
      );
      result.compactedPonErrors = Number(
        this.db.prepare(`
          DELETE FROM pon_error_history
          WHERE sampled_at < ? AND id NOT IN (
            SELECT MAX(id) FROM pon_error_history
            WHERE sampled_at < ?
            GROUP BY olt_id, gpon_iface, substr(sampled_at, 1, 10), CAST(CAST(substr(sampled_at, 12, 2) AS INTEGER) / 6 AS INTEGER)
          )
        `).run(compactCut, compactCut)?.changes || 0
      );
      const findCut = new Date(Date.now() - Math.max(7, findingsRetentionDays) * 86400 * 1000).toISOString();
      result.prunedResolvedFindings = Number(this._stmts.pruneResolvedFindingsStmt.run(findCut)?.changes || 0);
      const outCut = new Date(Date.now() - Math.max(7, outageRetentionDays) * 86400 * 1000).toISOString();
      result.prunedOutages = Number(this._stmts.pruneOutagesStmt.run(outCut)?.changes || 0);
      const posCut = new Date(Date.now() - Math.max(3, possibleOutageRetentionDays) * 86400 * 1000).toISOString();
      result.prunedPossibleOutages = Number(this._stmts.pruneClosedPossibleOutagesStmt?.run(posCut)?.changes || 0);
      const almCut = new Date(Date.now() - Math.max(7, alarmRetentionDays) * 86400 * 1000).toISOString();
      result.prunedAlarms = Number(this._stmts.pruneAlarmsStmt?.run(almCut)?.changes || 0);
      if (maxAlarmRows > 0) {
        result.prunedAlarms += Number(this._stmts.pruneExcessAlarmsStmt?.run(Math.max(500, maxAlarmRows))?.changes || 0);
      }

      this.db.exec('PRAGMA optimize;');
      result.optimized = true;
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      result.checkpointed = true;
      if (runVacuum) {
        const freeRow = this.db.prepare('PRAGMA freelist_count;').get();
        const freePages = Number(freeRow?.freelist_count || 0);
        if (freePages > 2000) {
          this.db.exec('VACUUM;');
          result.vacuumed = true;
        }
      }
    } catch (err) {
      result.ok = false;
      result.error = err?.message || String(err);
    }
    return result;
  }

  getHealthSummary() {
    const s = this.getStats();
    let signalHistoryCount = 0;
    let opticalHistoryV2Count = 0;
    let onuInventoryCount = 0;
    let onuVoalleLinksCount = 0;
    let openFindingsCount = 0;
    let chronicInactiveCount = 0;
    let manualNotesCount = 0;
    try {
      if (this.available) {
        signalHistoryCount = Number(this._stmts.countSignalHistoryStmt.get()?.cnt || 0);
        opticalHistoryV2Count = Number(this._stmts.countOpticalHistoryStmt.get()?.cnt || 0);
        onuInventoryCount = Number(this._stmts.countOnuInventoryStmt.get()?.cnt || 0);
        onuVoalleLinksCount = Number(this._stmts.countOnuVoalleLinksStmt.get()?.cnt || 0);
        openFindingsCount = Number(this._stmts.countOpenFindingsStmt.get()?.cnt || 0);
        chronicInactiveCount = Math.max(
          Number(this._stmts.countChronicStmt.get()?.cnt || 0),
          Number(this._stmts.countInventoryChronicStmt.get()?.cnt || 0)
        );
        manualNotesCount = this._loadManualNotesAll().length;
      }
    } catch {}
    return {
      ...s,
      schemaVersion: this.schemaVersion,
      ftsAvailable: this.ftsAvailable,
      backfillRunning: this._backfillRunning,
      lastMigrationBackupPath: this.lastMigrationBackupPath,
      queryLatency: this.getLatencyPercentiles(),
      onuInventoryCount,
      opticalHistoryV2Count,
      onuVoalleLinksCount,
      openFindingsCount,
      signalHistoryCount: Math.max(signalHistoryCount, opticalHistoryV2Count),
      chronicInactiveCount,
      manualNotesCount
    };
  }

  getStats() {
    let dbBytes = 0;
    let walBytes = 0;
    let outageIncidentsCount = 0;
    let activeOutageCount = 0;
    let dropEventsCount = 0;
    let knownUsersCount = 0;
    try {
      if (fs.existsSync(this.dbPath)) dbBytes = fs.statSync(this.dbPath).size;
      if (fs.existsSync(`${this.dbPath}-wal`)) walBytes = fs.statSync(`${this.dbPath}-wal`).size;
      if (this.available) {
        outageIncidentsCount = Number(this._stmts.countOutages.get()?.cnt || 0);
        activeOutageCount = Number(this._stmts.countActiveOutages.get()?.cnt || 0);
        dropEventsCount = Number(this._stmts.countDropEvents.get()?.cnt || 0);
        knownUsersCount = Number(this._stmts.countKnownUsers.get()?.cnt || 0);
      }
    } catch {}
    return {
      available: this.available,
      engine: this.engine,
      walActive: this.walActive,
      schemaVersion: this.schemaVersion,
      ftsAvailable: this.ftsAvailable,
      dbBytes,
      walBytes,
      outageIncidentsCount,
      activeOutageCount,
      dropEventsCount,
      knownUsersCount
    };
  }
}

function getSqliteStore(dataDir) {
  const raw = String(dataDir || '').trim();
  if (!raw) {
    const envDir = String(process.env.UNM_DATA_DIR || process.env.PARKSNM_DATA_DIR || '').trim();
    if (envDir) {
      const envKey = path.resolve(envDir);
      if (!instances.has(envKey)) instances.set(envKey, new SqliteStateStore(envKey));
      return instances.get(envKey);
    }
    if (instances.size > 0) return instances.values().next().value;
  }
  const key = path.resolve(raw || '.');
  if (!instances.has(key)) {
    instances.set(key, new SqliteStateStore(key));
  }
  return instances.get(key);
}

function getNodeSqliteRequirementStatus() {
  return {
    supported: Boolean(DatabaseSync),
    nodeVersion: process.version,
    disabledByEnv: process.env.PARKSNM_DISABLE_SQLITE === '1'
  };
}

module.exports = {
  SqliteStateStore,
  getSqliteStore,
  getNodeSqliteRequirementStatus,
  normalizeContractStatus,
  compactKey
};
