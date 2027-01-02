const fs = require('fs');
const os = require('os');
const path = require('path');
const { DATA_DIR } = require('./store');
const { getSqliteStore } = require('./sqliteStore');

const HISTORY_FILE = path.join(DATA_DIR, 'onu-history.json');
const HISTORY_VERSION = 1;
const MAX_ONU_RECORDS = 20000;
const UNCONF_HISTORY_TTL_MS = 24 * 60 * 60 * 1000;
const RECENT_ACTIVE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ONU_DELTA_OPS = 5000;

function compactStr(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return '';
  return /[\s:\-.]/.test(s) ? s.replace(/[\s:\-.]/g, '') : s;
}

function normalizeStatusClass(rawStatus) {
  const s = String(rawStatus || '').trim().toUpperCase();
  if (!s) return 'UNKNOWN';
  if (s.includes('INVALID')) return 'INVALID';
  if (s.includes('INACTIVE')) return 'INACTIVE';
  if (s.includes('ACTIVE')) return 'ACTIVE';
  if (s === 'INDEX') return 'INDEX';
  return 'UNKNOWN';
}

function parseSlotPort(iface) {
  const m = String(iface || '').match(/gpon(\d+)\/(\d+)/i);
  if (!m) return { slot: null, port: null };
  return { slot: parseInt(m[1], 10), port: parseInt(m[2], 10) };
}

function opticalBand(rxDbm) {
  if (rxDbm === null || rxDbm === undefined || Number.isNaN(Number(rxDbm))) return 'unknown';
  const v = Number(rxDbm);
  if (v < -28 || v > -7) return 'critical';
  if (v < -25.5) return 'warn';
  if (v <= -22) return 'good';
  return 'excellent';
}

