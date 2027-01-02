const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { DATA_DIR } = require('./store');
const { getSqliteStore } = require('./sqliteStore');

const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const CACHE_SCHEMA_VERSION = 2;
const MAX_CACHE_DELTA_OPS = 2000;

function safeSlug(name) {
  return String(name || 'olt')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'olt';
}

function tsMs(iso) {
  const n = iso ? Date.parse(iso) : 0;
  return Number.isNaN(n) ? 0 : n;
}

class DiskCache {
  constructor() {
    this.data = {};
    this._saveTimer = null;
    this.sharedDir = '';
    this._sharedMtimes = new Map();
    this._sqlite = getSqliteStore(DATA_DIR);
    this._dirtySummaries = new Set();
    this._dirtyPons = new Map();
    this._seq = 0;
    this._deltaLog = [];
    this._load();
    const envShared = String(process.env.UNM_SHARED_CACHE_DIR || '').trim();
    if (envShared) {
      this.setSharedDir(envShared);
    }
  }

  _recordDelta(op) {
    this._seq += 1;
    this._deltaLog.push({ ...op, seq: this._seq });
    if (this._deltaLog.length > MAX_CACHE_DELTA_OPS) {
      this._deltaLog.splice(0, this._deltaLog.length - MAX_CACHE_DELTA_OPS);
    }
  }

  _markOltDirty(oltId, ponIface = null) {
    if (ponIface) {
      if (!this._dirtyPons.has(oltId)) this._dirtyPons.set(oltId, new Set());
      this._dirtyPons.get(oltId).add(ponIface);
    } else {
      this._dirtySummaries.add(oltId);
    }
  }

  _sharedOltPath(oltId) {
    return path.join(this.sharedDir, `olt-${safeSlug(oltId)}.json`);
  }

  isSharedActive() {
    if (!this.sharedDir) return false;
    try {
      return fs.existsSync(this.sharedDir);
    } catch {
      return false;
    }
  }

  _mergeOltEntry(oltId, payload) {
    if (!payload || payload.__schemaVersion !== CACHE_SCHEMA_VERSION || typeof payload !== 'object') {
      return false;
    }
    const cur = this.data[oltId] || {};
    let changed = false;

    let nextSummary = cur.summary || null;
    if (payload.summary && tsMs(payload.summary.collectedAt) > tsMs(cur.summary?.collectedAt)) {
      nextSummary = payload.summary;
      changed = true;
    }

    const nextPonDetails = { ...(cur.ponDetails || {}) };
    if (payload.ponDetails && typeof payload.ponDetails === 'object') {
      for (const [iface, detail] of Object.entries(payload.ponDetails)) {
        if (detail && tsMs(detail.collectedAt) > tsMs(nextPonDetails[iface]?.collectedAt)) {
          nextPonDetails[iface] = detail;
          changed = true;
        }
      }
    }

    if (changed) {
      const nextUpdatedAt =
        tsMs(payload.updatedAt) > tsMs(cur.updatedAt)
          ? payload.updatedAt
          : cur.updatedAt || new Date().toISOString();
      this.data[oltId] = {
        ...cur,
        summary: nextSummary,
        ponDetails: nextPonDetails,
        updatedAt: nextUpdatedAt
      };
      this._markOltDirty(oltId);
      for (const iface of Object.keys(nextPonDetails)) {
        this._markOltDirty(oltId, iface);
      }
      this._recordDelta({ kind: 'olt_full', oltId, entry: this.data[oltId] });
      this.scheduleSave();
    }
    return changed;
  }

  setSharedDir(dirPath) {
    const clean = String(dirPath || '').trim() || String(process.env.UNM_SHARED_CACHE_DIR || '').trim();
    if (!clean) {
      this.sharedDir = '';
      this._sharedMtimes.clear();
      return false;
    }
    if (clean !== this.sharedDir) {
      this.sharedDir = clean;
      this._sharedMtimes.clear();
    }
    try {
      if (!fs.existsSync(clean)) {
        fs.mkdirSync(clean, { recursive: true });
      }
      const files = fs.readdirSync(clean);
      for (const f of files) {
        if (!f.startsWith('olt-') || !f.endsWith('.json')) continue;
        const full = path.join(clean, f);
        try {
          const stat = fs.statSync(full);
          const prevMtime = this._sharedMtimes.get(f) || 0;
          if (stat.mtimeMs <= prevMtime) continue;
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          const oltId = parsed?.oltId || f.slice(4, -5);
          this._mergeOltEntry(oltId, parsed);
          this._sharedMtimes.set(oltId, stat.mtimeMs);
          this._sharedMtimes.set(f, stat.mtimeMs);
        } catch {}
      }
    } catch {
      return false;
    }
    return this.isSharedActive();
  }

