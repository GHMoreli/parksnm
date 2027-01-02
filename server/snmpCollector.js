const crypto = require('crypto');
const { snmpGet, snmpGetBulkWalk } = require('./snmp');

const OID_SYS_DESCR = '.1.3.6.1.2.1.1.1.0';
const OID_SYS_UPTIME = '.1.3.6.1.2.1.1.3.0';
const OID_CPU_BUSY_PERMILLE = '.1.3.6.1.4.1.3893.4.4.1.2.0';
const OID_MEM_TOTAL_KB = '.1.3.6.1.4.1.3893.4.4.2.1.0';
const OID_MEM_FREE_KB = '.1.3.6.1.4.1.3893.4.4.2.2.0';
const OID_MEM_USED_KB = '.1.3.6.1.4.1.3893.4.4.2.3.0';
const OID_TEMP_TABLE = '.1.3.6.1.4.1.3893.1.27.1';
const OID_ONU_COL_STATUS = '.1.3.6.1.4.1.6771.10.1.5.1.5';
const OID_ONU_COL_SERIAL = '.1.3.6.1.4.1.6771.10.1.5.1.18';

// Validated 100% against Fiberlink CLI across OLTC1 (721 ONUs) and OLTE1 (415 ONUs):
// col5: 3 -> ACTIVE, 1 -> INACTIVE, 0 -> INVALID
function mapCol5Status(code) {
  const n = Number(code);
  if (n === 3) return 'ACTIVE';
  if (n === 1) return 'INACTIVE';
  if (n === 0) return 'INVALID';
  return 'UNKNOWN';
}

function decodeSerialFromSnmpBuf(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.length === 8) {
    const vendor = buf.subarray(0, 4).toString('ascii').toLowerCase();
    const tail = buf.subarray(4, 8).toString('hex').toLowerCase();
    return `${vendor}${tail}`;
  }
  const s = buf.toString('ascii').trim();
  if (s.length === 16 && /^[0-9a-fA-F]{16}$/.test(s)) {
    const raw = Buffer.from(s, 'hex');
    const vendor = raw.subarray(0, 4).toString('ascii').toLowerCase();
    const tail = raw.subarray(4, 8).toString('hex').toLowerCase();
    return `${vendor}${tail}`;
  }
  const clean = s.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
  return clean.length >= 8 ? clean : null;
}

