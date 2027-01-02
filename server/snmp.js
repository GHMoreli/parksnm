const dgram = require('dgram');

const MAX_INFLIGHT_SOCKETS = 6;
let inflightCount = 0;
const waitQueue = [];
let nextReqId = 100;

function withSemaphore(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      inflightCount++;
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      } finally {
        inflightCount--;
        if (waitQueue.length > 0 && inflightCount < MAX_INFLIGHT_SOCKETS) {
          const next = waitQueue.shift();
          next();
        }
      }
    };
    if (inflightCount < MAX_INFLIGHT_SOCKETS) run();
    else waitQueue.push(run);
  });
}

function encodeLength(len) {
  if (len < 128) return Buffer.from([len]);
  const bytes = [];
  let v = len;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, valueBuf) {
  return Buffer.concat([Buffer.from([tag]), encodeLength(valueBuf.length), valueBuf]);
}

function encodeInteger(num) {
  let v = Math.trunc(Number(num) || 0);
  if (v === 0) return tlv(0x02, Buffer.from([0x00]));
  const bytes = [];
  if (v > 0) {
    while (v > 0) {
      bytes.unshift(v & 0xff);
      v = Math.floor(v / 256);
    }
    if (bytes[0] & 0x80) bytes.unshift(0x00);
  } else {
    // Two's complement
    let tmp = ~(-v) + 1;
    for (let i = 0; i < 4; i++) {
      bytes.unshift(tmp & 0xff);
      tmp >>= 8;
    }
  }
  return tlv(0x02, Buffer.from(bytes));
}

function encodeOid(oidStr) {
  const parts = String(oidStr || '')
    .replace(/^\./, '')
    .split('.')
    .filter(Boolean)
    .map((p) => Number(p));
  if (parts.length < 2) throw new Error(`Invalid OID: ${oidStr}`);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const tmp = [v & 0x7f];
    v >>>= 7;
    while (v > 0) {
      tmp.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(...tmp);
  }
  return tlv(0x06, Buffer.from(out));
}

function readLength(buf, offset) {
  let len = buf[offset++];
  if (len & 0x80) {
    const octets = len & 0x7f;
    len = 0;
    for (let i = 0; i < octets; i++) {
      len = (len << 8) | buf[offset++];
    }
  }
  return [len, offset];
}

function readTlv(buf, offset) {
  const tag = buf[offset];
  const [len, start] = readLength(buf, offset + 1);
  return { tag, value: buf.subarray(start, start + len), next: start + len };
}

function decodeOid(buf) {
  if (!buf || buf.length === 0) return '';
  const out = [Math.floor(buf[0] / 40), buf[0] % 40];
  let val = 0;
  for (let i = 1; i < buf.length; i++) {
    val = val * 128 + (buf[i] & 0x7f);
    if (!(buf[i] & 0x80)) {
      out.push(val);
      val = 0;
    }
  }
  return '.' + out.join('.');
}

function decodeValue(tag, buf) {
  if (tag === 0x02 || tag === 0x41 || tag === 0x42 || tag === 0x43 || tag === 0x46) {
    let n = 0n;
    for (const b of buf) n = (n << 8n) | BigInt(b);
    if (tag === 0x02 && buf.length > 0 && (buf[0] & 0x80)) {
      n -= 1n << BigInt(8 * buf.length);
    }
    const asNum = Number(n);
    return Number.isSafeInteger(asNum) ? asNum : n.toString();
  }
  if (tag === 0x04) {
    return Buffer.from(buf);
  }
  if (tag === 0x06) {
    return decodeOid(buf);
  }
  if (tag === 0x40 && buf.length === 4) {
    return `${buf[0]}.${buf[1]}.${buf[2]}.${buf[3]}`;
  }
  if (tag === 0x05 || tag === 0x80 || tag === 0x81 || tag === 0x82) {
    return null;
  }
  return Buffer.from(buf);
}

function encodePacket(community, pduTag, reqId, arg1, arg2, oids) {
  const varbinds = oids.map((oid) => tlv(0x30, Buffer.concat([encodeOid(oid), Buffer.from([0x05, 0x00])])));
  const pdu = tlv(
    pduTag,
    Buffer.concat([encodeInteger(reqId), encodeInteger(arg1), encodeInteger(arg2), tlv(0x30, Buffer.concat(varbinds))])
  );
  return tlv(0x30, Buffer.concat([encodeInteger(1), tlv(0x04, Buffer.from(String(community || ''), 'utf8')), pdu]));
}

