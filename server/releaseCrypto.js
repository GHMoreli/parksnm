'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let EMBEDDED_PUB = null;
try {
  EMBEDDED_PUB = require('./releasePublicKey.json');
} catch {
  EMBEDDED_PUB = null;
}

function getEmbeddedPublicKeyPem() {
  const fromEnv = String(process.env.PARKSNM_RELEASE_PUBKEY_PEM || '').trim();
  if (fromEnv) return fromEnv;
  return String(EMBEDDED_PUB?.publicKeyPem || '').trim();
}

function getPublicKeyFingerprint(publicKeyPem = '') {
  const pem = String(publicKeyPem || getEmbeddedPublicKeyPem() || '').trim();
  if (!pem) return '';
  try {
    const der = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' });
    return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
  } catch {
    return crypto.createHash('sha256').update(pem).digest('hex').slice(0, 16);
  }
}

function canonicalAssetSigningPayload({ assetKey, version, filename, size, sha256 }) {
  const cleanKey = String(assetKey || '').trim();
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  const cleanName = path.basename(String(filename || '').trim());
  const cleanSize = Number(size) || 0;
  const cleanSha = String(sha256 || '').trim().toLowerCase();
  return Buffer.from(`parksnm-release-v1\n${cleanKey}\n${cleanVer}\n${cleanName}\n${cleanSize}\n${cleanSha}\n`, 'utf8');
}

function signAssetBuffer(buf, { assetKey, version, filename, privateKeyPem }) {
  const size = Buffer.byteLength(buf);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
  const msg = canonicalAssetSigningPayload({ assetKey, version, filename, size, sha256 });
  const keyObj = crypto.createPrivateKey(privateKeyPem);
  const sig = crypto.sign(null, msg, keyObj).toString('base64');
  return {
    filename: path.basename(String(filename || '')),
    size,
    sha256,
    sigAlg: 'ed25519',
    signature: sig,
    signed: true
  };
}

function verifyAssetSignature({ assetKey, version, filename, size, sha256, signature, sigAlg = 'ed25519', publicKeyPem = '' }) {
  if (!signature || String(sigAlg || 'ed25519').toLowerCase() !== 'ed25519') {
    return { valid: false, reason: 'missing_or_unsupported_signature' };
  }
  const pem = String(publicKeyPem || getEmbeddedPublicKeyPem() || '').trim();
  if (!pem) {
    return { valid: false, reason: 'missing_public_key' };
  }
  try {
    const keyObj = crypto.createPublicKey(pem);
    const msg = canonicalAssetSigningPayload({ assetKey, version, filename, size, sha256 });
    const sigBuf = Buffer.from(String(signature).trim(), 'base64');
    if (sigBuf.length !== 64) {
      return { valid: false, reason: 'invalid_signature_length' };
    }
    const ok = crypto.verify(null, msg, keyObj, sigBuf);
    return { valid: Boolean(ok), reason: ok ? 'ok' : 'signature_mismatch', fingerprint: getPublicKeyFingerprint(pem) };
  } catch (err) {
    return { valid: false, reason: err?.message || 'verify_error' };
  }
}

function verifyAssetFile({ filePath, assetKey, version, filename, expectedSha256 = '', signature = '', sigAlg = 'ed25519', publicKeyPem = '' }) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { valid: false, reason: 'file_not_found' };
  }
  const stat = fs.statSync(filePath);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  const actualSha = hash.digest('hex').toLowerCase();
  if (expectedSha256 && actualSha !== String(expectedSha256).trim().toLowerCase()) {
    return { valid: false, reason: 'sha256_mismatch', actualSha };
  }
  const sigRes = verifyAssetSignature({
    assetKey,
    version,
    filename: filename || path.basename(filePath),
    size: stat.size,
    sha256: actualSha,
    signature,
    sigAlg,
    publicKeyPem
  });
  return { ...sigRes, actualSha, size: stat.size };
}

module.exports = {
  getEmbeddedPublicKeyPem,
  getPublicKeyFingerprint,
  canonicalAssetSigningPayload,
  signAssetBuffer,
  verifyAssetSignature,
  verifyAssetFile
};