  _writeSharedOlt(oltId) {
    if (!this.sharedDir || !oltId) return;
    const entry = this.data[oltId];
    if (!entry) return;
    let tmp = '';
    try {
      if (!fs.existsSync(this.sharedDir)) {
        fs.mkdirSync(this.sharedDir, { recursive: true });
      }
      const target = this._sharedOltPath(oltId);
      const nonce = `${safeSlug(os.hostname())}.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
      tmp = path.join(this.sharedDir, `olt-${safeSlug(oltId)}.${nonce}.tmp`);
      const payload = {
        __schemaVersion: CACHE_SCHEMA_VERSION,
        oltId,
        updatedAt: entry.updatedAt || new Date().toISOString(),
        summary: entry.summary || null,
        ponDetails: entry.ponDetails || {}
      };
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, target);
      tmp = '';
      try {
        const stat = fs.statSync(target);
        this._sharedMtimes.set(oltId, stat.mtimeMs);
      } catch {}
    } catch {
      if (tmp) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {}
      }
    }
  }

  pullSharedOlt(oltId) {
    if (!this.sharedDir || !oltId) {
      return { updated: false, entry: this.data[oltId] || null };
    }
    try {
      const target = this._sharedOltPath(oltId);
      if (!fs.existsSync(target)) {
        return { updated: false, entry: this.data[oltId] || null };
      }
      const stat = fs.statSync(target);
      const prevMtime = this._sharedMtimes.get(oltId) || 0;
      if (stat.mtimeMs <= prevMtime) {
        return { updated: false, entry: this.data[oltId] || null };
      }
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      this._sharedMtimes.set(oltId, stat.mtimeMs);
      const updated = this._mergeOltEntry(oltId, parsed);
      return { updated, entry: this.data[oltId] || null };
    } catch {
      return { updated: false, entry: this.data[oltId] || null };
    }
  }

  _load() {
    this.data = {};
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (this._sqlite?.available) {
        const seqMeta = this._sqlite.getMeta('cache_seq');
        this._seq = seqMeta ? parseInt(seqMeta.value, 10) || 0 : 0;
        const oltRows = this._sqlite._stmts.allOlts.all();
        for (const r of oltRows) {
          let summary = null;
          if (r.summary_json) {
            try {
              summary = JSON.parse(r.summary_json);
            } catch {}
          }
          this.data[r.olt_id] = {
            summary,
            ponDetails: {},
            updatedAt: r.updated_at || new Date().toISOString()
          };
        }
        const ponRows = this._sqlite._stmts.allPons.all();
        for (const r of ponRows) {
          let detail = null;
          try {
            detail = JSON.parse(r.detail_json);
          } catch {}
          if (!detail) continue;
          if (!this.data[r.olt_id]) {
            this.data[r.olt_id] = { summary: null, ponDetails: {}, updatedAt: r.collected_at || new Date().toISOString() };
          }
          this.data[r.olt_id].ponDetails[r.iface] = detail;
        }
      }

      if (fs.existsSync(CACHE_FILE)) {
        const stat = fs.statSync(CACHE_FILE);
        const lastImportedMs = this._sqlite?.available
          ? Number(this._sqlite.getMeta('cache_json_imported_mtime')?.value || 0)
          : 0;
        if (!this._sqlite?.available || Object.keys(this.data).length === 0 || stat.mtimeMs > lastImportedMs + 50) {
          const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
          if (parsed && parsed.__schemaVersion === CACHE_SCHEMA_VERSION && parsed.olts && typeof parsed.olts === 'object') {
            for (const [oltId, entry] of Object.entries(parsed.olts)) {
              if (!entry || typeof entry !== 'object') continue;
              const cur = this.data[oltId];
              if (!cur || tsMs(entry.updatedAt) >= tsMs(cur.updatedAt)) {
                this.data[oltId] = {
                  summary: entry.summary || cur?.summary || null,
                  ponDetails: { ...(cur?.ponDetails || {}), ...(entry.ponDetails || {}) },
                  updatedAt: entry.updatedAt || cur?.updatedAt || new Date().toISOString()
                };
                this._markOltDirty(oltId);
                for (const iface of Object.keys(this.data[oltId].ponDetails || {})) {
                  this._markOltDirty(oltId, iface);
                }
              }
            }
          }
          if (this._sqlite?.available) {
            this._flushToStorage();
            this._sqlite.setMeta('cache_json_imported_mtime', String(Math.floor(stat.mtimeMs)));
          }
        }
      }
    } catch {
      if (!this.data || typeof this.data !== 'object') this.data = {};
    }
  }

  getSeq() {
    return this._seq;
  }

  exportDelta(sinceSeq = 0) {
    const base = Number(sinceSeq) || 0;
    if (
      base > 0 &&
      base <= this._seq &&
      (base === this._seq || (this._deltaLog.length > 0 && this._deltaLog[0].seq <= base + 1))
    ) {
      const ops = base === this._seq ? [] : this._deltaLog.filter((op) => op.seq > base);
      return {
        mode: 'delta',
        baseSeq: base,
        headSeq: this._seq,
        ops
      };
    }
    return {
      mode: 'snapshot',
      baseSeq: 0,
      headSeq: this._seq,
      data: this.data
    };
  }

  applyDelta(deltaPayload) {
    if (!deltaPayload || typeof deltaPayload !== 'object') return false;
    if (deltaPayload.mode === 'snapshot' && deltaPayload.data && typeof deltaPayload.data === 'object') {
      for (const [oltId, entry] of Object.entries(deltaPayload.data)) {
        if (!entry || typeof entry !== 'object') continue;
        this.data[oltId] = entry;
        this._markOltDirty(oltId);
        for (const iface of Object.keys(entry.ponDetails || {})) {
          this._markOltDirty(oltId, iface);
        }
      }
      this._recordDelta({ kind: 'snapshot_import' });
      this.scheduleSave();
      return true;
    }
    if (deltaPayload.mode === 'delta' && Array.isArray(deltaPayload.ops)) {
      for (const op of deltaPayload.ops) {
        if (!op || !op.oltId) continue;
        if (op.kind === 'summary') {
          const prev = this.data[op.oltId] || { ponDetails: {} };
          this.data[op.oltId] = { ...prev, summary: op.summary, updatedAt: op.updatedAt || new Date().toISOString() };
          this._markOltDirty(op.oltId);
        } else if (op.kind === 'pon' && op.iface) {
          const prev = this.data[op.oltId] || { summary: null, ponDetails: {} };
          this.data[op.oltId] = {
            ...prev,
            ponDetails: { ...(prev.ponDetails || {}), [op.iface]: op.detail },
            updatedAt: op.updatedAt || new Date().toISOString()
          };
          this._markOltDirty(op.oltId, op.iface);
        } else if (op.kind === 'olt_full' && op.entry) {
          this.data[op.oltId] = op.entry;
          this._markOltDirty(op.oltId);
          for (const iface of Object.keys(op.entry.ponDetails || {})) {
            this._markOltDirty(op.oltId, iface);
          }
        }
      }
      if (deltaPayload.ops.length > 0) {
        this._recordDelta({ kind: 'delta_import', count: deltaPayload.ops.length });
        this.scheduleSave();
      }
      return true;
    }
    return false;
  }

  getOltCache(oltId) {
    return this.data[oltId] || null;
  }

  setOltSummary(oltId, summary) {
    const prev = this.data[oltId] || {};
    const updatedAt = summary?.collectedAt || new Date().toISOString();
    this.data[oltId] = {
      ...prev,
      summary,
      updatedAt
    };
    this._markOltDirty(oltId);
    this._recordDelta({ kind: 'summary', oltId, summary, updatedAt });
    this.scheduleSave();
    this._writeSharedOlt(oltId);
  }

  setOltPonDetail(oltId, iface, detail) {
    const prev = this.data[oltId] || {};
    const updatedAt = detail?.collectedAt || new Date().toISOString();
    this.data[oltId] = {
      ...prev,
      ponDetails: {
        ...(prev.ponDetails || {}),
        [iface]: detail
      },
      updatedAt
    };
    this._markOltDirty(oltId, iface);
    this._recordDelta({ kind: 'pon', oltId, iface, detail, updatedAt });
    this.scheduleSave();
    this._writeSharedOlt(oltId);
  }

  _flushToStorage() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (this._sqlite?.available) {
        if (this._dirtySummaries.size === 0 && this._dirtyPons.size === 0) return;
        const summaries = Array.from(this._dirtySummaries);
        const pons = Array.from(this._dirtyPons.entries()).map(([k, v]) => [k, Array.from(v)]);
        this._dirtySummaries.clear();
        this._dirtyPons.clear();
        this._sqlite.runTransaction((stmts) => {
          for (const oltId of summaries) {
            const entry = this.data[oltId];
            if (!entry) {
              stmts.deleteOlt.run(oltId);
              stmts.deleteOltPons.run(oltId);
              continue;
            }
            stmts.upsertOlt.run(
              oltId,
              entry.summary ? JSON.stringify(entry.summary) : null,
              entry.updatedAt || new Date().toISOString(),
              this._seq
            );
          }
          for (const [oltId, ifaces] of pons) {
            const entry = this.data[oltId];
            if (!entry) continue;
            if (!summaries.includes(oltId)) {
              stmts.upsertOlt.run(
                oltId,
                entry.summary ? JSON.stringify(entry.summary) : null,
                entry.updatedAt || new Date().toISOString(),
                this._seq
              );
            }
            for (const iface of ifaces) {
              const det = entry.ponDetails?.[iface];
              if (!det) continue;
              stmts.upsertPon.run(
                oltId,
                iface,
                JSON.stringify(det),
                det.collectedAt || entry.updatedAt || new Date().toISOString(),
                this._seq
              );
            }
          }
          stmts.setMeta.run('cache_seq', String(this._seq), Date.now());
        });
        return;
      }

      const tmp = `${CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ __schemaVersion: CACHE_SCHEMA_VERSION, olts: this.data }), 'utf8');
      fs.renameSync(tmp, CACHE_FILE);
    } catch {}
  }

  scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._flushToStorage();
    }, this._sqlite?.available ? 800 : 2500);
  }

  flushSync() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._flushToStorage();
    this._sqlite?.checkpoint();
  }
}