function decodePacket(msg) {
  const seq = readTlv(msg, 0);
  const ver = readTlv(seq.value, 0);
  const comm = readTlv(seq.value, ver.next);
  const pdu = readTlv(seq.value, comm.next);
  const reqIdT = readTlv(pdu.value, 0);
  const errStatusT = readTlv(pdu.value, reqIdT.next);
  const errIdxT = readTlv(pdu.value, errStatusT.next);
  const vbl = readTlv(pdu.value, errIdxT.next);

  const varbinds = [];
  let p = 0;
  while (p < vbl.value.length) {
    const vb = readTlv(vbl.value, p);
    p = vb.next;
    const oidT = readTlv(vb.value, 0);
    const valT = readTlv(vb.value, oidT.next);
    varbinds.push({
      oid: decodeOid(oidT.value),
      tag: valT.tag,
      value: decodeValue(valT.tag, valT.value)
    });
  }

  return {
    reqId: Number(decodeValue(reqIdT.tag, reqIdT.value)),
    errStatus: Number(decodeValue(errStatusT.tag, errStatusT.value)),
    errIdx: Number(decodeValue(errIdxT.tag, errIdxT.value)),
    varbinds
  };
}

function sendSnmpRaw(host, port, packet, expectedReqId, timeoutMs = 2000) {
  return withSemaphore(
    () =>
      new Promise((resolve, reject) => {
        const sock = dgram.createSocket('udp4');
        let settled = false;
        const finish = (err, val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            sock.close();
          } catch {}
          if (err) reject(err);
          else resolve(val);
        };

        const timer = setTimeout(() => finish(new Error('SNMP timeout')), timeoutMs);
        sock.on('error', (err) => finish(err));
        sock.on('message', (msg) => {
          try {
            const decoded = decodePacket(msg);
            if (decoded.reqId === expectedReqId) {
              finish(null, decoded);
            }
          } catch (err) {
            finish(err);
          }
        });
        sock.send(packet, port, host, (err) => {
          if (err) finish(err);
        });
      })
  );
}

async function snmpGet(host, community, oids, { port = 161, timeoutMs = 2000, retries = 1 } = {}) {
  if (!community) throw new Error('Comunidade SNMP não configurada');
  const list = Array.isArray(oids) ? oids : [oids];
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    nextReqId = nextReqId >= 0x3fffffff ? 100 : nextReqId + 1;
    const reqId = nextReqId;
    const pkt = encodePacket(community, 0xa0, reqId, 0, 0, list);
    try {
      const resp = await sendSnmpRaw(host, port, pkt, reqId, timeoutMs);
      if (resp.errStatus !== 0) {
        throw new Error(`SNMP errorStatus=${resp.errStatus}`);
      }
      return resp.varbinds;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('SNMP request failed');
}

async function snmpGetBulkWalk(
  host,
  community,
  baseOid,
  { port = 161, maxRepetitions = 25, timeoutMs = 2000, retries = 1, maxRows = 30000, maxDurationMs = 15000 } = {}
) {
  if (!community) throw new Error('Comunidade SNMP não configurada');
  const base = String(baseOid).startsWith('.') ? String(baseOid) : `.${baseOid}`;
  const prefix = `${base}.`;
  const rows = [];
  let curOid = base;
  let deadline = 0;

  while (rows.length < maxRows && (!deadline || Date.now() < deadline)) {
    let resp = null;
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      nextReqId = nextReqId >= 0x3fffffff ? 100 : nextReqId + 1;
      const reqId = nextReqId;
      const pkt = encodePacket(community, 0xa5, reqId, 0, maxRepetitions, [curOid]);
      try {
        resp = await sendSnmpRaw(host, port, pkt, reqId, timeoutMs);
        if (!deadline) deadline = Date.now() + maxDurationMs;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!resp) throw lastErr || new Error('SNMP GetBulk timeout');
    if (resp.errStatus !== 0) break;
    if (!resp.varbinds || resp.varbinds.length === 0) break;

    let done = false;
    let advanced = false;
    for (const vb of resp.varbinds) {
      if (vb.tag === 0x80 || vb.tag === 0x81 || vb.tag === 0x82) {
        done = true;
        break;
      }
      if (!vb.oid.startsWith(prefix) && vb.oid !== base) {
        done = true;
        break;
      }
      if (vb.oid === curOid) {
        done = true;
        break;
      }
      rows.push(vb);
      curOid = vb.oid;
      advanced = true;
      if (rows.length >= maxRows) {
        done = true;
        break;
      }
    }
    if (done || !advanced) break;
  }

  return rows;
}

module.exports = {
  snmpGet,
  snmpGetBulkWalk,
  _encodePacket: encodePacket,
  _decodePacket: decodePacket
};
