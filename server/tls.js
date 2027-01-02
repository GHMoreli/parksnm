'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag, valueBuf) {
  const v = Buffer.isBuffer(valueBuf) ? valueBuf : Buffer.from(valueBuf);
  return Buffer.concat([Buffer.from([tag]), derLen(v.length), v]);
}

function derSeq(items) {
  return derTlv(0x30, Buffer.concat(items));
}

function derSet(items) {
  return derTlv(0x31, Buffer.concat(items));
}

function derInt(val) {
  let buf = Buffer.isBuffer(val) ? Buffer.from(val) : Buffer.from([val & 0xff]);
  while (buf.length > 1 && buf[0] === 0 && (buf[1] & 0x80) === 0) {
    buf = buf.subarray(1);
  }
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derTlv(0x02, buf);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map((p) => parseInt(p, 10));
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let n = parts[i];
    if (n === 0) {
      out.push(0);
      continue;
    }
    const enc = [];
    while (n > 0) {
      enc.unshift(n & 0x7f);
      n >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j += 1) enc[j] |= 0x80;
    out.push(...enc);
  }
  return derTlv(0x06, Buffer.from(out));
}

function derBitString(buf) {
  return derTlv(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf) {
  return derTlv(0x04, buf);
}

function derUtcTime(date) {
  const pad2 = (n) => String(n).padStart(2, '0');
  const yy = pad2(date.getUTCFullYear() % 100);
  const mm = pad2(date.getUTCMonth() + 1);
  const dd = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mi = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  return derTlv(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function buildNameRdns(entries) {
  return derSeq(
    entries.map(([oid, text]) =>
      derSet([derSeq([derOid(oid), derTlv(0x0c, Buffer.from(String(text), 'utf8'))])])
    )
  );
}

function ipv4ToBytes(ipStr) {
  const parts = String(ipStr || '').trim().split('.').map((x) => parseInt(x, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return Buffer.from(parts);
}

function collectLocalSans(extraSans = []) {
  const dns = new Set(['localhost']);
  const hn = String(os.hostname() || '').trim();
  if (hn && /^[A-Za-z0-9._-]+$/.test(hn)) dns.add(hn);
  const ips = new Set(['127.0.0.1']);
  try {
    for (const list of Object.values(os.networkInterfaces() || {})) {
      for (const a of list || []) {
        if (a && a.family === 'IPv4' && a.address && !String(a.address).startsWith('169.254.')) {
          ips.add(a.address);
        }
      }
    }
  } catch {}
  for (const s of extraSans || []) {
    const clean = String(s || '').trim();
    if (!clean) continue;
    if (ipv4ToBytes(clean)) ips.add(clean);
    else dns.add(clean);
  }
  return { dns: Array.from(dns), ips: Array.from(ips) };
}

function generateSelfSignedCertPair(extraSans = []) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });

  const serialBytes = crypto.randomBytes(12);
  serialBytes[0] &= 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 0x11;

  const sha256WithRsaAlg = derSeq([derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])]);
  const name = buildNameRdns([
    ['2.5.4.10', 'ParksNM'],
    ['2.5.4.3', `ParksNM Server (${os.hostname() || 'localhost'})`]
  ]);

  const now = new Date(Date.now() - 5 * 60 * 1000);
  const exp = new Date(Date.now() + 820 * 24 * 60 * 60 * 1000);

  const { dns, ips } = collectLocalSans(extraSans);
  const sanEntries = [
    ...dns.map((d) => derTlv(0x82, Buffer.from(d, 'ascii'))),
    ...ips.map((ip) => ipv4ToBytes(ip)).filter(Boolean).map((b) => derTlv(0x87, b))
  ];

  // BasicConstraints CA:TRUE so internal CA/self-signed pinning with verify_mode=CERT_REQUIRED validates cleanly
  const basicConstraintsExt = derSeq([
    derOid('2.5.29.19'),
    Buffer.from([0x01, 0x01, 0xff]), // critical = TRUE
    derOctetString(derSeq([Buffer.from([0x01, 0x01, 0xff])])) // cA = TRUE
  ]);

  // ExtKeyUsage: serverAuth + clientAuth
  const ekuExt = derSeq([
    derOid('2.5.29.37'),
    derOctetString(derSeq([derOid('1.3.6.1.5.5.7.3.1'), derOid('1.3.6.1.5.5.7.3.2')]))
  ]);

  const sanExt = derSeq([
    derOid('2.5.29.17'),
    derOctetString(derSeq(sanEntries))
  ]);

  const tbsCert = derSeq([
    derTlv(0xa0, derInt(2)),
    derInt(serialBytes),
    sha256WithRsaAlg,
    name,
    derSeq([derUtcTime(now), derUtcTime(exp)]),
    name,
    publicKey,
    derTlv(0xa3, derSeq([basicConstraintsExt, ekuExt, sanExt]))
  ]);

  const signature = crypto.sign('sha256', tbsCert, privateKey);
  const certDer = derSeq([tbsCert, sha256WithRsaAlg, derBitString(signature)]);
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;

  return {
    certPem,
    keyPem: privateKey,
    sans: { dns, ips }
  };
}