function isBatchSerialQuery(rawQuery) {
  const tokens = String(rawQuery || '')
    .split(/[\r\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length < 2) return null;
  const serialLike = tokens.filter((t) => /^[a-zA-Z0-9:._-]{5,32}$/.test(t));
  if (serialLike.length >= 2) return serialLike.slice(0, 100);
  return null;
}

class OnuTracker {
  constructor() {
    this.onus = {};
    this.locationsBySerial = new Map();
    this.unconfigured = {};
    this.blacklist = {};
    this.recentDrops = [];
    this.ponBaselines = {};
    this._saveTimer = null;
    this._obsSeq = 0;
    this._flatCache = null;
    this._sqlite = getSqliteStore(DATA_DIR);
    this._voalleCache = null;
    this._dirtyOnus = new Set();
    this._deletedOnus = new Set();
    this._dirtyAux = false;
    this._seenTouchPons = new Map();
    this._lastDbPersistedAt = new Map();
    this._seq = 0;
    this._deltaLog = [];
    this._load();
  }

  _recordDelta(op) {
    this._seq += 1;
    this._deltaLog.push({ ...op, seq: this._seq });
    if (this._deltaLog.length > MAX_ONU_DELTA_OPS) {
      this._deltaLog.splice(0, this._deltaLog.length - MAX_ONU_DELTA_OPS);
    }
  }

  setVoalleCache(vc) {
    this._voalleCache = vc || null;
  }

  _markOnuDirty(key) {
    if (!key) return;
    this._dirtyOnus.add(key);
    this._deletedOnus.delete(key);
    if (this.onus[key]) {
      this._recordDelta({ kind: 'onu', key, record: this.onus[key] });
    }
  }

  _markAuxDirty(bucket = 'all') {
    this._dirtyAux = true;
    this._recordDelta({ kind: 'aux', bucket });
  }

  _load() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (this._sqlite?.available) {
        const seqMeta = this._sqlite.getMeta('onu_seq');
        this._seq = seqMeta ? parseInt(seqMeta.value, 10) || 0 : 0;
        for (const r of this._sqlite._stmts.allOnus.all()) {
          try {
            const rec = JSON.parse(r.record_json);
            if (rec && typeof rec === 'object') this.onus[r.serial_key] = rec;
          } catch {}
        }
        for (const a of this._sqlite._stmts.allAux.all()) {
          try {
            const parsed = JSON.parse(a.payload_json);
            if (a.bucket === 'unconfigured') this.unconfigured[a.item_key] = parsed;
            else if (a.bucket === 'blacklist') this.blacklist[a.item_key] = parsed;
            else if (a.bucket === 'pon_baselines') this.ponBaselines[a.item_key] = parsed;
            else if (a.bucket === 'recent_drops' && Array.isArray(parsed)) this.recentDrops = parsed;
          } catch {}
        }
      }

      if (fs.existsSync(HISTORY_FILE)) {
        const stat = fs.statSync(HISTORY_FILE);
        const lastImportedMs = this._sqlite?.available
          ? Number(this._sqlite.getMeta('onu_json_imported_mtime')?.value || 0)
          : 0;
        if (!this._sqlite?.available || Object.keys(this.onus).length === 0 || stat.mtimeMs > lastImportedMs + 50) {
          const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
          if (parsed && parsed.__version === HISTORY_VERSION) {
            const rOnus = parsed.onus && typeof parsed.onus === 'object' ? parsed.onus : {};
            for (const [k, rec] of Object.entries(rOnus)) {
              if (!rec || typeof rec !== 'object') continue;
              const cur = this.onus[k];
              if (!cur || Date.parse(rec.lastSeenAt || 0) >= Date.parse(cur.lastSeenAt || 0)) {
                this.onus[k] = rec;
                this._dirtyOnus.add(k);
              }
            }
            if (parsed.unconfigured && typeof parsed.unconfigured === 'object') {
              this.unconfigured = { ...this.unconfigured, ...parsed.unconfigured };
            }
            if (parsed.blacklist && typeof parsed.blacklist === 'object') {
              this.blacklist = { ...this.blacklist, ...parsed.blacklist };
            }
            if (Array.isArray(parsed.recentDrops) && parsed.recentDrops.length > 0) {
              this.recentDrops = parsed.recentDrops;
            }
            if (parsed.ponBaselines && typeof parsed.ponBaselines === 'object') {
              this.ponBaselines = { ...this.ponBaselines, ...parsed.ponBaselines };
            }
            this._dirtyAux = true;
          }
          if (this._sqlite?.available) {
            this._writeFileAtomic();
            this._sqlite.setMeta('onu_json_imported_mtime', String(Math.floor(stat.mtimeMs)));
          }
        }
      }

      for (const rec of Object.values(this.onus)) {
        if (rec && (rec.status === 'INACTIVE' || rec.status === 'INVALID') && !rec.lastActiveAt) {
          rec.statusSinceExact = false;
          rec.droppedFromActiveAt = null;
        }
      }
    } catch {
      if (!this.onus || typeof this.onus !== 'object') this.onus = {};
      if (!this.unconfigured || typeof this.unconfigured !== 'object') this.unconfigured = {};
      if (!this.blacklist || typeof this.blacklist !== 'object') this.blacklist = {};
      if (!Array.isArray(this.recentDrops)) this.recentDrops = [];
      if (!this.ponBaselines || typeof this.ponBaselines !== 'object') this.ponBaselines = {};
    }
  }

  _pruneIfNeeded() {
    const keys = Object.keys(this.onus);
    if (keys.length > MAX_ONU_RECORDS) {
      keys.sort((a, b) => Date.parse(this.onus[a].lastSeenAt || 0) - Date.parse(this.onus[b].lastSeenAt || 0));
      const drop = keys.length - MAX_ONU_RECORDS;
      for (let i = 0; i < drop; i++) {
        const dk = keys[i];
        delete this.onus[dk];
        this._dirtyOnus.delete(dk);
        this._deletedOnus.add(dk);
      }
    }
    const cutoff = Date.now() - UNCONF_HISTORY_TTL_MS;
    for (const [k, entry] of Object.entries(this.unconfigured)) {
      if (!entry || !Array.isArray(entry.seen)) {
        delete this.unconfigured[k];
        this._dirtyAux = true;
        continue;
      }
      entry.seen = entry.seen.filter((s) => {
        if (s.activeNow) return true;
        const t = Date.parse(s.goneAt || s.lastSeenAt || 0);
        return !Number.isNaN(t) && t >= cutoff;
      });
      if (entry.seen.length === 0) {
        delete this.unconfigured[k];
        this._dirtyAux = true;
      }
    }
    const dropCutoff = Date.now() - 12 * 3600 * 1000;
    if (Array.isArray(this.recentDrops)) {
      const nextDrops = this.recentDrops
        .filter((d) => d && d.droppedAt && Date.parse(d.droppedAt) >= dropCutoff)
        .slice(0, 600);
      if (nextDrops.length !== this.recentDrops.length) this._dirtyAux = true;
      this.recentDrops = nextDrops;
    } else {
      this.recentDrops = [];
    }
  }

  _writeFileAtomic() {
    let tmp = '';
    try {
      this._pruneIfNeeded();
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (this._sqlite?.available) {
        const hasPonTouches = this._seenTouchPons && this._seenTouchPons.size > 0;
        if (this._dirtyOnus.size === 0 && this._deletedOnus.size === 0 && !this._dirtyAux && !hasPonTouches) return;
        const dirtyKeys = Array.from(this._dirtyOnus);
        const deletedKeys = Array.from(this._deletedOnus);
        const ponTouches = hasPonTouches
          ? Array.from(this._seenTouchPons.values())
          : [];
        const syncAux = this._dirtyAux;
        this._dirtyOnus.clear();
        this._deletedOnus.clear();
        this._dirtyAux = false;
        if (this._seenTouchPons) this._seenTouchPons.clear();
        const nowMs = Date.now();
        this._sqlite.runTransaction((stmts) => {
          for (const dk of deletedKeys) {
            stmts.deleteOnu.run(dk);
            stmts.deleteOnuInventoryStmt?.run(dk);
            stmts.deleteFtsBySerialStmt?.run(dk);
          }
          for (const k of dirtyKeys) {
            const rec = this.onus[k];
            if (!rec) {
              stmts.deleteOnu.run(k);
              stmts.deleteOnuInventoryStmt?.run(k);
              stmts.deleteFtsBySerialStmt?.run(k);
              continue;
            }
            stmts.upsertOnu.run(k, JSON.stringify(rec), rec.lastSeenAt || '', this._seq);
            this._sqlite.upsertOnuInventoryFromTracker(k, rec, true);
            this._lastDbPersistedAt.set(k, nowMs);
          }
          for (const t of ponTouches) {
            if (!t?.oltId || !t?.iface) continue;
            stmts.touchPonInventorySeenStmt?.run(t.ts, t.ts, t.ts, String(t.oltId), String(t.iface));
          }
          if (syncAux) {
            stmts.deleteAuxBucket.run('unconfigured');
            for (const [k, v] of Object.entries(this.unconfigured || {})) {
              stmts.upsertAux.run('unconfigured', k, JSON.stringify(v), nowMs, this._seq);
            }
            stmts.deleteAuxBucket.run('blacklist');
            for (const [k, v] of Object.entries(this.blacklist || {})) {
              stmts.upsertAux.run('blacklist', k, JSON.stringify(v), nowMs, this._seq);
            }
            stmts.deleteAuxBucket.run('pon_baselines');
            for (const [k, v] of Object.entries(this.ponBaselines || {})) {
              stmts.upsertAux.run('pon_baselines', k, JSON.stringify(v), nowMs, this._seq);
            }
            stmts.upsertAux.run('recent_drops', 'list', JSON.stringify(this.recentDrops || []), nowMs, this._seq);
          }
          stmts.setMeta.run('onu_seq', String(this._seq), nowMs);
        });
        return;
      }

      const nonce = `${os.hostname().replace(/[^a-zA-Z0-9_-]/g, '')}.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
      tmp = path.join(DATA_DIR, `onu-history.${nonce}.tmp`);
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          __version: HISTORY_VERSION,
          onus: this.onus,
          unconfigured: this.unconfigured,
          blacklist: this.blacklist,
          recentDrops: this.recentDrops,
          ponBaselines: this.ponBaselines
        }),
        'utf8'
      );
      fs.renameSync(tmp, HISTORY_FILE);
      tmp = '';
    } catch {
      if (tmp) {
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {}
      }
    }
  }

  scheduleSave() {
    this._obsSeq++;
    this._flatCache = null;
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._writeFileAtomic();
    }, this._sqlite?.available ? 350 : 5000);
  }

  flushSync() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._writeFileAtomic();
    this._sqlite?.checkpoint();
  }

  _upsertOnuRecord(olt, iface, item, ts, fromPonDetail = false, opts = {}) {
    const serial = String(item?.serial || '').trim();
    if (!serial) return;
    const key = serial.toLowerCase();
    const prev = this.onus[key];
    const incomingClass = fromPonDetail ? normalizeStatusClass(item.status) : 'INDEX';
    const nextVlans = item.vlanProfiles ? Object.values(item.vlanProfiles).filter(Boolean) : prev?.vlans || [];
    const targetIface = iface || item.iface || prev?.iface || '';
    const locKey = `${olt.id}:${targetIface}`;
    const obsMs = Date.parse(ts) || Date.now();
    const source = opts?.source || (fromPonDetail ? 'ssh_pon' : 'index');

    // Track per-location state (oltId + iface) so duplicate inactive registrations NEVER overwrite active ONU
    if (!this.locationsBySerial) this.locationsBySerial = new Map();
    let locMap = this.locationsBySerial.get(key);
    if (!locMap) {
      locMap = new Map();
      this.locationsBySerial.set(key, locMap);
    }
    const prevLoc = locMap.get(locKey) || null;
    if (fromPonDetail) {
      locMap.set(locKey, {
        oltId: olt.id,
        oltName: olt.name || olt.id,
        iface: targetIface,
        status: incomingClass,
        rxDbm: item.powerLevelDbm ?? prevLoc?.rxDbm ?? null,
        rssiDbm: item.rssiDbm ?? prevLoc?.rssiDbm ?? null,
        lastSeenAt: ts,
        lastSeenMs: obsMs,
        pendingDropSinceMs: prevLoc?.pendingDropSinceMs || null,
        pendingDropCount: prevLoc?.pendingDropCount || 0
      });
    }

    // Check if another (olt, iface) is ACTIVE recently (<10 min)
    const ACTIVE_FRESH_MS = 10 * 60 * 1000;
    let activeElsewhere = null;
    const inactiveDuplicates = [];
    for (const [lk, lrec] of locMap.entries()) {
      if (lk === locKey) continue;
      const ageMs = Math.abs(obsMs - (lrec.lastSeenMs || Date.parse(lrec.lastSeenAt || '') || 0));
      if (lrec.status === 'ACTIVE' && ageMs <= ACTIVE_FRESH_MS) {
        activeElsewhere = lrec;
      } else if (lrec.status === 'INACTIVE' || lrec.status === 'INVALID') {
        inactiveDuplicates.push({ oltId: lrec.oltId, oltName: lrec.oltName, iface: lrec.iface, status: lrec.status, lastSeenAt: lrec.lastSeenAt });
      }
    }

    // Duplicate suppression: ignore INACTIVE/INVALID from secondary/old OLT while primary is ACTIVE!
    if (fromPonDetail && (incomingClass === 'INACTIVE' || incomingClass === 'INVALID') && activeElsewhere) {
      const activeKey = `${activeElsewhere.oltId}:${activeElsewhere.iface}`;
      if (prev) {
        const curDups = Array.isArray(prev.duplicateLocations) ? prev.duplicateLocations : [];
        const mergedMap = new Map(curDups.map((d) => [`${d.oltId}:${d.iface}`, d]));
        mergedMap.set(locKey, { oltId: olt.id, oltName: olt.name || olt.id, iface: targetIface, status: incomingClass, lastSeenAt: ts });
        const nextDups = Array.from(mergedMap.values()).filter((d) => `${d.oltId}:${d.iface}` !== activeKey);
        prev.duplicateLocations = nextDups;
        if (this._sqlite?.updateOnuDeepMetadata) {
          this._sqlite.updateOnuDeepMetadata({ serial, duplicateLocations: nextDups });
        }
      }
      return;
    }

    if (!prev) {
      const rec = {
        serial,
        alias: item.alias || '',
        oltId: olt.id,
        oltName: olt.name,
        oltHost: olt.host,
        iface: targetIface,
        onuIndex: item.onuIndex ?? null,
        status: incomingClass,
        statusSince: ts,
        statusSinceExact: false,
        firstSeenAt: ts,
        lastSeenAt: ts,
        lastActiveAt: incomingClass === 'ACTIVE' ? ts : null,
        lastInactiveAt: incomingClass === 'INACTIVE' || incomingClass === 'INVALID' ? ts : null,
        powerLevelDbm: fromPonDetail ? (item.powerLevelDbm ?? null) : null,
        rssiDbm: fromPonDetail ? (item.rssiDbm ?? null) : null,
        flowProfile: item.flowProfile || '',
        vlans: nextVlans,
        iphost: item.iphost || '',
        iphostCidr: item.iphostCidr || '',
        iphostGw: item.iphostGw || '',
        wanMac: item.wanMac || '',
        duplicateLocations: inactiveDuplicates,
        moves: []
      };
      this.onus[key] = rec;
      this._markOnuDirty(key);
      return;
    }

    const moved = Boolean(prev.oltId && (prev.oltId !== olt.id || (targetIface && prev.iface && prev.iface !== targetIface)));
    if (moved && prev.status === 'ACTIVE' && incomingClass === 'ACTIVE') {
      prev.moves = [
        { oltId: prev.oltId, oltName: prev.oltName, iface: prev.iface, at: ts },
        ...(Array.isArray(prev.moves) ? prev.moves : [])
      ].slice(0, 5);
    }
    if (incomingClass === 'ACTIVE') {
      prev.duplicateLocations = inactiveDuplicates;
      if (inactiveDuplicates.length > 0 && this._sqlite?.updateOnuDeepMetadata) {
        this._sqlite.updateOnuDeepMetadata({ serial, duplicateLocations: inactiveDuplicates });
      }
    }

    let structuralChanged = moved || prev.oltName !== olt.name || prev.oltHost !== olt.host;
    prev.serial = serial;
    if (item.alias && item.alias !== prev.alias) { prev.alias = item.alias; structuralChanged = true; }
    prev.oltId = olt.id;
    prev.oltName = olt.name;
    prev.oltHost = olt.host;
    if (targetIface && targetIface !== prev.iface) { prev.iface = targetIface; structuralChanged = true; }
    if (item.onuIndex !== undefined && item.onuIndex !== null && item.onuIndex !== prev.onuIndex) {
      prev.onuIndex = item.onuIndex;
      structuralChanged = true;
    }
    if (item.flowProfile && item.flowProfile !== prev.flowProfile) { prev.flowProfile = item.flowProfile; structuralChanged = true; }
    if (nextVlans.length > 0 && JSON.stringify(nextVlans) !== JSON.stringify(prev.vlans || [])) {
      prev.vlans = nextVlans;
      structuralChanged = true;
    }
    if (item.iphost && item.iphost !== prev.iphost) { prev.iphost = item.iphost; structuralChanged = true; }
    if (item.iphostCidr && item.iphostCidr !== prev.iphostCidr) { prev.iphostCidr = item.iphostCidr; structuralChanged = true; }
    if (item.iphostGw && item.iphostGw !== prev.iphostGw) { prev.iphostGw = item.iphostGw; structuralChanged = true; }
    if (item.wanMac && item.wanMac !== prev.wanMac) { prev.wanMac = item.wanMac; structuralChanged = true; }
    prev.lastSeenAt = ts;

    if (fromPonDetail) {
      const prevRx = prev.powerLevelDbm;
      const prevRssi = prev.rssiDbm;
      if (item.powerLevelDbm !== undefined) {
        if (
          prevRx == null ||
          item.powerLevelDbm == null ||
          Math.abs(Number(item.powerLevelDbm) - Number(prevRx)) >= 0.4
        ) {
          structuralChanged = true;
        }
        prev.powerLevelDbm = item.powerLevelDbm;
      }
      if (item.rssiDbm !== undefined) {
        if (
          prevRssi == null ||
          item.rssiDbm == null ||
          Math.abs(Number(item.rssiDbm) - Number(prevRssi)) >= 0.4
        ) {
          structuralChanged = true;
        }
        prev.rssiDbm = item.rssiDbm;
      }
      if (!prev.status || prev.status === 'INDEX' || prev.status === 'UNKNOWN') {
        // Primeira descoberta real da ONU: se já estiver INACTIVE/INVALID, já estava off há muito tempo (não é queda nova)
        prev.status = incomingClass;
        prev.statusSinceExact = false;
        structuralChanged = true;
      } else if (prev.status !== incomingClass) {
        const curLoc = locMap.get(locKey);
        const wasConfirmedActive = prev.status === 'ACTIVE';
        if (wasConfirmedActive && (incomingClass === 'INACTIVE' || incomingClass === 'INVALID')) {
          if (source === 'snmp' && !opts.skipDebounce) {
            // Debounce anti-ruído: exigir 2 leituras SNMP consecutivas e >= 15s offline antes de registrar queda real
            if (!curLoc?.pendingDropSinceMs) {
              if (curLoc) {
                curLoc.pendingDropSinceMs = obsMs;
                curLoc.pendingDropCount = 1;
              }
              return;
            }
            const elapsedMs = obsMs - curLoc.pendingDropSinceMs;
            curLoc.pendingDropCount = (curLoc.pendingDropCount || 1) + 1;
            if (elapsedMs < 15000 && curLoc.pendingDropCount < 2) {
              return;
            }
            if (elapsedMs < 15000) {
              return;
            }
            const dropStartIso = new Date(curLoc.pendingDropSinceMs).toISOString();
            curLoc.pendingDropSinceMs = null;
            curLoc.pendingDropCount = 0;
            structuralChanged = true;
            prev.status = incomingClass;
            prev.statusSince = dropStartIso;
            prev.statusSinceExact = true;
            prev.droppedFromActiveAt = dropStartIso;
            this._recordRecentDrop({
              serial,
              alias: item.alias || prev.alias || '',
              oltId: olt.id,
              oltName: olt.name,
              oltHost: olt.host,
              iface: targetIface,
              onuId: item.onuIndex ?? prev.onuIndex ?? null,
              droppedAt: dropStartIso,
              prevRxDbm: prevRx ?? item.powerLevelDbm ?? null,
              wasRecentlyActive: true
            });
          } else {
            if (curLoc) {
              curLoc.pendingDropSinceMs = null;
              curLoc.pendingDropCount = 0;
            }
            structuralChanged = true;
            prev.status = incomingClass;
            prev.statusSince = ts;
            prev.statusSinceExact = true;
            prev.droppedFromActiveAt = ts;
            this._recordRecentDrop({
              serial,
              alias: item.alias || prev.alias || '',
              oltId: olt.id,
              oltName: olt.name,
              oltHost: olt.host,
              iface: targetIface,
              onuId: item.onuIndex ?? prev.onuIndex ?? null,
              droppedAt: ts,
              prevRxDbm: prevRx ?? item.powerLevelDbm ?? null,
              wasRecentlyActive: true
            });
          }
        } else if (incomingClass === 'ACTIVE') {
          if (curLoc) {
            curLoc.pendingDropSinceMs = null;
            curLoc.pendingDropCount = 0;
          }
          structuralChanged = true;
          prev.status = incomingClass;
          prev.statusSince = ts;
          prev.statusSinceExact = true;
          prev.droppedFromActiveAt = null;
          this._markDropRecovered(serial, ts);
        } else {
          prev.status = incomingClass;
          structuralChanged = true;
        }
      } else if (incomingClass === 'ACTIVE') {
        const curLoc = locMap.get(locKey);
        if (curLoc && curLoc.pendingDropSinceMs) {
          curLoc.pendingDropSinceMs = null;
          curLoc.pendingDropCount = 0;
        }
      }
      if (incomingClass === 'ACTIVE') {
        prev.lastActiveAt = ts;
        prev.droppedFromActiveAt = null;
        this._markDropRecovered(serial, ts);
      }
      if (incomingClass === 'INACTIVE' || incomingClass === 'INVALID') {
        prev.lastInactiveAt = ts;
      }
    }

    const nowMs = Date.now();
    const lastDbMs = this._lastDbPersistedAt?.get(key) || 0;
    const heartbeatDue = !this._sqlite?.available || nowMs - lastDbMs >= 6 * 3600 * 1000;
    if (structuralChanged || heartbeatDue) {
      this._markOnuDirty(key);
    } else if (olt?.id && targetIface && this._seenTouchPons) {
      this._seenTouchPons.set(`${olt.id}:${targetIface}`, { oltId: olt.id, iface: targetIface, ts });
    }
  }

  _recordRecentDrop({ serial, alias, oltId, oltName, oltHost, iface, onuId, droppedAt, prevRxDbm, wasRecentlyActive = false }) {
    const sKey = String(serial || '').trim().toLowerCase();
    if (!sKey) return;
    const sp = parseSlotPort(iface);
    this._outageCorrelator?.recordOnuDrop({
      serial,
      alias: alias || '',
      oltId,
      oltName,
      oltHost: oltHost || '',
      iface: iface || '',
      slot: sp.slot,
      port: sp.port,
      onuId: onuId ?? null,
      droppedAt,
      prevRxDbm: prevRxDbm ?? null,
      wasRecentlyActive: Boolean(wasRecentlyActive)
    });
    const existing = this.recentDrops.find((d) => d.serial.toLowerCase() === sKey && !d.recoveredAt);
    if (existing) {
      existing.oltId = oltId;
      existing.oltName = oltName;
      existing.iface = iface;
      existing.slot = sp.slot;
      existing.port = sp.port;
      existing.droppedAt = droppedAt;
      if (alias) existing.alias = alias;
      if (prevRxDbm !== null && prevRxDbm !== undefined) existing.prevRxDbm = prevRxDbm;
      this._markAuxDirty('recent_drops');
      return;
    }
    this.recentDrops.unshift({
      serial,
      alias: alias || '',
      oltId,
      oltName,
      oltHost: oltHost || '',
      iface: iface || '',
      slot: sp.slot,
      port: sp.port,
      onuId: onuId ?? null,
      droppedAt,
      prevRxDbm: prevRxDbm ?? null,
      deactivationReason: null,
      recoveredAt: null
    });
    if (this.recentDrops.length > 600) this.recentDrops.length = 600;
    this._markAuxDirty('recent_drops');
  }

  _markDropRecovered(serial, ts) {
    const sKey = String(serial || '').trim().toLowerCase();
    if (!sKey) return;
    this._outageCorrelator?.markOnuRecovered(serial, ts);
    if (!Array.isArray(this.recentDrops)) return;
    for (const d of this.recentDrops) {
      if (d.serial.toLowerCase() === sKey && !d.recoveredAt) {
        d.recoveredAt = ts;
        this._markAuxDirty('recent_drops');
      }
    }
  }

  setOutageCorrelator(correlator) {
    this._outageCorrelator = correlator || null;
  }

  isOnuEligibleForOutage(serial, nowMs = Date.now(), voalleCache = this._voalleCache) {
    const sKey = compactStr(serial);
    if (!sKey) return false;
    if (voalleCache && typeof voalleCache.lookupBySerial === 'function') {
      const vc = voalleCache.lookupBySerial(serial);
      if (vc?.contractStatusNorm === 'cancelled') return false;
    }
    const rec = this.onus[String(serial || '').trim().toLowerCase()] || null;
    if (!rec) return false;
    if (normalizeStatusClass(rec.status) === 'ACTIVE') return true;
    if (rec.statusSinceExact === true && rec.lastActiveAt) {
      const laMs = Date.parse(rec.lastActiveAt);
      if (!Number.isNaN(laMs) && nowMs - laMs <= RECENT_ACTIVE_TTL_MS) return true;
    }
    return false;
  }

  countEligiblePonPool(oltId, iface, nowMs = Date.now(), voalleCache = this._voalleCache) {
    if (!oltId || !iface) return 0;
    let count = 0;
    for (const rec of Object.values(this.onus || {})) {
      if (!rec || rec.oltId !== oltId || rec.iface !== iface) continue;
      if (this.isOnuEligibleForOutage(rec.serial, nowMs, voalleCache)) {
        count += 1;
      }
    }
    return count;
  }

  setDropDeactivationReason(serial, reason) {
    const sKey = String(serial || '').trim().toLowerCase();
    const clean = String(reason || '').trim();
    if (!sKey || !clean) return;
    this._outageCorrelator?.setDropReason(serial, clean);
    if (this.onus[sKey]) {
      this.onus[sKey].lastDeactivationReason = clean;
      this._markOnuDirty(sKey);
    }
    for (const d of this.recentDrops) {
      if (d.serial.toLowerCase() === sKey) {
        d.deactivationReason = clean;
      }
    }
    this._markAuxDirty('recent_drops');
    this.scheduleSave();
  }

  observePonSummary(olt, ponSummaryList, ts = new Date().toISOString()) {
    if (!olt || !Array.isArray(ponSummaryList)) return;
    const nowMs = Date.parse(ts) || Date.now();
    for (const p of ponSummaryList) {
      if (!p || !p.iface) continue;
      const k = `${olt.id}:${p.iface}`;
      const sp = parseSlotPort(p.iface);
      const act = Number(p.act || 0);
      const tot = Number(p.tot || 0);
      const eligiblePool = this.countEligiblePonPool(olt.id, p.iface, nowMs, this._voalleCache);
      const existing = this.ponBaselines[k];
      if (!existing) {
        this.ponBaselines[k] = {
          oltId: olt.id,
          oltName: olt.name,
          iface: p.iface,
          slot: sp.slot,
          port: sp.port,
          baselineAct: eligiblePool > 0 ? Math.max(act, eligiblePool) : act,
          prevAct: act,
          currentAct: act,
          totalOnus: tot,
          lastDropDelta: 0,
          lastDropAt: null,
          updatedAt: ts
        };
      } else {
        const prevAct = typeof existing.currentAct === 'number' ? existing.currentAct : act;
        const prevBase = typeof existing.baselineAct === 'number' ? existing.baselineAct : act;
        if (eligiblePool > 0) {
          existing.baselineAct = Math.max(act, eligiblePool);
        } else if (act >= prevBase) {
          existing.baselineAct = act;
        } else if (existing.lastDropAt) {
          const dropAge = nowMs - Date.parse(existing.lastDropAt);
          if (!Number.isNaN(dropAge) && dropAge > RECENT_ACTIVE_TTL_MS) {
            // Decaimento de baseline após 24h para evitar que ONUs desligadas antigas inflam alertas eternos
            existing.baselineAct = act;
          }
        }
        const effBase = Number(existing.baselineAct || act);
        const dropFromBase = Math.max(0, effBase - act);
        const stepDrop = prevAct - act;
        if (stepDrop >= 2 || (dropFromBase >= 3 && act < prevAct)) {
          existing.lastDropDelta = Math.max(stepDrop, dropFromBase);
          existing.lastDropAt = ts;
        } else if (dropFromBase <= 1) {
          existing.lastDropDelta = 0;
          existing.lastDropAt = null;
        }
        existing.prevAct = prevAct;
        existing.currentAct = act;
        existing.totalOnus = tot;
        existing.oltName = olt.name;
        existing.slot = sp.slot;
        existing.port = sp.port;
        existing.updatedAt = ts;
      }
      this._markAuxDirty('pon_baselines');
    }
  }

  getDropSnapshot(olts = [], states = {}, windowMinutes = 180) {
    const activeOltIds = new Set(olts.map((o) => o.id));
    const cutoffMs = Date.now() - windowMinutes * 60 * 1000;
    const recentDrops = (this.recentDrops || []).filter((d) => {
      if (!d || d.recoveredAt) return false;
      if (activeOltIds.size > 0 && !activeOltIds.has(d.oltId)) return false;
      const t = Date.parse(d.droppedAt || '');
      if (Number.isNaN(t) || t < cutoffMs) return false;
      // Confirma se a ONU não subiu de volta no estado em memória
      const detOnu = states?.[d.oltId]?.ponDetails?.[d.iface]?.onus?.find(
        (u) => u.serial.toLowerCase() === d.serial.toLowerCase()
      );
      if (detOnu && /^ACTIVE/i.test(detOnu.status) && !/INACTIVE|INVALID/i.test(detOnu.status)) {
        return false;
      }
      return true;
    });

    const ponDrops = [];
    for (const o of olts) {
      const sum = states?.[o.id]?.summary;
      for (const p of sum?.ponSummary || []) {
        const k = `${o.id}:${p.iface}`;
        const b = this.ponBaselines[k];
        if (!b) continue;
        const lostAct = Math.max(0, (b.baselineAct || 0) - (p.act || 0));
        const dropTs = b.lastDropAt ? Date.parse(b.lastDropAt) : NaN;
        if (lostAct >= 3 && !Number.isNaN(dropTs) && dropTs >= cutoffMs) {
          const sp = parseSlotPort(p.iface);
          ponDrops.push({
            oltId: o.id,
            oltName: o.name,
            iface: p.iface,
            slot: sp.slot,
            port: sp.port,
            baselineAct: b.baselineAct,
            prevAct: b.prevAct,
            currentAct: p.act,
            lostAct,
            totalOnus: p.tot,
            lastDropAt: b.lastDropAt
          });
        }
      }
    }

    return { recentDrops, ponDrops };
  }

  observeUnconfAndBlacklist(olt, { unconfiguredOnus = null, blacklist = null }, ts = new Date().toISOString()) {
    let dirty = false;
    if (Array.isArray(unconfiguredOnus)) {
      dirty = true;
      const seenKeysNow = new Set();
      for (const u of unconfiguredOnus) {
        const ser = String(u?.serial || '').trim();
        if (!ser) continue;
        const k = ser.toLowerCase();
        seenKeysNow.add(`${k}|${u.iface || ''}`);
        if (!this.unconfigured[k]) {
          this.unconfigured[k] = { serial: ser, lastSeenAt: ts, seen: [] };
        }
        const entry = this.unconfigured[k];
        entry.serial = ser;
        entry.lastSeenAt = ts;
        const hit = entry.seen.find((s) => s.oltId === olt.id && s.iface === (u.iface || ''));
        if (hit) {
          hit.lastSeenAt = ts;
          hit.activeNow = true;
          hit.goneAt = null;
          if (u.model && u.model !== '--') hit.model = u.model;
          hit.oltName = olt.name;
        } else {
          entry.seen.push({
            oltId: olt.id,
            oltName: olt.name,
            iface: u.iface || '',
            model: u.model || '--',
            firstSeenAt: ts,
            lastSeenAt: ts,
            activeNow: true,
            goneAt: null
          });
        }
      }
      for (const [k, entry] of Object.entries(this.unconfigured)) {
        if (!entry?.seen) continue;
        for (const s of entry.seen) {
          if (s.oltId === olt.id && s.activeNow && !seenKeysNow.has(`${k}|${s.iface || ''}`)) {
            s.activeNow = false;
            s.goneAt = ts;
          }
        }
      }
    }

    if (Array.isArray(blacklist)) {
      dirty = true;
      for (const bkKey of Object.keys(this.blacklist)) {
        if (bkKey.startsWith(`${olt.id}:`)) {
          delete this.blacklist[bkKey];
        }
      }
      for (const b of blacklist) {
        const ser = String(b?.serial || '').trim();
        if (!ser) continue;
        this.blacklist[`${olt.id}:${ser.toLowerCase()}`] = {
          oltId: olt.id,
          oltName: olt.name,
          slot: b.slot || '',
          port: b.port || '',
          serial: ser,
          cause: b.cause || '',
          lastSeenAt: ts
        };
      }
    }

    if (dirty) {
      this._markAuxDirty('unconf_blacklist');
      this.scheduleSave();
    }
  }

  observeSummary(olt, summary, ts = null) {
    if (!olt || !summary) return;
    const stamp = ts || summary.collectedAt || new Date().toISOString();
    for (const u of summary.onuIndex || []) {
      this._upsertOnuRecord(olt, u.iface, u, stamp, false);
    }
    if (Array.isArray(summary.ponSummary)) {
      this.observePonSummary(olt, summary.ponSummary, stamp);
    }
    this.observeUnconfAndBlacklist(
      olt,
      {
        unconfiguredOnus: summary.unconfiguredOnus || [],
        blacklist: summary.blacklist || []
      },
      stamp
    );
    this.scheduleSave();
  }

  observePon(olt, iface, detail, ts = null) {
    if (!olt || !detail) return;
    const stamp = ts || detail.collectedAt || new Date().toISOString();
    for (const u of detail.onus || []) {
      this._upsertOnuRecord(olt, iface || detail.iface, u, stamp, true);
    }
    this.scheduleSave();
  }

  observeSnmpPresence(olt, serials, ts = new Date().toISOString()) {
    if (!olt || !Array.isArray(serials)) return;
    for (const item of serials) {
      if (!item?.serial) continue;
      const st = normalizeStatusClass(item.status);
      const hasExactStatus = st === 'ACTIVE' || st === 'INACTIVE' || st === 'INVALID';
      this._upsertOnuRecord(
        olt,
        item.iface,
        { serial: item.serial, onuIndex: item.onuIndex, status: hasExactStatus ? st : undefined },
        ts,
        hasExactStatus,
        { source: 'snmp' }
      );
    }
    this.scheduleSave();
  }

  _collectAliasCounts(olts, states, targetAliases = null) {
    const aliasOlts = new Map();
    if (targetAliases && targetAliases.size === 0) return aliasOlts;
    const bump = (alias, oltName) => {
      if (!alias) return;
      const a = String(alias).trim().toLowerCase();
      if (!a) return;
      if (targetAliases && !targetAliases.has(a)) return;
      const cur = aliasOlts.get(a);
      if (!cur) {
        aliasOlts.set(a, oltName);
      } else if (cur !== oltName) {
        if (cur instanceof Set) {
          cur.add(oltName);
        } else {
          aliasOlts.set(a, new Set([cur, oltName]));
        }
      }
    };
    for (const o of olts) {
      const idx = states?.[o.id]?.summary?.onuIndex || [];
      for (const u of idx) bump(u.alias, o.name);
    }
    for (const k in this.onus) {
      const rec = this.onus[k];
      bump(rec.alias, rec.oltName);
    }
    return aliasOlts;
  }

  _buildCardForSerial(serialKey, { olts = [], states = {}, aliasCounts = null, score = 0 }) {
    const nowMs = Date.now();
    const provisionedHits = [];
    const seenLiveOlt = new Set();

    for (const o of olts) {
      const st = states?.[o.id];
      if (!st) continue;
      let hit = null;
      for (const [iface, det] of Object.entries(st.ponDetails || {})) {
        const u = (det.onus || []).find((x) => x.serial.toLowerCase() === serialKey);
        if (u) {
          const baseSeenAt = det.snmpStatusUpdatedAt || det.collectedAt || st.summary?.collectedAt || null;
          let effStatus = normalizeStatusClass(u.status);
          let effSeenAt = baseSeenAt;
          const liveRec = this.onus[serialKey];
          if (
            liveRec &&
            liveRec.oltId === o.id &&
            liveRec.iface === iface &&
            liveRec.lastSeenAt &&
            (!effSeenAt || Date.parse(liveRec.lastSeenAt) > Date.parse(effSeenAt))
          ) {
            const trSt = normalizeStatusClass(liveRec.status);
            if (trSt === 'ACTIVE' || trSt === 'INACTIVE' || trSt === 'INVALID') {
              effStatus = trSt;
            }
            effSeenAt = liveRec.lastSeenAt;
          }
          hit = {
            olt: o,
            iface,
            serial: u.serial,
            alias: u.alias || '',
            onuIndex: u.onuIndex ?? null,
            status: effStatus,
            rxDbm: u.powerLevelDbm ?? null,
            rssiDbm: u.rssiDbm ?? null,
            flowProfile: u.flowProfile || '',
            vlans: u.vlanProfiles ? Object.values(u.vlanProfiles).filter(Boolean) : [],
            macs: (u.macs || []).map((m) => ({ mac: m.mac, vlan: m.vlan })),
            iphost: u.iphost || '',
            iphostCidr: u.iphostCidr || '',
            iphostGw: u.iphostGw || '',
            wanMac: u.wanMac || '',
            lastSeenAt: effSeenAt
          };
          break;
        }
      }
      if (!hit) {
        const idxHit = (st.summary?.onuIndex || []).find((x) => x.serial.toLowerCase() === serialKey);
        if (idxHit) {
          hit = {
            olt: o,
            iface: idxHit.iface,
            serial: idxHit.serial,
            alias: idxHit.alias || '',
            onuIndex: idxHit.onuIndex ?? null,
            status: 'INDEX',
            rxDbm: null,
            rssiDbm: null,
            flowProfile: idxHit.flowProfile || '',
            vlans: idxHit.vlanProfiles ? Object.values(idxHit.vlanProfiles).filter(Boolean) : [],
            macs: [],
            iphost: idxHit.iphost || '',
            iphostCidr: idxHit.iphostCidr || '',
            iphostGw: idxHit.iphostGw || '',
            wanMac: idxHit.wanMac || '',
            lastSeenAt: st.summary?.collectedAt || null
          };
        }
      }
      if (hit) {
        seenLiveOlt.add(o.id);
        provisionedHits.push(hit);
      }
    }

    // Priorizar sempre a OLT onde a ONU está ACTIVE para que duplicatas inativas em outras OLTs não mascarem a ONU ativa
    const statusOrder = (st) => (st === 'ACTIVE' ? 0 : st === 'INDEX' ? 1 : 2);
    provisionedHits.sort((a, b) => statusOrder(a.status) - statusOrder(b.status));

    const trackerRec = this.onus[serialKey] || null;
    if (provisionedHits.length === 0 && trackerRec) {
      provisionedHits.push({
        olt: { id: trackerRec.oltId, name: trackerRec.oltName, host: trackerRec.oltHost },
        iface: trackerRec.iface,
        serial: trackerRec.serial,
        alias: trackerRec.alias || '',
        onuIndex: trackerRec.onuIndex ?? null,
        status: trackerRec.status || 'UNKNOWN',
        rxDbm: trackerRec.powerLevelDbm ?? null,
        rssiDbm: trackerRec.rssiDbm ?? null,
        flowProfile: trackerRec.flowProfile || '',
        vlans: trackerRec.vlans || [],
        macs: [],
        iphost: trackerRec.iphost || '',
        iphostCidr: trackerRec.iphostCidr || '',
        iphostGw: trackerRec.iphostGw || '',
        wanMac: trackerRec.wanMac || '',
        lastSeenAt: trackerRec.lastSeenAt || null
      });
    }

    // Blacklist hits (prefer live state + fallback tracker only for active OLTs without live summary)
    const blacklistHits = [];
    const seenBk = new Set();
    const activeOltIds = new Set(olts.map((o) => o.id));
    const liveBlLoadedOlts = new Set();
    for (const o of olts) {
      const sum = states?.[o.id]?.summary;
      if (sum && Array.isArray(sum.blacklist)) {
        liveBlLoadedOlts.add(o.id);
      }
      const bl = sum?.blacklist || [];
      for (const b of bl) {
        if (b.serial.toLowerCase() === serialKey) {
          const bkId = `${o.id}:${b.slot}:${b.port}`;
          if (!seenBk.has(bkId)) {
            seenBk.add(bkId);
            blacklistHits.push({
              oltId: o.id,
              oltName: o.name,
              slot: b.slot,
              port: b.port,
              cause: b.cause
            });
          }
        }
      }
    }
    for (const b of Object.values(this.blacklist)) {
      if (activeOltIds.size > 0 && !activeOltIds.has(b.oltId)) continue;
      if (liveBlLoadedOlts.has(b.oltId)) continue;
      if (b.serial.toLowerCase() === serialKey) {
        const bkId = `${b.oltId}:${b.slot}:${b.port}`;
        if (!seenBk.has(bkId)) {
          seenBk.add(bkId);
          blacklistHits.push({
            oltId: b.oltId,
            oltName: b.oltName,
            slot: b.slot,
            port: b.port,
            cause: b.cause
          });
        }
      }
    }

    // Unconfigured hits (live + tracker history)
    const unconfHits = [];
    const seenUnconf = new Set();
    for (const o of olts) {
      const st = states?.[o.id];
      const un = st?.summary?.unconfiguredOnus || [];
      for (const u of un) {
        if (u.serial.toLowerCase() === serialKey) {
          const k = `${o.id}:${u.iface}`;
          seenUnconf.add(k);
          const hist = this.unconfigured[serialKey]?.seen?.find((s) => s.oltId === o.id && s.iface === u.iface);
          unconfHits.push({
            oltId: o.id,
            oltName: o.name,
            iface: u.iface,
            model: u.model || hist?.model || '--',
            firstSeenAt: hist?.firstSeenAt || st.summary?.collectedAt || null,
            activeNow: true
          });
        }
      }
    }
    if (this.unconfigured[serialKey]?.seen) {
      for (const s of this.unconfigured[serialKey].seen) {
        const k = `${s.oltId}:${s.iface}`;
        if (s.activeNow && !seenUnconf.has(k)) {
          seenUnconf.add(k);
          unconfHits.push({
            oltId: s.oltId,
            oltName: s.oltName,
            iface: s.iface,
            model: s.model || '--',
            firstSeenAt: s.firstSeenAt,
            activeNow: true
          });
        }
      }
    }

    const primary = provisionedHits[0] || null;
    const rawSerial = primary?.serial || unconfHits[0]?.serial || trackerRec?.serial || serialKey;
    const displayAlias = primary?.alias || trackerRec?.alias || '';
    const effectiveStatus =
      primary && primary.status !== 'INDEX'
        ? primary.status
        : trackerRec?.status && trackerRec.status !== 'INDEX'
        ? trackerRec.status
        : primary?.status || 'UNKNOWN';

    const sameOltBlacklistHits = primary
      ? blacklistHits.filter((b) => b.oltId === primary.olt.id)
      : blacklistHits;

    const conflicts = [];
    if (provisionedHits.length > 1) {
      conflicts.push(
        `Provisionada em múltiplas OLTs: ${provisionedHits.map((h) => `${h.olt.name} ${h.iface}`).join(' e ')}`
      );
    }
    if (primary && unconfHits.length > 0) {
      conflicts.push(
        `Provisionada em ${primary.olt.name} ${primary.iface} e também aparece desprovisionada em ${unconfHits.map((u) => `${u.oltName} ${u.iface}`).join(', ')}`
      );
    }
    // Aviso de blacklist no conflito somente quando for na mesma OLT (ou sem OLT primária) e a ONU não estiver ACTIVE
    if (effectiveStatus !== 'ACTIVE' && sameOltBlacklistHits.length > 0) {
      for (const b of sameOltBlacklistHits) {
        conflicts.push(`Na blacklist de ${b.oltName} (slot ${b.slot} / porta ${b.port}): ${b.cause || 'BLOQUEADA'}`);
      }
    }
    if (aliasCounts && displayAlias) {
      const set = aliasCounts.get(displayAlias.toLowerCase());
      if (set instanceof Set && set.size > 1) {
        conflicts.push(`Alias duplicado em ${Array.from(set).join(' e ')}`);
      }
    }

    let verdict = 'NAO_ENCONTRADA';
    if (primary && effectiveStatus === 'ACTIVE') {
      verdict = provisionedHits.length > 1 ? 'EM_VARIOS_LUGARES' : 'ATIVA_PROVISIONADA';
    } else if (provisionedHits.length > 1) {
      verdict = 'EM_VARIOS_LUGARES';
    } else if (blacklistHits.length > 0 && !primary) {
      verdict = 'NA_BLACKLIST';
    } else if (primary) {
      if (sameOltBlacklistHits.length > 0) verdict = 'NA_BLACKLIST';
      else if (effectiveStatus === 'ACTIVE') verdict = 'ATIVA_PROVISIONADA';
      else if (effectiveStatus === 'INVALID') verdict = 'PROVISIONADA_INVALID';
      else if (effectiveStatus === 'INACTIVE') verdict = 'PROVISIONADA_INATIVA';
      else verdict = 'ATIVA_PROVISIONADA';
    } else if (unconfHits.length > 0) {
      verdict = unconfHits.length > 1 ? 'EM_VARIOS_LUGARES' : 'DESPROVISIONADA';
    }

    const whereIface = primary?.iface || unconfHits[0]?.iface || '';
    const sp = parseSlotPort(whereIface);
    const statusSince =
      trackerRec && primary && trackerRec.oltId === primary.olt.id && trackerRec.status === effectiveStatus
        ? trackerRec.statusSince
        : trackerRec?.statusSince || primary?.lastSeenAt || null;

    let activeForSec = null;
    if (effectiveStatus === 'ACTIVE' && statusSince) {
      const parsed = Date.parse(statusSince);
      if (!Number.isNaN(parsed)) {
        activeForSec = Math.max(0, Math.round((nowMs - parsed) / 1000));
      }
    }

    const lastSeenAt = primary?.lastSeenAt || unconfHits[0]?.firstSeenAt || trackerRec?.lastSeenAt || null;
    const dataAgeSec =
      lastSeenAt && !Number.isNaN(Date.parse(lastSeenAt))
        ? Math.max(0, Math.round((nowMs - Date.parse(lastSeenAt)) / 1000))
        : null;

    const rxDbm = primary?.rxDbm ?? trackerRec?.powerLevelDbm ?? null;
    const rssiDbm = primary?.rssiDbm ?? trackerRec?.rssiDbm ?? null;

    return {
      _score: score,
      serial: rawSerial,
      alias: displayAlias,
      verdict,
      where: {
        oltId: primary?.olt.id || unconfHits[0]?.oltId || blacklistHits[0]?.oltId || null,
        oltName: primary?.olt.name || unconfHits[0]?.oltName || blacklistHits[0]?.oltName || null,
        oltHost: primary?.olt.host || olts.find((x) => x.id === (unconfHits[0]?.oltId || blacklistHits[0]?.oltId))?.host || null,
        iface: whereIface || (sp.slot && sp.port ? `gpon${sp.slot}/${sp.port}` : ''),
        slot: sp.slot ?? (blacklistHits[0]?.slot ? Number(blacklistHits[0].slot) : null),
        port: sp.port ?? (blacklistHits[0]?.port ? Number(blacklistHits[0].port) : null),
        onuIndex: primary?.onuIndex ?? null
      },
      status: primary ? effectiveStatus : unconfHits.length > 0 ? 'UNCONFIGURED' : blacklistHits.length > 0 ? 'BLACKLIST' : 'UNKNOWN',
      statusSince,
      activeForSec,
      statusSinceExact: false,
      signal: {
        rxDbm,
        rssiDbm,
        band: opticalBand(rxDbm)
      },
      lastSeenAt,
      dataAgeSec,
      flowProfile: primary?.flowProfile || trackerRec?.flowProfile || '',
      vlans: primary?.vlans || trackerRec?.vlans || [],
      macs: primary?.macs || [],
      iphost: primary?.iphost || trackerRec?.iphost || '',
      iphostCidr: primary?.iphostCidr || trackerRec?.iphostCidr || '',
      iphostGw: primary?.iphostGw || trackerRec?.iphostGw || '',
      wanMac: primary?.wanMac || trackerRec?.wanMac || '',
      provisionedLocations: provisionedHits.map((h) => ({
        oltId: h.olt.id,
        oltName: h.olt.name,
        iface: h.iface,
        status: h.status || 'INDEX',
        alias: h.alias || '',
        iphost: h.iphost || ''
      })),
      model: unconfHits[0]?.model || '',
      blacklist: blacklistHits,
      unconfigured: unconfHits,
      conflicts,
      moves: trackerRec?.moves || []
    };
  }

  searchBySerial(serial, { olts = [], states = {}, _precomputedAliasCounts = null } = {}) {
    const clean = compactStr(serial);
    if (!clean) return null;
    // Find exact match first, else suffix match
    let matchedKey = null;
    let foundAlias = this.onus[clean]?.alias || '';
    if (this.onus[clean] || this.unconfigured[clean]) {
      matchedKey = clean;
    } else {
      for (const o of olts) {
        const idxHit = (states?.[o.id]?.summary?.onuIndex || []).find((u) => compactStr(u.serial) === clean);
        if (idxHit) {
          matchedKey = clean;
          if (!foundAlias && idxHit.alias) foundAlias = idxHit.alias;
          break;
        }
        const bl = states?.[o.id]?.summary?.blacklist || [];
        const b = bl.find((x) => compactStr(x.serial) === clean);
        if (b) { matchedKey = b.serial.toLowerCase(); break; }
        const un = states?.[o.id]?.summary?.unconfiguredOnus || [];
        const u = un.find((x) => compactStr(x.serial) === clean);
        if (u) { matchedKey = u.serial.toLowerCase(); break; }
      }
    }
    if (!matchedKey) matchedKey = clean;
    const aliasCounts =
      _precomputedAliasCounts ||
      (foundAlias
        ? this._collectAliasCounts(olts, states, new Set([foundAlias.trim().toLowerCase()]))
        : new Map());
    const card = this._buildCardForSerial(matchedKey, { olts, states, aliasCounts, score: 100 });
    delete card._score;
    return card;
  }

  search(rawQuery, { olts = [], states = {}, limit = 40 } = {}) {
    const qRaw = String(rawQuery || '').trim();
    if (!qRaw) {
      return { batch: false, query: '', cards: [], oltHits: [] };
    }

    const batchTokens = isBatchSerialQuery(qRaw);
    if (batchTokens) {
      const batchAliasSet = new Set();
      for (const tok of batchTokens) {
        const cleanTok = compactStr(tok);
        const recAlias = this.onus[cleanTok]?.alias;
        if (recAlias) batchAliasSet.add(recAlias.trim().toLowerCase());
      }
      const batchAliasCounts = batchAliasSet.size > 0 ? this._collectAliasCounts(olts, states, batchAliasSet) : new Map();
      const cards = batchTokens
        .map((tok) => this.searchBySerial(tok, { olts, states, _precomputedAliasCounts: batchAliasCounts }))
        .filter(Boolean);
      return { batch: true, query: qRaw, cards, oltHits: [] };
    }

    const q = qRaw.toLowerCase();
    const cq = compactStr(qRaw);
    const allowMacCheck = cq.length >= 4 && (/^[0-9a-f]+$/.test(cq) || /^\d+$/.test(q));
    const checkProfile = q.length >= 2;
    const checkOlt = q.length >= 3;
    const scores = new Map(); // serialKey -> highest score
    const matchedAliases = new Map(); // serialKey -> alias string

    const addScore = (ser, s, aliasStr) => {
      if (!ser) return;
      const k = String(ser).trim().toLowerCase();
      if ((scores.get(k) || 0) < s) scores.set(k, s);
      if (aliasStr && !matchedAliases.has(k)) matchedAliases.set(k, aliasStr);
    };

    const sigParts = [String(this._obsSeq), String(olts.length)];
    for (let oi = 0; oi < olts.length; oi++) {
      const o = olts[oi];
      const st = states?.[o.id];
      const pdLen = st?.ponDetails ? Object.keys(st.ponDetails).length : 0;
      const idxLen = st?.summary?.onuIndex?.length || 0;
      const ucLen = st?.summary?.unconfiguredOnus?.length || 0;
      const blLen = st?.summary?.blacklist?.length || 0;
      sigParts.push(`${st?.summary?.collectedAt || ''}:${pdLen}:${idxLen}:${ucLen}:${blLen}`);
    }
    const sig = sigParts.join('|');

    let flat = this._flatCache && this._flatCache.sig === sig ? this._flatCache : null;
    if (!flat) {
      const entries = [];
      const seenLive = new Set();
      for (let oi = 0; oi < olts.length; oi++) {
        const o = olts[oi];
        const st = states?.[o.id];
        if (!st) continue;
        const oltNameLow = o.name.toLowerCase();
        const oltHostLow = o.host.toLowerCase();

        const ponDetails = st.ponDetails;
        if (ponDetails) {
          for (const pKey in ponDetails) {
            const onus = ponDetails[pKey]?.onus;
            if (!onus) continue;
            for (let ui = 0; ui < onus.length; ui++) {
              const u = onus[ui];
              const cs = compactStr(u.serial);
              if (cs) seenLive.add(cs);
              entries.push({
                ser: u.serial,
                cs,
                alias: u.alias || '',
                alLow: u.alias ? String(u.alias).toLowerCase() : '',
                flowProfile: u.flowProfile || '',
                vlans: u.vlanProfiles || null,
                iphost: u.iphost || '',
                macs: u.macs && u.macs.length > 0 ? u.macs : null,
                macLow: null,
                oltNameLow,
                oltHostLow
              });
            }
          }
        }

        const idxList = st.summary?.onuIndex;
        if (idxList) {
          for (let ii = 0; ii < idxList.length; ii++) {
            const u = idxList[ii];
            if (ponDetails && u.iface && ponDetails[u.iface]?.onus?.length > 0) continue;
            const cs = compactStr(u.serial);
            if (cs) seenLive.add(cs);
            entries.push({
              ser: u.serial,
              cs,
              alias: u.alias || '',
              alLow: u.alias ? String(u.alias).toLowerCase() : '',
              flowProfile: u.flowProfile || '',
              vlans: u.vlanProfiles || null,
              iphost: u.iphost || '',
              macs: null,
              macLow: null,
              oltNameLow,
              oltHostLow
            });
          }
        }
      }

      for (const k in this.onus) {
        if (seenLive.has(k)) continue;
        const rec = this.onus[k];
        entries.push({
          ser: rec.serial,
          cs: compactStr(rec.serial),
          alias: rec.alias || '',
          alLow: rec.alias ? String(rec.alias).toLowerCase() : '',
          flowProfile: rec.flowProfile || '',
          vlans: rec.vlans || null,
          iphost: rec.iphost || '',
          macs: null,
          macLow: null,
          oltNameLow: '',
          oltHostLow: ''
        });
      }

      flat = { sig, entries };
      this._flatCache = flat;
    }

    const matchesVlans = (vlanObjOrArr) => {
      if (!vlanObjOrArr) return false;
      if (Array.isArray(vlanObjOrArr)) {
        for (let i = 0; i < vlanObjOrArr.length; i++) {
          if (String(vlanObjOrArr[i]).toLowerCase().includes(q)) return true;
        }
        return false;
      }
      for (const key in vlanObjOrArr) {
        if (String(vlanObjOrArr[key]).toLowerCase().includes(q)) return true;
      }
      return false;
    };

    const entries = flat.entries;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.cs === cq && cq) { addScore(e.ser, 100, e.alias); continue; }
      if (e.alLow === q && e.alLow) { addScore(e.ser, 95, e.alias); continue; }
      if (cq.length >= 3 && e.cs.startsWith(cq)) { addScore(e.ser, 82, e.alias); continue; }
      if (cq.length >= 4 && e.cs.includes(cq)) { addScore(e.ser, 72, e.alias); continue; }
      if (e.alLow && e.alLow.includes(q)) { addScore(e.ser, 66, e.alias); continue; }
      if (allowMacCheck && e.macs) {
        if (e.macLow === null) {
          let str = '';
          for (let mi = 0; mi < e.macs.length; mi++) {
            const m = e.macs[mi];
            str += `${compactStr(m.mac)}:${m.vlan || ''}|`;
          }
          e.macLow = str.toLowerCase();
        }
        if (e.macLow.includes(cq)) { addScore(e.ser, 60, e.alias); continue; }
      }
      if (e.iphost && String(e.iphost).toLowerCase().includes(q)) { addScore(e.ser, 56, e.alias); continue; }
      if (checkProfile && ((e.flowProfile && e.flowProfile.toLowerCase().includes(q)) || matchesVlans(e.vlans))) {
        addScore(e.ser, 40, e.alias);
        continue;
      }
      if (checkOlt && e.oltNameLow && (e.oltNameLow.includes(q) || e.oltHostLow.includes(q))) {
        addScore(e.ser, 25, e.alias);
      }
    }

    for (let oi = 0; oi < olts.length; oi++) {
      const o = olts[oi];
      const st = states?.[o.id];
      if (!st) continue;
      const unconfList = st.summary?.unconfiguredOnus;
      if (unconfList) {
        for (let ui = 0; ui < unconfList.length; ui++) {
          const u = unconfList[ui];
          const cs = compactStr(u.serial);
          if (cs.includes(cq) || (u.model && String(u.model).toLowerCase().includes(q))) {
            addScore(u.serial, cs === cq ? 98 : 74);
          }
        }
      }
      const blList = st.summary?.blacklist;
      if (blList) {
        for (let bi = 0; bi < blList.length; bi++) {
          const b = blList[bi];
          const cs = compactStr(b.serial);
          if (cs.includes(cq) || (b.cause && String(b.cause).toLowerCase().includes(q))) {
            addScore(b.serial, cs === cq ? 96 : 70);
          }
        }
      }
    }

    for (const k in this.blacklist) {
      const bk = this.blacklist[k];
      const cs = compactStr(bk.serial);
      if (cs.includes(cq)) {
        addScore(bk.serial, cs === cq ? 96 : 68);
      }
    }
    for (const k in this.unconfigured) {
      const entry = this.unconfigured[k];
      if (entry?.serial) {
        const cs = compactStr(entry.serial);
        if (cs.includes(cq)) {
          addScore(entry.serial, cs === cq ? 95 : 65);
        }
      }
    }

    const ftsMetaBySerial = new Map();
    if (this._sqlite?.available && typeof this._sqlite.searchGlobalFts === 'function') {
      const ftsHits = this._sqlite.searchGlobalFts(qRaw, Math.max(limit, 50));
      ftsHits.forEach((h, idx) => {
        const sk = String(h.serialKey || h.serial || '').toLowerCase();
        if (!sk) return;
        ftsMetaBySerial.set(sk, h);
        const ftsScore = h.matchSources.includes('ONU') ? 96 : h.matchSources.includes('Alias') ? 88 : Math.max(55, 84 - idx);
        addScore(h.serial || sk, ftsScore, h.alias);
      });
    }

    const sorted = Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

    let aliasCounts = new Map();
    if (sorted.length > 0) {
      const targetAliases = new Set();
      for (const [serialKey] of sorted) {
        const a = matchedAliases.get(serialKey) || this.onus[serialKey]?.alias;
        if (a) targetAliases.add(String(a).trim().toLowerCase());
      }
      if (targetAliases.size > 0) {
        aliasCounts = this._collectAliasCounts(olts, states, targetAliases);
      }
    }

    const cards = sorted.map(([serialKey, sc]) => {
      const card = this._buildCardForSerial(serialKey, { olts, states, aliasCounts, score: sc });
      delete card._score;
      const ftsMeta = ftsMetaBySerial.get(serialKey);
      if (ftsMeta) {
        card.matchSources = ftsMeta.matchSources;
        if (ftsMeta.customerName) card.voalleClientName = ftsMeta.customerName;
        if (ftsMeta.contractId) card.voalleContractId = ftsMeta.contractId;
        if (ftsMeta.contractStatusNorm) card.voalleContractStatus = ftsMeta.contractStatusNorm;
        if (ftsMeta.ctoCaixa) card.voalleCto = ftsMeta.ctoCaixa;
        if (ftsMeta.isVip) card.isVip = true;
      }
      return card;
    });

    const oltHits = olts
      .filter((o) => o.name.toLowerCase().includes(q) || o.host.toLowerCase().includes(q))
      .map((o) => ({ id: o.id, name: o.name, host: o.host, status: states?.[o.id]?.status || 'checking' }));

    return { batch: false, query: qRaw, cards, oltHits };
  }

  getSeq() {
    return this._seq;
  }

  getDropHistory({ olts = [], serial = '', from = '', to = '', oltId = '', cause = '', includeRecovered = true, limit = 5000 } = {}) {
    if (this._outageCorrelator) {
      const sqlItems = this._outageCorrelator.queryDropEvents({
        serial,
        oltId,
        cause,
        from,
        to,
        includeRecovered,
        limit
      }).items;
      if (sqlItems.length > 0) {
        if (olts.length > 0) {
          const activeIds = new Set(olts.map((o) => o.id));
          return sqlItems.filter((d) => !d.oltId || activeIds.has(d.oltId));
        }
        return sqlItems;
      }
    }
    const activeIds = olts.length > 0 ? new Set(olts.map((o) => o.id)) : null;
    const fromMs = from ? Date.parse(from) : 0;
    const toNorm = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '').trim()) ? `${String(to).trim()}T23:59:59.999` : to;
    const toMs = toNorm ? Date.parse(toNorm) : 0;
    const sQ = String(serial || '').trim().toLowerCase();
    return (this.recentDrops || []).filter((d) => {
      if (!d) return false;
      if (!includeRecovered && d.recoveredAt) return false;
      if (sQ && !String(d.serial || '').toLowerCase().includes(sQ) && !String(d.alias || '').toLowerCase().includes(sQ)) return false;
      if (oltId && d.oltId !== oltId) return false;
      if (activeIds && d.oltId && !activeIds.has(d.oltId)) return false;
      const t = d.droppedAt ? Date.parse(d.droppedAt) : 0;
      if (fromMs && !Number.isNaN(fromMs) && t < fromMs) return false;
      if (toMs && !Number.isNaN(toMs) && t > toMs) return false;
      return true;
    }).slice(0, Math.max(1, Number(limit) || 5000));
  }

  exportDelta(sinceSeq = 0) {
    const base = Number(sinceSeq) || 0;
    if (
      base > 0 &&
      base <= this._seq &&
      (base === this._seq || (this._deltaLog.length > 0 && this._deltaLog[0].seq <= base + 1))
    ) {
      const ops = base === this._seq ? [] : this._deltaLog.filter((op) => op.seq > base);
      const changedOnus = {};
      let includeAux = false;
      for (const op of ops) {
        if (op.kind === 'onu' && op.key && this.onus[op.key]) {
          changedOnus[op.key] = this.onus[op.key];
        } else if (op.kind === 'aux') {
          includeAux = true;
        }
      }
      return {
        mode: 'delta',
        baseSeq: base,
        headSeq: this._seq,
        onus: changedOnus,
        ...(includeAux
          ? {
              unconfigured: this.unconfigured || {},
              blacklist: this.blacklist || {},
              recentDrops: this.recentDrops || [],
              ponBaselines: this.ponBaselines || {}
            }
          : {})
      };
    }
    return {
      mode: 'snapshot',
      baseSeq: 0,
      headSeq: this._seq,
      snapshot: this.exportSnapshot()
    };
  }

  getRevision() {
    const onuCount = Object.keys(this.onus || {}).length;
    const unconfCount = Object.keys(this.unconfigured || {}).length;
    const blCount = Object.keys(this.blacklist || {}).length;
    const latestDrop = this.recentDrops?.[0]?.droppedAt || '';
    return `${this._obsSeq}:${onuCount}:${unconfCount}:${blCount}:${latestDrop}`;
  }

  exportSnapshot() {
    return {
      __version: HISTORY_VERSION,
      revision: this.getRevision(),
      seq: this._seq,
      onus: this.onus || {},
      unconfigured: this.unconfigured || {},
      blacklist: this.blacklist || {},
      recentDrops: this.recentDrops || [],
      ponBaselines: this.ponBaselines || {}
    };
  }

  importSnapshot(remoteSnap) {
    if (!remoteSnap || typeof remoteSnap !== 'object') return false;
    const rOnus = remoteSnap.onus && typeof remoteSnap.onus === 'object' ? remoteSnap.onus : {};
    for (const [k, rec] of Object.entries(rOnus)) {
      if (!rec || typeof rec !== 'object') continue;
      const cur = this.onus[k];
      if (!cur || Date.parse(rec.lastSeenAt || 0) >= Date.parse(cur.lastSeenAt || 0)) {
        this.onus[k] = rec;
        this._markOnuDirty(k);
      }
    }
    if (remoteSnap.unconfigured && typeof remoteSnap.unconfigured === 'object') {
      this.unconfigured = { ...this.unconfigured, ...remoteSnap.unconfigured };
      this._dirtyAux = true;
    }
    if (remoteSnap.blacklist && typeof remoteSnap.blacklist === 'object') {
      this.blacklist = { ...this.blacklist, ...remoteSnap.blacklist };
      this._dirtyAux = true;
    }
    if (remoteSnap.ponBaselines && typeof remoteSnap.ponBaselines === 'object') {
      this.ponBaselines = { ...this.ponBaselines, ...remoteSnap.ponBaselines };
      this._dirtyAux = true;
    }
    if (Array.isArray(remoteSnap.recentDrops) && remoteSnap.recentDrops.length > 0) {
      const seen = new Set(
        (this.recentDrops || []).map((d) => `${d?.serial || ''}:${d?.droppedAt || ''}`)
      );
      for (const d of remoteSnap.recentDrops) {
        const key = `${d?.serial || ''}:${d?.droppedAt || ''}`;
        if (d && !seen.has(key)) {
          seen.add(key);
          this.recentDrops.push(d);
        }
      }
      this.recentDrops.sort((a, b) => Date.parse(b?.droppedAt || 0) - Date.parse(a?.droppedAt || 0));
      this._dirtyAux = true;
    }
    this._obsSeq++;
    this._flatCache = null;
    this._writeFileAtomic();
    return true;
  }
}

module.exports = {
  OnuTracker,
  normalizeStatusClass,
  compactStr,
  opticalBand
};