function normalizeConfigTextForHash(content) {
  return String(content || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*!\s*(?:Last configuration|Time|Uptime|System time)/i.test(l))
    .join('\n')
    .trim();
}

function saveBackupFile(oltName, content, { skipIfUnchanged = false, maxRetain = 30 } = {}) {
  const dir = path.join(BACKUPS_DIR, safeSlug(oltName));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const text = String(content || '');
  const normHash = crypto.createHash('sha256').update(normalizeConfigTextForHash(text)).digest('hex');

  if (skipIfUnchanged) {
    const existing = listBackupFiles(oltName);
    if (existing.length > 0) {
      const latestRaw = readBackupFile(oltName, existing[0].filename);
      if (latestRaw !== null) {
        const prevHash = crypto.createHash('sha256').update(normalizeConfigTextForHash(latestRaw)).digest('hex');
        if (prevHash === normHash) {
          return {
            filename: existing[0].filename,
            sizeBytes: existing[0].sizeBytes,
            createdAt: existing[0].createdAt,
            unchanged: true,
            sha256: normHash,
            preview: text.slice(0, 4000)
          };
        }
      }
    }
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${safeSlug(oltName)}_${ts}.cfg`;
  const fullPath = path.join(dir, filename);
  fs.writeFileSync(fullPath, text, 'utf8');
  const stat = fs.statSync(fullPath);

  if (maxRetain > 0) {
    try {
      const all = listBackupFiles(oltName);
      for (let i = maxRetain; i < all.length; i++) {
        try {
          fs.unlinkSync(path.join(dir, all[i].filename));
        } catch {}
      }
    } catch {}
  }

  return {
    filename,
    sizeBytes: stat.size,
    createdAt: stat.mtime.toISOString(),
    unchanged: false,
    sha256: normHash,
    preview: text.slice(0, 4000)
  };
}

function listBackupFiles(oltName) {
  const dir = path.join(BACKUPS_DIR, safeSlug(oltName));
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.cfg'))
    .map((f) => {
      const stat = fs.statSync(path.join(dir, f));
      return {
        filename: f,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString()
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function readBackupFile(oltName, filename) {
  const safeFile = path.basename(String(filename || ''));
  if (!safeFile || !safeFile.endsWith('.cfg')) return null;
  const fullPath = path.join(BACKUPS_DIR, safeSlug(oltName), safeFile);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath, 'utf8');
}

module.exports = {
  DiskCache,
  saveBackupFile,
  listBackupFiles,
  readBackupFile
};