function ensureSelfSignedCert(dataDir, extraSans = []) {
  const tlsDir = path.join(dataDir, 'tls');
  const certPath = path.join(tlsDir, 'server.crt');
  const keyPath = path.join(tlsDir, 'server.key');

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      const certPem = fs.readFileSync(certPath, 'utf8');
      const keyPem = fs.readFileSync(keyPath, 'utf8');
      if (certPem.includes('BEGIN CERTIFICATE') && keyPem.includes('BEGIN PRIVATE KEY')) {
        return { certPath, keyPath, certPem, keyPem, generatedNow: false };
      }
    } catch {}
  }

  fs.mkdirSync(tlsDir, { recursive: true });
  const { certPem, keyPem } = generateSelfSignedCertPair(extraSans);
  fs.writeFileSync(keyPath, keyPem, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(keyPath, 0o600); } catch {}
  }
  fs.writeFileSync(certPath, certPem, { encoding: 'utf8', mode: 0o644 });
  return { certPath, keyPath, certPem, keyPem, generatedNow: true };
}

function loadTlsOptions(dataDir, networkCfg = {}) {
  const envEnabled = process.env.UNM_TLS_ENABLED === '1';
  const cfgEnabled = Boolean(networkCfg?.tlsEnabled);
  const wantTls = envEnabled || cfgEnabled;
  if (!wantTls) {
    return { enabled: false, reason: 'disabled' };
  }

  const envCert = String(process.env.UNM_TLS_CERT || '').trim();
  const envKey = String(process.env.UNM_TLS_KEY || '').trim();
  const cfgCert = String(networkCfg?.tlsCertPath || '').trim();
  const cfgKey = String(networkCfg?.tlsKeyPath || '').trim();

  const certPath = envCert || cfgCert;
  const keyPath = envKey || cfgKey;

  if (certPath && keyPath && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const certPem = fs.readFileSync(certPath, 'utf8');
    const keyPem = fs.readFileSync(keyPath, 'utf8');
    return {
      enabled: true,
      mode: 'custom',
      certPath,
      keyPath,
      cert: certPem,
      key: keyPem,
      certPem
    };
  }

  const autoGen =
    process.env.UNM_TLS_AUTO_SELF_SIGNED === '1' ||
    Boolean(networkCfg?.tlsAutoSelfSigned) ||
    (wantTls && !certPath && !keyPath);

  if (autoGen) {
    const gen = ensureSelfSignedCert(dataDir);
    return {
      enabled: true,
      mode: 'self-signed',
      certPath: gen.certPath,
      keyPath: gen.keyPath,
      cert: gen.certPem,
      key: gen.keyPem,
      certPem: gen.certPem,
      generatedNow: gen.generatedNow
    };
  }

  return { enabled: false, reason: 'missing_cert_files' };
}

module.exports = {
  generateSelfSignedCertPair,
  ensureSelfSignedCert,
  loadTlsOptions
};