function formatSysUpTime(ticks) {
  const t = Number(ticks);
  if (!Number.isFinite(t) || t <= 0) return null;
  const totalSec = Math.floor(t / 100);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${days} days, ${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

class SnmpCollector {
  constructor() {
    this.lastPonHashes = new Map(); // `${oltId}:${iface}` -> sha1
  }

  async testOlt(olt, community) {
    const t0 = Date.now();
    if (!community) {
      return { ok: false, latencyMs: null, error: 'Comunidade SNMP não configurada' };
    }
    try {
      const vbs = await snmpGet(
        olt.host,
        community,
        [OID_SYS_UPTIME, OID_CPU_BUSY_PERMILLE, OID_SYS_DESCR],
        { timeoutMs: 1500, retries: 0 }
      );
      const latencyMs = Date.now() - t0;
      const busy = vbs[1]?.value !== null ? +(Number(vbs[1].value) / 10).toFixed(1) : null;
      const sysDescr = Buffer.isBuffer(vbs[2]?.value) ? vbs[2].value.toString('utf8').slice(0, 80) : '';
      return { ok: true, latencyMs, cpuPct: busy, sysDescr };
    } catch (err) {
      return { ok: false, latencyMs: null, error: err.message || 'SNMP timeout' };
    }
  }

  async pollOlt(olt, community, { walkOnus = true } = {}) {
    const t0 = Date.now();
    if (!community) {
      return { ok: false, latencyMs: null, error: 'Comunidade SNMP não configurada' };
    }
    try {
      // 1) Fast single UDP packet for uptime, CPU & memory
      const scalarVbs = await snmpGet(
        olt.host,
        community,
        [OID_SYS_UPTIME, OID_CPU_BUSY_PERMILLE, OID_MEM_TOTAL_KB, OID_MEM_FREE_KB, OID_MEM_USED_KB],
        { timeoutMs: 1600, retries: 0 }
      );
      const scalarLatencyMs = Date.now() - t0;
      const uptimeTicks = Number(scalarVbs[0]?.value);
      const cpuBusyPermille = scalarVbs[1]?.value !== null ? Number(scalarVbs[1].value) : null;
      const memTotalKb = scalarVbs[2]?.value !== null ? Number(scalarVbs[2].value) : null;
      const memFreeKb = scalarVbs[3]?.value !== null ? Number(scalarVbs[3].value) : null;
      const memUsedKb = scalarVbs[4]?.value !== null ? Number(scalarVbs[4].value) : null;

      // 2) Walk temperature + ONU col5 & col18 if requested
      const walkTasks = [
        snmpGetBulkWalk(olt.host, community, OID_TEMP_TABLE, { maxRepetitions: 15, timeoutMs: 2000, retries: 0 })
      ];
      if (walkOnus) {
        walkTasks.push(
          snmpGetBulkWalk(olt.host, community, OID_ONU_COL_STATUS, { maxRepetitions: 30, timeoutMs: 2200, retries: 0 }),
          snmpGetBulkWalk(olt.host, community, OID_ONU_COL_SERIAL, { maxRepetitions: 30, timeoutMs: 2200, retries: 0 })
        );
      }

      const [tempRows, statusRows = [], serialRows = []] = await Promise.all(walkTasks);

      // Parse temperatures (col2 = sensor name, col3 = tempC)
      const tempMap = new Map();
      for (const r of tempRows) {
        if (!r.oid.startsWith(`${OID_TEMP_TABLE}.1.`)) continue;
        const rest = r.oid.slice(`${OID_TEMP_TABLE}.1.`.length).split('.');
        if (rest.length < 2) continue;
        const col = rest[0];
        const idx = rest[1];
        if (!tempMap.has(idx)) tempMap.set(idx, { sensor: `Sensor ${idx}`, tempC: null });
        if (col === '2' && Buffer.isBuffer(r.value)) tempMap.get(idx).sensor = r.value.toString('utf8').trim();
        if (col === '3') tempMap.get(idx).tempC = Number(r.value);
      }
      const temperatures = Array.from(tempMap.values()).filter((t) => t.tempC !== null);

      // Parse ONU rows keyed by `<slot>.<pon>.<onuId>`
      const byOnuIdx = new Map();
      const sPrefix = `${OID_ONU_COL_STATUS}.`;
      for (const r of statusRows) {
        if (!r.oid.startsWith(sPrefix)) continue;
        const idx = r.oid.slice(sPrefix.length);
        if (!byOnuIdx.has(idx)) byOnuIdx.set(idx, {});
        byOnuIdx.get(idx).status = mapCol5Status(r.value);
      }
      const cPrefix = `${OID_ONU_COL_SERIAL}.`;
      for (const r of serialRows) {
        if (!r.oid.startsWith(cPrefix)) continue;
        const idx = r.oid.slice(cPrefix.length);
        if (!byOnuIdx.has(idx)) byOnuIdx.set(idx, {});
        byOnuIdx.get(idx).serial = decodeSerialFromSnmpBuf(r.value);
      }

      // Group by PON interface (`gpon<slot>/<pon>`) and compute per-PON change hash
      const byIface = new Map();
      const onuRows = [];
      for (const [idxKey, rec] of byOnuIdx.entries()) {
        const parts = idxKey.split('.');
        if (parts.length !== 3) continue;
        const iface = `gpon${parts[0]}/${parts[1]}`;
        const onuIndex = parseInt(parts[2], 10);
        const serial = rec.serial || '';
        const status = rec.status || 'UNKNOWN';
        onuRows.push({ iface, onuIndex, serial, status });
        if (!byIface.has(iface)) byIface.set(iface, []);
        byIface.get(iface).push(`${onuIndex}:${serial}:${status}`);
      }

      const changedIfaces = [];
      const ponStats = {};
      for (const [iface, items] of byIface.entries()) {
        items.sort();
        const hash = crypto.createHash('sha1').update(items.join('|')).digest('hex').slice(0, 12);
        const hashKey = `${olt.id}:${iface}`;
        const prevHash = this.lastPonHashes.get(hashKey);
        if (prevHash && prevHash !== hash) {
          changedIfaces.push(iface);
        }
        this.lastPonHashes.set(hashKey, hash);

        let act = 0;
        let ina = 0;
        let inv = 0;
        for (const it of items) {
          if (it.endsWith(':ACTIVE')) act++;
          else if (it.endsWith(':INACTIVE')) ina++;
          else if (it.endsWith(':INVALID')) inv++;
        }
        ponStats[iface] = { act, ina, inv, tot: items.length, hash };
      }

      return {
        ok: true,
        latencyMs: Date.now() - t0,
        scalarLatencyMs,
        sysUpTimeStr: formatSysUpTime(uptimeTicks),
        cpuFiveSec: cpuBusyPermille !== null ? +(cpuBusyPermille / 10).toFixed(1) : null,
        memory:
          memTotalKb && memUsedKb !== null
            ? {
                totalKb: memTotalKb,
                freeKb: memFreeKb,
                usedKb: memUsedKb,
                usedPct: Math.round((memUsedKb / memTotalKb) * 100)
              }
            : null,
        temperatures,
        onuRows,
        ponStats,
        changedIfaces
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: null,
        error: err.message || 'SNMP erro'
      };
    }
  }
}

module.exports = {
  SnmpCollector,
  mapCol5Status,
  decodeSerialFromSnmpBuf
};
