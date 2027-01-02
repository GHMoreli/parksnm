'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const PUB_JSON_PATH = path.join(REPO_ROOT, 'server', 'releasePublicKey.json');
const DEFAULT_KEY_DIR = process.env.PARKSNM_SIGNING_DIR || path.join(os.homedir(), '.parksnm-signing');
const DEFAULT_PRIV_PATH = process.env.PARKSNM_SIGNING_PRIV_KEY || path.join(DEFAULT_KEY_DIR, 'ed25519-private.pem');
const DEFAULT_PUB_PATH = process.env.PARKSNM_SIGNING_PUB_KEY || path.join(DEFAULT_KEY_DIR, 'ed25519-public.pem');

function canonicalPayload({ assetKey, version, filename, size, sha256 }) {
  const cleanKey = String(assetKey || '').trim();
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  const cleanName = path.basename(String(filename || '').trim());
  const cleanSize = Number(size) || 0;
  const cleanSha = String(sha256 || '').trim().toLowerCase();
  return Buffer.from(`parksnm-release-v1\n${cleanKey}\n${cleanVer}\n${cleanName}\n${cleanSize}\n${cleanSha}\n`, 'utf8');
}

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const k = tok.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      flags[k] = v;
    } else {
      pos.push(tok);
    }
  }
  return { cmd: pos[0] || '', flags };
}

function ensureKeypair(privPath = DEFAULT_PRIV_PATH, pubPath = DEFAULT_PUB_PATH) {
  fs.mkdirSync(path.dirname(privPath), { recursive: true });
  let privPem = '';
  let pubPem = '';
  if (fs.existsSync(privPath)) {
    privPem = fs.readFileSync(privPath, 'utf8');
    const pubObj = crypto.createPublicKey(crypto.createPrivateKey(privPem));
    pubPem = pubObj.export({ type: 'spki', format: 'pem' }).toString();
  } else {
    const pair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    privPem = pair.privateKey;
    pubPem = pair.publicKey;
    fs.writeFileSync(privPath, privPem, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(privPath, 0o600); } catch {}
    }
  }
  fs.writeFileSync(pubPath, pubPem, 'utf8');
  const spkiDer = crypto.createPublicKey(pubPem).export({ type: 'spki', format: 'der' });
  const rawPubHex = Buffer.from(spkiDer).subarray(-32).toString('hex');
  const fingerprint = crypto.createHash('sha256').update(spkiDer).digest('hex').slice(0, 16);
  const pubMeta = {
    algorithm: 'ed25519',
    fingerprint,
    publicKeyHex: rawPubHex,
    publicKeyPem: pubPem
  };
  fs.writeFileSync(PUB_JSON_PATH, JSON.stringify(pubMeta, null, 2) + '\n', 'utf8');
  return { privPath, pubPath, ...pubMeta };
}

function main() {
  const { cmd, flags } = parseFlags(process.argv.slice(2));
  if (cmd === 'ensure-key') {
    const info = ensureKeypair(flags.key || DEFAULT_PRIV_PATH, flags.pub || DEFAULT_PUB_PATH);
    console.log(JSON.stringify({ ok: true, fingerprint: info.fingerprint, publicKeyHex: info.publicKeyHex, pubJsonPath: PUB_JSON_PATH }));
    return;
  }
  if (cmd === 'sign-file') {
    const filePath = path.resolve(String(flags.file || ''));
    if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found for signing');
    const privPath = flags.key || DEFAULT_PRIV_PATH;
    ensureKeypair(privPath, flags.pub || DEFAULT_PUB_PATH);
    const privPem = fs.readFileSync(privPath, 'utf8');
    const buf = fs.readFileSync(filePath);
    const size = buf.length;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    const filename = path.basename(filePath);
    const assetKey = String(flags['asset-key'] || '');
    const version = String(flags.version || '');
    if (!assetKey || !version) throw new Error('--asset-key and --version required');
    const msg = canonicalPayload({ assetKey, version, filename, size, sha256 });
    const sig = crypto.sign(null, msg, crypto.createPrivateKey(privPem)).toString('base64');
    console.log(JSON.stringify({ ok: true, assetKey, version, filename, size, sha256, sigAlg: 'ed25519', signature: sig, signed: true }));
    return;
  }
  if (cmd === 'verify-file') {
    const filePath = path.resolve(String(flags.file || ''));
    if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found');
    const pubPem = flags.pub && fs.existsSync(flags.pub)
      ? fs.readFileSync(flags.pub, 'utf8')
      : JSON.parse(fs.readFileSync(PUB_JSON_PATH, 'utf8')).publicKeyPem;
    const buf = fs.readFileSync(filePath);
    const size = buf.length;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    const msg = canonicalPayload({
      assetKey: flags['asset-key'] || '',
      version: flags.version || '',
      filename: flags.filename || path.basename(filePath),
      size,
      sha256
    });
    const ok = crypto.verify(null, msg, crypto.createPublicKey(pubPem), Buffer.from(String(flags.signature || ''), 'base64'));
    if (!ok) {
      console.error('SIGNATURE_INVALID');
      process.exit(1);
    }
    console.log(JSON.stringify({ ok: true, sha256, size }));
    return;
  }
  console.error('Usage: release_signer.js <ensure-key|sign-file|verify-file> [flags]');
  process.exit(1);
}

main();
