const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  getEmbeddedPublicKeyPem,
  getPublicKeyFingerprint,
  verifyAssetSignature,
  verifyAssetFile
} = require('./releaseCrypto');

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_AUTH_FAILURES = 10;
const AUTH_WINDOW_MS = 5 * 60 * 1000;

const ASSET_CATALOG = {
  'client-win': {
    key: 'client-win',
    role: 'client',
    platform: 'win32',
    label: 'ParksNM Client (Windows 64-bit)',
    public: true,
    ext: '.exe',
    defaultFilename: 'ParksNM-Client-Setup.exe'
  },
  'client-linux': {
    key: 'client-linux',
    role: 'client',
    platform: 'linux',
    label: 'ParksNM Client (Linux x64)',
    public: true,
    ext: '.tar.gz',
    defaultFilename: 'parksnm-client-linux.tar.gz'
  },
  'admin-win': {
    key: 'admin-win',
    role: 'admin',
    platform: 'win32',
    label: 'ParksNM Admin (Windows 64-bit)',
    public: false,
    ext: '.exe',
    defaultFilename: 'ParksNM-Admin-Setup.exe'
  },
  'server-win': {
    key: 'server-win',
    role: 'server',
    platform: 'win32',
    label: 'ParksNM Server (Windows 64-bit)',
    public: false,
    ext: '.exe',
    defaultFilename: 'ParksNM-Server-Setup.exe'
  },
  'server-linux': {
    key: 'server-linux',
    role: 'server',
    platform: 'linux',
    label: 'ParksNM Server (Linux x64)',
    public: false,
    ext: '.tar.gz',
    defaultFilename: 'parksnm-server-linux.tar.gz'
  }
};

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

const DEFAULT_VERSION_HISTORY = [
  {
    version: '4.0.0',
    mandatory: true,
    publishedAt: '2026-12-27T23:30:00.000Z',
    changelog:
      'ParksNM 4.0.0 (VERSÃO FINAL — Projeto Encerrado, Open Source MIT em https://github.com/GHMoreli/parksnm): sem suporte posterior nem atualizações oficiais futuras. Inclui SQLite V5 enxuto (fim da dupla gravação óptica, retenção automática e VACUUM), fim dos falsos olt_unreachable e quedas de duplicatas, 244 temas (TurboX Dark/Light, Obsidiana & Cobre + catálogo reaproveitável), galeria paginada leve com busca/favoritos/CSS, polimento N1/NOC, relógio único leve e aviso oficial de encerramento no primeiro boot.'
  },
  {
    version: '3.5.0',
    mandatory: true,
    publishedAt: '2026-11-27T00:00:00.000Z',
    changelog:
      'ParksNM 3.5.0: armazenamento local SQLite WAL + sincronização incremental por delta, correção definitiva de timeout e contenção VTY SSH nas estações Client, buildId único + bloqueio de publicação sem incremento de versão + rollout canário + rollback 1-clique + pré-checagens e Authenticode, exportações CSV reais direto na pasta Downloads, backup/diff de running-config, alarmes, janelas de manutenção e perfis de acesso.'
  },
  {
    version: '3.4.0',
    mandatory: true,
    publishedAt: '2026-11-26T18:00:00.000Z',
    changelog:
      'ParksNM 3.4.0: ciclo de atualização idempotente com escape WMI fora de Job Object, CloseApplications=yes + espera de locks, Limpeza de assets antigos ([InstallDelete]), relançamento garantido após atualização/rollback, PE FileVersion/ProductVersion sincronizados via VERSION, inicialização imediata com Splash e bloqueio real de instância duplicada com foco da janela ativa, controle estrito de 1 sessão SSH ativa por Client (exceções Admin/Server) e telemetria forense rotativa com redação de segredos.'
  },
  {
    version: '3.3.0',
    mandatory: true,
    publishedAt: '2026-11-26T14:00:00.000Z',
    changelog:
      'ParksNM 3.3.0: persistência garantida de login SSH e sessões entre versões/reinícios (WebView2 storage fixo + cofre DPAPI por edição + flush síncrono de sessions.enc), manutenção em massa de padrões para Admin/Server sincronizada no cluster, auto-update desacoplado sem crash (BREAKAWAY_OK + relançamento automático), redirecionamento autoritativo de /downloads para o Servidor ativo e instalador inteligente (atualiza instalações existentes ou instala do zero).'
  },
  {
    version: '3.2.1',
    mandatory: true,
    publishedAt: '2026-11-26T12:00:00.000Z',
    changelog:
      'ParksNM 3.2.1: correção de timeout SSH em estações Client (suporte ao prompt ">" sem privilégio e códigos ANSI nas OLTs Parks, liberação síncrona de VTY entre pool/login/terminais, timeouts de abertura ajustados para 15–20s), sincronia exata de nodeId e estação entre desktop e WebView e validação end-to-end das 3 edições conectadas.'
  },
  {
    version: '3.2.0',
    mandatory: true,
    publishedAt: '2026-11-25T17:30:00.000Z',
    changelog:
      'ParksNM 3.2.0: correção definitiva de sobreposição entre atualização e login, auto-update seguro via trampoline sem fechar outras edições, Client 100% operacional com leitura sob demanda e restrição apenas às sessões/configurações do servidor, Admin sem auto-logout ao servir a LAN, desativação automática do repositório Admin com Servidor ativo e Setup Especializado do Servidor com teste SSH ao vivo.'
  },
  {
    version: '3.1.0',
    mandatory: true,
    publishedAt: '2026-11-25T11:30:00.000Z',
    changelog:
      'Versão final definitiva 3.1.0: ícones nativos em todas as edições e atalhos, inicialização resiliente sem travamento no primeiro boot, login SSH pessoal persistente criptografado por máquina (DPAPI + sessões cifradas no servidor), tema e preferências locais por estação, autodeteção exclusiva do Servidor por pacote UDP único, mapa visual de estações com logout e repouso remoto, code-splitting para inicialização leve e publicação automática no servidor.'
  },
  {
    version: '3.0.0',
    mandatory: true,
    publishedAt: '2026-11-24T15:00:00.000Z',
    changelog:
      'Release final 3.0.0: separação da conta SSH dedicada do servidor (opcional/em branco até criação) liberando acesso imediato com login SSH pessoal, leituras sob demanda via sessão do operador, sincronização completa Server-Admin-Client (configurações, presets, hashes do portal e failover estável) e inicialização livre de travamentos.'
  },
  {
    version: '2.9.0',
    mandatory: true,
    publishedAt: '2026-11-24T13:30:00.000Z',
    changelog:
      'Portal web exclusivo para downloads, funcionamento e histórico de versões; comunicação incremental Server-Admin-Client com espelho completo + /downloads e credenciais passivas cifradas no Admin; correção de sobreposição no topo.'
  },
  {
    version: '2.8.0',
    mandatory: true,
    publishedAt: '2026-11-24T12:24:00.000Z',
    changelog:
      'Login SSH pessoal obrigatório validado na OLT e log de auditoria individual por usuário com expiração automática no servidor (30 dias) e exportação CSV.'
  },
  {
    version: '2.7.0',
    mandatory: true,
    publishedAt: '2026-11-23T22:00:00.000Z',
    changelog:
      'Instaladores GUI Inno Setup 6 (Client sem exigir senha de Administrador + WebView2 automático), repositório /downloads e auto-update com validação SHA-256.'
  },
  {
    version: '2.6.0',
    mandatory: false,
    publishedAt: '2026-11-23T18:00:00.000Z',
    changelog:
      'Descoberta automática LAN (UDP 18201), failover em 3 camadas (Servidor -> Admin configurado -> Contingência local sob demanda) e coleta SNMP/SSH isolada.'
  }
];

function buildVersionHistory(raw, currentMeta) {
  const byVersion = new Map();
  const ingest = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const ver = String(entry.version || '').trim().replace(/^v/i, '');
    if (!ver) return;
    const prev = byVersion.get(ver);
    byVersion.set(ver, {
      version: ver,
      buildId: entry.buildId || prev?.buildId || '',
      mandatory: entry.mandatory !== undefined ? Boolean(entry.mandatory) : Boolean(prev?.mandatory),
      publishedAt: entry.publishedAt || prev?.publishedAt || null,
      changelog: typeof entry.changelog === 'string' && entry.changelog.trim()
        ? entry.changelog.trim()
        : prev?.changelog || '',
      ...(entry.assets && typeof entry.assets === 'object' ? { assets: entry.assets } : prev?.assets ? { assets: prev.assets } : {})
    });
  };
  for (const item of DEFAULT_VERSION_HISTORY) ingest(item);
  if (Array.isArray(raw?.history)) {
    for (const item of raw.history) ingest(item);
  }
  ingest(currentMeta);
  return Array.from(byVersion.values())
    .sort((a, b) => compareSemver(b.version, a.version))
    .slice(0, 25);
}

function getReleasesDir(dataDir) {
  return process.env.UNM_RELEASES_DIR || path.join(dataDir, 'releases');
}

function sanitizeAssetFilename(rawName, expectedExt) {
  const base = path.basename(String(rawName || '').trim()).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return '';
  if (!base.toLowerCase().endsWith(expectedExt)) return '';
  return base;
}

function resolveInsideDir(baseDir, filename) {
  const root = path.resolve(baseDir);
  const full = path.resolve(root, filename);
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function ensureReleasesSeeded(releasesDir, appVersion = '3.4.0') {
  fs.mkdirSync(releasesDir, { recursive: true });
  const targetManifestPath = path.join(releasesDir, 'manifest.json');
  const existing = readJsonSafe(targetManifestPath);

  const seedCandidates = [
    process.env.UNM_RELEASES_SEED_DIR,
    path.join(path.dirname(process.execPath), 'releases-seed'),
    path.join(path.resolve(__dirname, '..'), 'releases-seed')
  ].filter(Boolean);

  for (const seedDir of seedCandidates) {
    const seedManifestPath = path.join(seedDir, 'manifest.json');
    const seedManifest = readJsonSafe(seedManifestPath);
    if (!seedManifest || !seedManifest.version) continue;
    const shouldCopy = !existing || compareSemver(seedManifest.version, existing.version) > 0;
    if (!shouldCopy) break;
    try {
      for (const [key, meta] of Object.entries(ASSET_CATALOG)) {
        const asset = seedManifest.assets?.[key];
        const safe = sanitizeAssetFilename(asset?.filename, meta.ext);
        if (!safe) continue;
        const srcFile = resolveInsideDir(seedDir, safe);
        const dstFile = resolveInsideDir(releasesDir, safe);
        if (srcFile && dstFile && fs.existsSync(srcFile)) {
          fs.copyFileSync(srcFile, dstFile);
        }
      }
      writeJsonAtomic(targetManifestPath, seedManifest);
      break;
    } catch {
      // Ignore seed failure and continue cleanly
    }
  }

  if (!fs.existsSync(targetManifestPath)) {
    writeJsonAtomic(targetManifestPath, {
      version: appVersion,
      minVersion: appVersion,
      mandatory: false,
      countdownSec: 30,
      publishedAt: new Date().toISOString(),
      changelog: `ParksNM ${appVersion}`,
      assets: {}
    });
  }
}

function resolveAssetFileOnDisk(releasesDir, safeName, versionHint = '') {
  if (!safeName) return null;
  const direct = resolveInsideDir(releasesDir, safeName);
  if (direct && fs.existsSync(direct)) return direct;
  if (versionHint) {
    const cleanVer = String(versionHint).replace(/[^A-Za-z0-9._-]/g, '');
    const archDir = path.join(releasesDir, 'archive', cleanVer);
    const archived = resolveInsideDir(archDir, safeName);
    if (archived && fs.existsSync(archived)) return archived;
  }
  const archRoot = path.join(releasesDir, 'archive');
  if (fs.existsSync(archRoot)) {
    try {
      for (const sub of fs.readdirSync(archRoot)) {
        const cand = resolveInsideDir(path.join(archRoot, sub), safeName);
        if (cand && fs.existsSync(cand)) return cand;
      }
    } catch {}
  }
  return null;
}

function getCurrentManifest(dataDir, appVersion = '3.5.0') {
  const releasesDir = getReleasesDir(dataDir);
  const raw = readJsonSafe(path.join(releasesDir, 'manifest.json')) || {
    version: appVersion,
    buildId: '',
    minVersion: appVersion,
    mandatory: false,
    countdownSec: 30,
    rolloutPercent: 100,
    pinnedVersion: null,
    stationPins: {},
    publishedAt: null,
    changelog: '',
    assets: {}
  };

  const version = String(raw.version || appVersion);
  const pubPem = getEmbeddedPublicKeyPem();
  const pubFingerprint = getPublicKeyFingerprint(pubPem);
  const assets = {};
  for (const [key, meta] of Object.entries(ASSET_CATALOG)) {
    const entry = raw.assets && typeof raw.assets === 'object' ? raw.assets[key] : null;
    const safeName = entry ? sanitizeAssetFilename(entry.filename, meta.ext) : '';
    const fullPath = safeName ? resolveAssetFileOnDisk(releasesDir, safeName, version) : null;
    const exists = Boolean(fullPath && fs.existsSync(fullPath));
    const size = exists ? fs.statSync(fullPath).size : Number(entry?.size || 0);
    const sha256 = String(entry?.sha256 || '').trim().toLowerCase();
    const signature = typeof entry?.signature === 'string' ? entry.signature.trim() : '';
    const sigAlg = typeof entry?.sigAlg === 'string' ? entry.sigAlg.trim() : signature ? 'ed25519' : '';
    const sigCheck = signature
      ? verifyAssetSignature({
          assetKey: key,
          version,
          filename: safeName || entry?.filename || '',
          size,
          sha256,
          signature,
          sigAlg: sigAlg || 'ed25519',
          publicKeyPem: pubPem
        })
      : { valid: false };
    assets[key] = {
      key,
      role: meta.role,
      platform: meta.platform,
      label: meta.label,
      public: meta.public,
      filename: safeName || null,
      size,
      sha256,
      sigAlg: sigCheck.valid ? sigAlg || 'ed25519' : sigAlg || null,
      signature: signature || null,
      signed: Boolean(exists && sigCheck.valid),
      available: exists,
      downloadPath: `/api/releases/download/${key}`
    };
  }

  const buildId = typeof raw.buildId === 'string' ? raw.buildId.trim().slice(0, 64) : '';
  const changelog = typeof raw.changelog === 'string' ? raw.changelog : '';
  const publishedAt = raw.publishedAt || null;
  const mandatory = Boolean(raw.mandatory);
  const rawRollout = Number(raw.rolloutPercent);
  const rolloutPercent = Number.isFinite(rawRollout) && rawRollout >= 1 && rawRollout <= 100 ? Math.round(rawRollout) : 100;
  const pinnedVersion = raw.pinnedVersion ? String(raw.pinnedVersion).trim().replace(/^v/i, '') : null;
  const stationPins = {};
  if (raw.stationPins && typeof raw.stationPins === 'object') {
    for (const [k, v] of Object.entries(raw.stationPins)) {
      const sk = String(k || '').trim().slice(0, 80);
      const sv = String(v || '').trim().replace(/^v/i, '');
      if (sk && sv) stationPins[sk] = sv;
    }
  }

  return {
    version,
    buildId,
    minVersion: String(raw.minVersion || version),
    mandatory,
    countdownSec: Math.max(5, Math.min(300, Number(raw.countdownSec) || 30)),
    rolloutPercent,
    pinnedVersion,
    stationPins,
    publishedAt,
    changelog,
    publicKeyFingerprint: pubFingerprint || null,
    assets,
    history: buildVersionHistory(raw, { version, buildId, mandatory, publishedAt, changelog, assets: raw.assets || {} })
  };
}

function buildDownloadsPortalHtml(appVersion) {
  const safeVer = String(appVersion || '3.4.0').replace(/[<>&"']/g, '');
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="/favicon.ico" sizes="any" />
<link rel="icon" type="image/png" href="/favicon.png" />
<title>ParksNM — Portal de Downloads e Repositório</title>
<style>
  :root {
    --bg: #101215;
    --panel: #16191e;
    --panel-2: #111418;
    --border: #2a313b;
    --accent: #e07a3f;
    --text: #eeeae3;
    --muted: #9aa3b0;
    --ok: #34d399;
    --warn: #f59e0b;
    --err: #f87171;
  }
  * { box-sizing: border-box; font-family: 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; }
  body {
    margin: 0;
    min-height: 100vh;
    background-color: var(--bg);
    background-image: radial-gradient(circle, rgba(67,77,91,0.34) 1px, transparent 1px);
    background-size: 20px 20px;
    color: var(--text);
    padding: 24px 16px 48px;
  }
  .wrap { max-width: 1020px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .topbar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    background: var(--panel); border: 1px solid var(--border); border-top: 2px solid var(--accent);
    border-radius: 10px; padding: 16px 20px;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .mark {
    width: 34px; height: 34px; border-radius: 6px; background: var(--accent); color: #fff;
    font-weight: 800; font-size: 13px; display: flex; align-items: center; justify-content: center;
  }
  h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
  .sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .pill {
    font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px;
    padding: 5px 10px; border-radius: 6px; background: var(--panel-2); border: 1px solid var(--border); color: var(--text);
  }
  .notice-bar {
    background: rgba(224,122,63,0.1); border: 1px solid rgba(224,122,63,0.35);
    border-radius: 8px; padding: 11px 14px; font-size: 12.5px; color: #fed7aa; line-height: 1.45;
  }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 20px;
  }
  .card h2 { margin: 0 0 6px; font-size: 15px; display: flex; align-items: center; gap: 8px; }
  .desc { margin: 0 0 14px; font-size: 13px; color: var(--muted); line-height: 1.5; }
  .hero-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 14px 0; }
  .btn {
    cursor: pointer; border-radius: 8px; padding: 10px 16px; font-size: 13px; font-weight: 600;
    border: 1px solid var(--border); background: #1f252e; color: var(--text); text-decoration: none;
    display: inline-flex; align-items: center; gap: 8px; transition: filter 0.12s ease;
  }
  .btn:hover:not(:disabled) { filter: brightness(1.1); }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: #fff; font-size: 14px; padding: 12px 20px; }
  .btn-ok { background: #065f46; border-color: #10b981; color: #ecfdf5; }
  .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-top: 14px; }
  .step {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 12px; font-size: 12px; line-height: 1.45;
  }
  .step b { color: var(--accent); display: block; margin-bottom: 4px; font-size: 12px; }
  .arch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin-top: 12px; }
  .arch-card {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 13px 14px; font-size: 12.5px; line-height: 1.5; color: var(--muted);
  }
  .arch-card b { color: var(--text); display: block; margin-bottom: 5px; font-size: 13px; }
  .ver-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
  .ver-item {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px;
  }
  .ver-item.current { border-color: rgba(224,122,63,0.55); background: rgba(224,122,63,0.06); }
  .ver-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .ver-tag { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 13px; font-weight: 700; color: var(--text); }
  .ver-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .badge {
    font-family: 'Cascadia Mono', Consolas, monospace; font-size: 10px; padding: 2px 7px; border-radius: 5px;
    border: 1px solid var(--border); background: #0d1014; color: var(--muted);
  }
  .badge.accent { border-color: rgba(224,122,63,0.5); color: #fdba74; background: rgba(224,122,63,0.14); }
  .badge.ok { border-color: rgba(52,211,153,0.4); color: #6ee7b7; }
  .ver-notes { margin-top: 6px; font-size: 12.5px; color: var(--muted); line-height: 1.45; white-space: pre-wrap; }
  .tip {
    margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: rgba(245,158,11,0.08);
    border: 1px solid rgba(245,158,11,0.3); font-size: 12px; color: #fcd34d; line-height: 1.45;
  }
  .changelog {
    margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: var(--panel-2);
    border: 1px solid var(--border); font-size: 12px; color: var(--muted); white-space: pre-wrap;
  }
  .auth-row { display: flex; gap: 8px; flex-wrap: wrap; max-width: 460px; }
  input[type=password], input[type=text], input[type=number], textarea {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 7px;
    padding: 9px 11px; color: var(--text); font-size: 13px; width: 100%;
  }
  input[type=password], input[type=text], input[type=number] {
    font-family: 'Cascadia Mono', Consolas, monospace;
  }
  input:focus, textarea:focus { outline: 1px solid var(--accent); border-color: var(--accent); }
  .auth-row input { flex: 1; min-width: 200px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin-top: 12px; }
  .asset-box {
    background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; padding: 14px;
    display: flex; flex-direction: column; justify-content: space-between; gap: 10px;
  }
  .asset-title { font-size: 13px; font-weight: 600; color: var(--text); }
  .asset-meta { font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; color: var(--muted); word-break: break-all; }
  .codebox {
    margin-top: 10px; padding: 10px 12px; border-radius: 8px; background: #0a0c0e; border: 1px solid var(--border);
    font-family: 'Cascadia Mono', Consolas, monospace; font-size: 11px; color: #7dd3fc; word-break: break-all;
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  }
  .pub-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-top: 10px; }
  .field label { display: block; font-size: 11px; color: var(--muted); margin-bottom: 4px; }
  .upload-row {
    display: grid; grid-template-columns: 180px 1fr 120px 80px; gap: 8px; align-items: center;
    padding: 8px 10px; border-radius: 7px; background: var(--panel-2); border: 1px solid var(--border); font-size: 12px;
  }
  @media (max-width: 720px) { .upload-row { grid-template-columns: 1fr; } }
  .prog { height: 6px; border-radius: 99px; background: #1f252e; overflow: hidden; margin-top: 4px; }
  .prog > div { height: 100%; background: var(--accent); width: 0%; transition: width 0.15s ease; }
  .status-msg { font-size: 12px; margin-top: 8px; }
  .ok { color: var(--ok); }
  .err { color: var(--err); }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <div class="mark">PN</div>
      <div>
        <h1>ParksNM — Portal de Downloads &amp; Repositório</h1>
        <div class="sub" id="repo-host-label">Distribuição oficial de instaladores, versões e documentação técnica</div>
      </div>
    </div>
    <div class="pill" id="manifest-badge">Versão atual: ${safeVer}</div>
  </header>

  <div class="notice-bar">
    <b>Portal Oficial &amp; Painel Web:</b> baixe os instaladores para estação de trabalho ou acesse diretamente o console web autenticado pelo seu login SSH pessoal da OLT.
  </div>

  <section class="card">
    <h2>1. Painel Web &amp; ParksNM Client (Estação de Trabalho)</h2>
    <p class="desc">
      Instalação simples sem exigir senha de Administrador ou acesso imediato via navegador em <b>/web</b>. Conecta automaticamente ao Servidor na rede ou ao PC Admin configurado no cluster.
    </p>
    <div class="hero-actions">
      <a class="btn btn-primary" id="btn-open-web" href="/web">
        Abrir Painel Web (/web)
      </a>
      <a class="btn" id="btn-client-win" href="/api/releases/download/client-win">
        Baixar ParksNM Client (Windows 64-bit)
      </a>
      <a class="btn" id="btn-client-linux" href="/api/releases/download/client-linux">
        Baixar Client Linux (.tar.gz)
      </a>
      <span class="pill" id="client-meta">Verificando arquivo...</span>
    </div>
    <div class="steps">
      <div class="step"><b>Já usa o ParksNM? (Atualização)</b>Execute o mesmo instalador para atualizar automaticamente preservando seu login SSH, tema e configurações.</div>
      <div class="step"><b>Primeira instalação do zero?</b>O assistente configura tudo rápido (WebView2 incluso e edição Client sem senha de Administrador) e descobre o Servidor na rede.</div>
      <div class="step"><b>Auto-Update Integrado</b>Após instalado, o próprio aplicativo verifica e instala novas versões automaticamente sem precisar abrir o navegador.</div>
    </div>
    <div class="tip">
      Se o Windows SmartScreen exibir aviso por aplicativo interno da rede, clique em <b>Mais informações</b> e depois em <b>Executar assim mesmo</b>.
    </div>
    <div class="changelog hidden" id="changelog-box"></div>
  </section>

  <section class="card">
    <h2>2. Como Funciona o ParksNM</h2>
    <p class="desc">
      O ecossistema separa coleta centralizada, resiliência em failover e operação autenticada nas estações para evitar sobrecarga nas OLTs e garantir rastreabilidade total.
    </p>
    <div class="arch-grid">
      <div class="arch-card">
        <b>Servidor Central (Coleta Isolada)</b>
        Concentra o polling SNMP/SSH usando conta SSH dedicada separada (opcional e configurável apenas para leitura passiva) e cache óptico. As estações não bombardeiam as OLTs separadamente, preservando o acesso via PuTTY.
      </div>
      <div class="arch-card">
        <b>PC Admin (Failover &amp; Espelho LAN)</b>
        Espelha inventário, configurações, presets, histórico de ONUs, auditoria, pacotes deste repositório e credenciais passivas cifradas em AES-256-GCM. Assume automaticamente se o Servidor cair e reconcilia os logs ao retorno.
      </div>
      <div class="arch-card">
        <b>Estação Client + Contingência Local</b>
        Usa descoberta automática LAN (UDP 18201) e fallback automático para o PC Admin pareado. Caso Servidor e Admin fiquem offline, opera localmente sob demanda (1 OLT / 1 porta PON por vez).
      </div>
      <div class="arch-card">
        <b>Login SSH Pessoal &amp; Consultas Sob Demanda</b>
        Ao abrir o app, cada técnico valida usuário e senha SSH pessoais diretamente em uma OLT. Escritas, terminal e consultas sob demanda executam na conta do operador (mesmo com a conta do servidor ainda em branco), com auditoria por 30 dias e exportação CSV.
      </div>
    </div>
  </section>

  <section class="card">
    <h2>3. Histórico de Versões (Releases)</h2>
    <p class="desc">
      Todas as versões publicadas neste repositório. Quando uma release obrigatória é publicada, todas as estações recebem a notificação e atualizam após verificação SHA-256.
    </p>
    <div class="ver-list" id="version-history-list">
      <div class="ver-item">Carregando histórico de versões...</div>
    </div>
  </section>

  <section class="card">
    <h2>4. Área Técnica — Server, Admin &amp; Publicação de Versões</h2>
    <p class="desc" id="lock-desc">
      Informe a senha técnica para liberar os instaladores de Servidor (Windows/Linux), Admin e o publicador de atualizações na rede.
    </p>

    <div id="unlock-panel">
      <div class="auth-row">
        <input type="password" id="portal-password" placeholder="Senha técnica do repositório..." />
        <button class="btn btn-primary" style="padding:9px 16px;font-size:13px;" id="btn-unlock" type="button">Liberar Acesso</button>
      </div>
      <div class="status-msg err hidden" id="unlock-error"></div>
    </div>

    <div id="unlocked-panel" class="hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
        <span class="pill" style="border-color:rgba(52,211,153,0.45);color:#34d399;" id="unlock-status-pill">Sessão técnica liberada (token temporário 2h)</span>
        <button class="btn" id="btn-lock" type="button">Bloquear Sessão</button>
      </div>

      <div class="grid" id="protected-assets-grid"></div>

      <div class="codebox" id="linux-oneliner-box">
        <div style="display:flex;flex-direction:column;gap:4px;min-width:0;flex:1;">
          <span style="font-size:11px;color:#fbbf24;">Comando temporário autenticado (token expira em 2h; acesso sem ?token= retorna HTTP 401):</span>
          <span id="linux-oneliner-text"></span>
        </div>
        <button class="btn" id="btn-copy-linux" type="button">Copiar Comando Linux</button>
      </div>

      <hr style="border:none;border-top:1px solid var(--border);margin:20px 0;" />
      <h2 style="font-size:14px;">Publicar Nova Versão no Repositório</h2>
      <p class="desc">Envie os novos pacotes gerados e publique o manifesto. Todas as estações conectadas serão notificadas e atualizadas automaticamente.</p>

      <div class="pub-grid">
        <div class="field">
          <label>Nova Versão (Semver)</label>
          <input type="text" id="pub-version" placeholder="3.0.1" />
        </div>
        <div class="field">
          <label>Versão Mínima Exigida</label>
          <input type="text" id="pub-min-version" placeholder="3.0.1" />
        </div>
        <div class="field">
          <label>Contagem Obrigatória (seg)</label>
          <input type="number" id="pub-countdown" min="5" max="300" value="30" />
        </div>
      </div>

      <div style="margin:10px 0;">
        <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;">
          <input type="checkbox" id="pub-mandatory" checked />
          Forçar atualização obrigatória em todas as estações (Client, Admin e Server)
        </label>
      </div>

      <div class="field" style="margin-bottom:12px;">
        <label>Rollout Gradual / Canário (% das estações)</label>
        <select id="pub-rollout" style="width:100%;padding:8px 10px;border-radius:8px;background:#09090b;color:#f4f4f5;border:1px solid #27272a;">
          <option value="100" selected>100% — Todas as estações imediatamente</option>
          <option value="50">50% — Metade das estações (Canário amplo)</option>
          <option value="25">25% — Um quarto das estações</option>
          <option value="10">10% — Grupo piloto (Canário inicial)</option>
        </select>
      </div>

      <div class="field" style="margin-bottom:12px;">
        <label>Notas da Versão (Changelog)</label>
        <textarea id="pub-changelog" rows="2" placeholder="Correções e melhorias desta versão..."></textarea>
      </div>

      <div style="display:flex;flex-direction:column;gap:8px;" id="upload-list"></div>

      <div style="margin-top:14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <button class="btn btn-ok" id="btn-publish" type="button">Publicar e Forçar Update na Rede</button>
        <label style="font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="pub-keep-existing" checked />
          Manter pacotes anteriores não reenviados
        </label>
      </div>
      <div class="status-msg hidden" id="publish-status"></div>
    </div>
  </section>
</div>

<script>
(function() {
  var TOKEN_KEY = 'parksnm_repo_token';
  var token = sessionStorage.getItem(TOKEN_KEY) || '';
  var currentManifest = null;
  var uploadState = {};

  function el(id) { return document.getElementById(id); }
  function fmtBytes(n) {
    if (!n || n <= 0) return '0 MB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function fmtDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleDateString('pt-BR'); } catch (e) { return String(iso).slice(0, 10); }
  }

  function setStatus(targetId, text, isErr) {
    var box = el(targetId);
    box.textContent = text;
    box.className = 'status-msg ' + (isErr ? 'err' : 'ok');
  }

  function renderVersionHistory(m) {
    var listEl = el('version-history-list');
    if (!listEl) return;
    while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
    var history = Array.isArray(m.history) && m.history.length > 0
      ? m.history
      : [{ version: m.version, mandatory: m.mandatory, publishedAt: m.publishedAt, changelog: m.changelog }];

    history.forEach(function(item) {
      var isCur = String(item.version || '') === String(m.version || '');
      var card = document.createElement('div');
      card.className = 'ver-item' + (isCur ? ' current' : '');

      var head = document.createElement('div');
      head.className = 'ver-head';

      var verTag = document.createElement('span');
      verTag.className = 'ver-tag';
      verTag.textContent = 'v' + (item.version || '--');

      var badges = document.createElement('div');
      badges.className = 'ver-badges';

      if (isCur) {
        var bCur = document.createElement('span');
        bCur.className = 'badge accent';
        bCur.textContent = 'Versão Atual';
        badges.appendChild(bCur);
      }
      var bMand = document.createElement('span');
      bMand.className = 'badge' + (item.mandatory ? ' ok' : '');
      bMand.textContent = item.mandatory ? 'Update Obrigatório' : 'Opcional';
      badges.appendChild(bMand);

      if (item.publishedAt) {
        var bDate = document.createElement('span');
        bDate.className = 'badge';
        bDate.textContent = fmtDate(item.publishedAt);
        badges.appendChild(bDate);
      }

      if (token && !isCur && item.version) {
        var btnRb = document.createElement('button');
        btnRb.type = 'button';
        btnRb.className = 'btn';
        btnRb.style.padding = '3px 8px';
        btnRb.style.fontSize = '11px';
        btnRb.textContent = 'Restaurar v' + item.version;
        btnRb.onclick = function() {
          fetch('/api/releases/rollback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify({ targetVersion: item.version })
          })
            .then(function(r) { return r.json().then(function(d) { return { status: r.status, data: d }; }); })
            .then(function(res) {
              if (res.status === 200 && res.data.ok) {
                setStatus('publish-status', 'Rollback ativado para v' + item.version + '!', false);
                loadManifest();
              } else {
                setStatus('publish-status', (res.data && res.data.error) || 'Falha no rollback.', true);
              }
            });
        };
        badges.appendChild(btnRb);
      }

      head.appendChild(verTag);
      head.appendChild(badges);
      card.appendChild(head);

      if (item.changelog && String(item.changelog).trim()) {
        var notes = document.createElement('div');
        notes.className = 'ver-notes';
        notes.textContent = String(item.changelog).trim();
        card.appendChild(notes);
      }

      listEl.appendChild(card);
    });
  }

  function renderPublic(m) {
    currentManifest = m;
    var badge = el('manifest-badge');
    badge.textContent = 'Versão: v' + (m.version || '') + (m.mandatory ? ' (Update Obrigatório)' : '');

    var cliWin = (m.assets && m.assets['client-win']) || {};
    var cliLin = (m.assets && m.assets['client-linux']) || {};
    var btnWin = el('btn-client-win');
    var btnLin = el('btn-client-linux');
    var metaEl = el('client-meta');

    if (cliWin.available) {
      btnWin.removeAttribute('aria-disabled');
      btnWin.classList.remove('hidden');
      btnWin.href = '/api/releases/download/client-win';
      metaEl.textContent = (cliWin.filename || 'Client Windows') + ' • ' + fmtBytes(cliWin.size) + (cliWin.sha256 ? ' • SHA-256 ' + cliWin.sha256.slice(0, 12) + '...' : '');
    } else {
      btnWin.href = '#';
      metaEl.textContent = 'Instalador Client ainda não publicado neste servidor.';
    }
    if (cliLin.available) {
      btnLin.classList.remove('hidden');
      btnLin.href = '/api/releases/download/client-linux';
    } else {
      btnLin.classList.add('hidden');
    }

    var ch = el('changelog-box');
    if (m.changelog && m.changelog.trim()) {
      ch.textContent = 'Novidades desta versão:\\n' + m.changelog.trim();
      ch.classList.remove('hidden');
    } else {
      ch.classList.add('hidden');
    }

    renderVersionHistory(m);

    el('pub-version').placeholder = m.version || '2.9.1';
    el('pub-min-version').placeholder = m.minVersion || m.version || '2.9.1';
  }

  function renderProtected(m) {
    var grid = el('protected-assets-grid');
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    ['server-win', 'server-linux', 'admin-win'].forEach(function(key) {
      var a = (m.assets && m.assets[key]) || { key: key, label: key, available: false };
      var box = document.createElement('div');
      box.className = 'asset-box';

      var top = document.createElement('div');
      var title = document.createElement('div');
      title.className = 'asset-title';
      title.textContent = a.label || key;
      var meta = document.createElement('div');
      meta.className = 'asset-meta';
      meta.style.marginTop = '6px';
      meta.textContent = a.available
        ? (a.filename + ' • ' + fmtBytes(a.size) + (a.sha256 ? '\\nSHA-256: ' + a.sha256.slice(0, 20) + '...' : ''))
        : 'Ainda não publicado nesta instância';
      top.appendChild(title);
      top.appendChild(meta);

      var act = document.createElement('a');
      act.className = 'btn';
      act.textContent = a.available ? 'Baixar ' + (a.platform === 'linux' ? '.tar.gz' : 'Instalador .exe') : 'Indisponível';
      if (a.available) {
        act.href = '/api/releases/download/' + key + '?token=' + encodeURIComponent(token);
      } else {
        act.style.pointerEvents = 'none';
        act.style.opacity = '0.45';
      }

      box.appendChild(top);
      box.appendChild(act);
      grid.appendChild(box);
    });

    var origin = window.location.origin;
    var tlsk = origin.indexOf('https://') === 0 ? '' : '';
    el('linux-oneliner-text').textContent = 'curl -fsSL "' + origin + '/downloads/install-linux.sh?token=' + token + '" | sudo bash';

    var list = el('upload-list');
    while (list.firstChild) list.removeChild(list.firstChild);
    var keys = [
      { key: 'client-win', label: 'Client Windows (.exe)' },
      { key: 'admin-win', label: 'Admin Windows (.exe)' },
      { key: 'server-win', label: 'Server Windows (.exe)' },
      { key: 'client-linux', label: 'Client Linux (.tar.gz)' },
      { key: 'server-linux', label: 'Server Linux (.tar.gz)' }
    ];
    keys.forEach(function(item) {
      var row = document.createElement('div');
      row.className = 'upload-row';

      var lbl = document.createElement('div');
      lbl.textContent = item.label;
      lbl.style.fontWeight = '600';

      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = item.key.endsWith('-win') ? '.exe' : '.tar.gz,.gz';

      var barWrap = document.createElement('div');
      var prog = document.createElement('div');
      prog.className = 'prog';
      var fill = document.createElement('div');
      prog.appendChild(fill);
      var st = document.createElement('div');
      st.style.fontSize = '11px';
      st.style.color = '#9aa3b0';
      st.textContent = uploadState[item.key] ? 'Enviado (' + uploadState[item.key] + ')' : 'Opcional';
      barWrap.appendChild(st);
      barWrap.appendChild(prog);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = 'Enviar';
      btn.onclick = function() {
        var file = inp.files && inp.files[0];
        if (!file) { st.textContent = 'Selecione um arquivo'; return; }
        btn.disabled = true;
        st.textContent = 'Enviando 0%...';
        var xhr = new XMLHttpRequest();
        xhr.open('PUT', '/api/releases/upload/' + item.key);
        xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.setRequestHeader('X-Filename', file.name);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = function(ev) {
          if (ev.lengthComputable) {
            var pct = Math.round((ev.loaded / ev.total) * 100);
            fill.style.width = pct + '%';
            st.textContent = 'Enviando ' + pct + '%';
          }
        };
        xhr.onload = function() {
          btn.disabled = false;
          try {
            var res = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300 && res.ok) {
              fill.style.width = '100%';
              uploadState[item.key] = res.filename;
              st.textContent = 'OK: ' + res.filename;
              st.style.color = '#34d399';
            } else {
              st.textContent = res.error || ('Erro HTTP ' + xhr.status);
              st.style.color = '#f87171';
            }
          } catch {
            st.textContent = 'Erro na resposta';
            st.style.color = '#f87171';
          }
        };
        xhr.onerror = function() {
          btn.disabled = false;
          st.textContent = 'Falha de rede no envio';
          st.style.color = '#f87171';
        };
        xhr.send(file);
      };

      row.appendChild(lbl);
      row.appendChild(inp);
      row.appendChild(barWrap);
      row.appendChild(btn);
      list.appendChild(row);
    });
  }

  function showUnlocked(show) {
    el('unlock-panel').classList.toggle('hidden', show);
    el('unlocked-panel').classList.toggle('hidden', !show);
    if (show && currentManifest) renderProtected(currentManifest);
  }

  function loadManifest() {
    var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
    return fetch('/api/releases/manifest.json', { headers: headers, cache: 'no-store' })
      .then(function(r) { return r.json(); })
      .then(function(m) {
        renderPublic(m);
        if (token && m.authorized) {
          showUnlocked(true);
        } else if (token && m.authorized === false) {
          token = '';
          sessionStorage.removeItem(TOKEN_KEY);
          showUnlocked(false);
        }
      })
      .catch(function() {});
  }

  el('btn-unlock').onclick = function() {
    var pwd = el('portal-password').value || '';
    if (!pwd) return;
    el('unlock-error').classList.add('hidden');
    fetch('/api/releases/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pwd })
    })
      .then(function(r) { return r.json().then(function(d) { return { status: r.status, data: d }; }); })
      .then(function(res) {
        if (res.status === 200 && res.data.ok && res.data.token) {
          token = res.data.token;
          sessionStorage.setItem(TOKEN_KEY, token);
          el('portal-password').value = '';
          loadManifest();
        } else {
          setStatus('unlock-error', (res.data && res.data.error) || 'Senha inválida.', true);
        }
      })
      .catch(function() {
        setStatus('unlock-error', 'Falha de comunicação com o servidor.', true);
      });
  };

  el('portal-password').addEventListener('keydown', function(e) {
    if (e.key === 'Enter') el('btn-unlock').click();
  });

  el('btn-lock').onclick = function() {
    token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    showUnlocked(false);
  };

  el('btn-copy-linux').onclick = function() {
    var txt = el('linux-oneliner-text').textContent || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt);
    }
    el('btn-copy-linux').textContent = 'Copiado!';
    setTimeout(function() { el('btn-copy-linux').textContent = 'Copiar Comando Linux'; }, 1600);
  };

  el('btn-publish').onclick = function() {
    var version = (el('pub-version').value || el('pub-version').placeholder || '').trim();
    var minVersion = (el('pub-min-version').value || version).trim();
    var countdownSec = Number(el('pub-countdown').value || 30);
    var mandatory = Boolean(el('pub-mandatory').checked);
    var keepExisting = Boolean(el('pub-keep-existing').checked);
    var rolloutPercent = Number((el('pub-rollout') && el('pub-rollout').value) || 100);
    var changelog = el('pub-changelog').value || '';
    fetch('/api/releases/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({ version: version, minVersion: minVersion, mandatory: mandatory, countdownSec: countdownSec, rolloutPercent: rolloutPercent, changelog: changelog, keepExistingAssets: keepExisting })
    })
      .then(function(r) { return r.json().then(function(d) { return { status: r.status, data: d }; }); })
      .then(function(res) {
        if (res.status === 200 && res.data.ok) {
          uploadState = {};
          setStatus('publish-status', 'Versão ' + res.data.manifest.version + ' publicada! Estações conectadas já foram notificadas.', false);
          loadManifest();
        } else {
          setStatus('publish-status', (res.data && res.data.error) || 'Erro ao publicar versão.', true);
        }
      })
      .catch(function() {
        setStatus('publish-status', 'Falha de rede ao publicar.', true);
      });
  };

  loadManifest();
})();
</script>
</body>
</html>`;
}

function registerReleaseRoutes(app, deps) {
  const {
    dataDir,
    getConfig,
    verifyPortalPassword,
    broadcastEvent,
    addTaskLog,
    onPublished,
    getRepoDisabledInfo = null,
    isOperatorPrivileged = null,
    appVersion = '3.2.0'
  } = deps;
  const releasesDir = getReleasesDir(dataDir);
  const stagingDir = path.join(releasesDir, '.staging');
  const pendingFile = path.join(stagingDir, 'pending.json');

  ensureReleasesSeeded(releasesDir, appVersion);

  const sessions = new Map(); // token -> expiresAtMs
  const failuresByIp = new Map(); // ip -> { count, resetAt }

  function checkRepoDisabled(req, res, isHtml = false) {
    const info = typeof getRepoDisabledInfo === 'function' ? getRepoDisabledInfo() : null;
    if (!info || !info.disabled) return false;
    const primaryBase = String(info.primaryServerUrl || '').trim().replace(/\/+$/, '');
    const targetDl = primaryBase ? `${primaryBase}/downloads` : '';
    if (primaryBase) {
      res.setHeader('X-ParksNM-Primary-Server', primaryBase);
    }
    if (isHtml) {
      if (targetDl) {
        res.redirect(302, targetDl);
        return true;
      }
      res.status(503).setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        '<!doctype html><html lang="pt-BR"><body style="background:#101215;color:#eee;font-family:sans-serif;padding:40px;text-align:center"><h2>Repositório Admin em Standby</h2><p>Um ParksNM Server central está ativo na rede; acesse /downloads diretamente no Servidor.</p></body></html>'
      );
      return true;
    }
    res.status(503).json({
      ok: false,
      disabledByPrimaryServer: true,
      primaryServerUrl: primaryBase || null,
      redirectUrl: targetDl || null,
      error: 'Repositório do Admin desativado enquanto o ParksNM Server está ativo na rede.'
    });
    return true;
  }

  function pruneSessions() {
    const now = Date.now();
    for (const [tok, exp] of sessions.entries()) {
      if (exp <= now) sessions.delete(tok);
    }
  }

  function extractToken(req) {
    const authHeader = String(req.headers.authorization || '');
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    const headerTok = String(req.headers['x-release-token'] || '').trim();
    if (headerTok) return headerTok;
    const queryTok = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    return queryTok;
  }

  function isAuthorized(req) {
    pruneSessions();
    const tok = extractToken(req);
    if (tok && sessions.has(tok)) {
      const exp = sessions.get(tok);
      if (exp > Date.now()) return true;
      sessions.delete(tok);
    }

    const clusterTok = String(req.headers['x-parksnm-cluster-token'] || '').trim();
    const expectedClusterTok = String(getConfig()?.releaseRepo?.clusterUpdateToken || '').trim();
    if (clusterTok && expectedClusterTok && clusterTok.length === expectedClusterTok.length) {
      try {
        if (crypto.timingSafeEqual(Buffer.from(clusterTok, 'utf8'), Buffer.from(expectedClusterTok, 'utf8'))) {
          return true;
        }
      } catch {}
    }
    if (typeof isOperatorPrivileged === 'function') {
      try {
        if (isOperatorPrivileged(req)) return true;
      } catch {}
    }
    return false;
  }

  app.get(['/downloads', '/downloads/'], (req, res) => {
    if (checkRepoDisabled(req, res, true)) return;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buildDownloadsPortalHtml(appVersion));
  });

  app.post('/api/releases/unlock', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    const ip = String(req.socket?.remoteAddress || req.ip || 'unknown');
    const now = Date.now();
    let tracker = failuresByIp.get(ip);
    if (tracker && tracker.resetAt <= now) {
      failuresByIp.delete(ip);
      tracker = null;
    }
    if (tracker && tracker.count >= MAX_AUTH_FAILURES) {
      return res.status(429).json({
        ok: false,
        error: 'Muitas tentativas incorretas. Aguarde alguns minutos e tente novamente.'
      });
    }

    const pwd = String(req.body?.password || '');
    const cfg = getConfig();
    if (!verifyPortalPassword(pwd, cfg?.releaseRepo)) {
      const cur = tracker || { count: 0, resetAt: now + AUTH_WINDOW_MS };
      cur.count += 1;
      failuresByIp.set(ip, cur);
      return res.status(401).json({ ok: false, error: 'Senha inválida.' });
    }

    failuresByIp.delete(ip);
    pruneSessions();
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = now + SESSION_TTL_MS;
    sessions.set(token, expiresAt);
    res.json({ ok: true, token, expiresAt: new Date(expiresAt).toISOString() });
  });

  app.get('/api/releases/manifest.json', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    const manifest = getCurrentManifest(dataDir, appVersion);
    const hasPresentedToken = Boolean(extractToken(req) || req.headers['x-parksnm-cluster-token'] || req.headers['x-parksnm-session']);
    const authorized = isAuthorized(req);
    const rawHost = String(req.get('host') || '').trim();
    const proto = req.protocol === 'https' || req.secure ? 'https' : 'http';
    const authoritativeRepoUrl = rawHost ? `${proto}://${rawHost}` : null;
    res.setHeader('Cache-Control', 'no-store');
    if (!authorized) {
      const publicAssets = {};
      for (const [k, v] of Object.entries(manifest.assets || {})) {
        if (v && v.public) {
          publicAssets[k] = v;
        }
      }
      return res.json({
        ok: true,
        ...(authoritativeRepoUrl ? { authoritativeRepoUrl } : {}),
        version: manifest.version,
        minVersion: manifest.minVersion,
        mandatory: manifest.mandatory,
        countdownSec: manifest.countdownSec,
        rolloutPercent: manifest.rolloutPercent,
        publishedAt: manifest.publishedAt,
        changelog: manifest.changelog,
        publicKeyFingerprint: manifest.publicKeyFingerprint || null,
        assets: publicAssets,
        ...(hasPresentedToken ? { authorized: false } : {})
      });
    }
    res.json({
      ok: true,
      role: typeof getRepoDisabledInfo === 'function' && getRepoDisabledInfo()?.role ? getRepoDisabledInfo().role : undefined,
      ...(authoritativeRepoUrl ? { authoritativeRepoUrl } : {}),
      ...manifest,
      ...(hasPresentedToken ? { authorized: true } : {})
    });
  });

  app.get('/api/releases/download/:assetKey', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    const assetKey = String(req.params.assetKey || '');
    if (!Object.prototype.hasOwnProperty.call(ASSET_CATALOG, assetKey)) {
      return res.status(404).json({ ok: false, error: 'Pacote desconhecido.' });
    }
    const meta = ASSET_CATALOG[assetKey];
    if (!meta.public && !isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Senha necessária para baixar esta edição.' });
    }

    const manifest = getCurrentManifest(dataDir, appVersion);
    const reqVersion = String(req.query?.version || '').trim().replace(/^v/i, '');
    let asset = manifest.assets[assetKey];
    let targetVer = manifest.version;
    if (reqVersion && reqVersion !== manifest.version) {
      const histHit = (manifest.history || []).find((h) => h.version === reqVersion);
      const histAsset = histHit?.assets?.[assetKey];
      const metaExt = ASSET_CATALOG[assetKey].ext;
      const expectedName = histAsset?.filename
        ? sanitizeAssetFilename(histAsset.filename, metaExt)
        : assetKey === 'client-win'
          ? `ParksNM-Client-Setup-${reqVersion}.exe`
          : assetKey === 'admin-win'
            ? `ParksNM-Admin-Setup-${reqVersion}.exe`
            : assetKey === 'server-win'
              ? `ParksNM-Server-Setup-${reqVersion}.exe`
              : assetKey === 'client-linux'
                ? `parksnm-client-linux-${reqVersion}.tar.gz`
                : `parksnm-server-linux-${reqVersion}.tar.gz`;
      const archivedPath = resolveAssetFileOnDisk(releasesDir, expectedName, reqVersion);
      if (archivedPath && fs.existsSync(archivedPath)) {
        asset = {
          ...ASSET_CATALOG[assetKey],
          key: assetKey,
          filename: expectedName,
          available: true
        };
        targetVer = reqVersion;
      }
    }
    if (!asset || !asset.available || !asset.filename) {
      return res.status(404).json({ ok: false, error: 'Arquivo não publicado neste repositório.' });
    }
    const fullPath = resolveAssetFileOnDisk(releasesDir, asset.filename, targetVer);
    if (!fullPath || !fs.existsSync(fullPath)) {
      return res.status(404).json({ ok: false, error: 'Arquivo indisponível no disco.' });
    }

    const stat = fs.statSync(fullPath);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${asset.filename}"`);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('X-Content-SHA256', asset.sha256 || '');
    res.setHeader('Cache-Control', 'no-store');

    const stream = fs.createReadStream(fullPath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  });

  app.put('/api/releases/upload/:assetKey', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    if (!isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Autenticação necessária para enviar pacotes.' });
    }
    const assetKey = String(req.params.assetKey || '');
    if (!Object.prototype.hasOwnProperty.call(ASSET_CATALOG, assetKey)) {
      return res.status(404).json({ ok: false, error: 'Pacote desconhecido.' });
    }
    const meta = ASSET_CATALOG[assetKey];
    const safeName =
      sanitizeAssetFilename(req.headers['x-filename'], meta.ext) ||
      `staged-${assetKey}-${Date.now()}${meta.ext}`;

    fs.mkdirSync(stagingDir, { recursive: true });
    const tmpFile = path.join(stagingDir, `part-${crypto.randomBytes(6).toString('hex')}.tmp`);
    const finalStagePath = resolveInsideDir(stagingDir, safeName);
    if (!finalStagePath) {
      return res.status(400).json({ ok: false, error: 'Nome de arquivo inválido.' });
    }

    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(tmpFile);
    let totalBytes = 0;
    let aborted = false;

    const cleanupTmp = () => {
      try { out.destroy(); } catch {}
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
    };

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_UPLOAD_BYTES) {
        aborted = true;
        cleanupTmp();
        res.status(413).json({ ok: false, error: 'Arquivo excede o limite máximo de 250 MB.' });
        req.destroy();
        return;
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('aborted', () => {
      aborted = true;
      cleanupTmp();
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTmp();
      if (!res.headersSent) res.status(500).json({ ok: false, error: 'Erro ao receber upload.' });
    });

    req.on('end', () => {
      if (aborted) return;
      out.end(() => {
        if (totalBytes <= 0) {
          cleanupTmp();
          return res.status(400).json({ ok: false, error: 'Arquivo vazio.' });
        }
        try {
          fs.renameSync(tmpFile, finalStagePath);
          const sha256 = hash.digest('hex');
          const sigB64 = String(req.headers['x-signature'] || '').trim();
          const sigAlg = String(req.headers['x-sig-alg'] || (sigB64 ? 'ed25519' : '')).trim().toLowerCase();
          const sigCheck = sigB64
            ? verifyAssetSignature({
                assetKey,
                version: String(req.headers['x-asset-version'] || appVersion),
                filename: safeName,
                size: totalBytes,
                sha256,
                signature: sigB64,
                sigAlg: sigAlg || 'ed25519'
              })
            : { valid: false };
          const pending = readJsonSafe(pendingFile) || { assets: {} };
          if (!pending.assets || typeof pending.assets !== 'object') pending.assets = {};
          pending.assets[assetKey] = {
            filename: safeName,
            size: totalBytes,
            sha256,
            sigAlg: sigB64 ? sigAlg || 'ed25519' : null,
            signature: sigB64 || null,
            signed: Boolean(sigCheck.valid),
            uploadedAt: new Date().toISOString()
          };
          writeJsonAtomic(pendingFile, pending);
          res.json({ ok: true, assetKey, filename: safeName, size: totalBytes, sha256, signed: Boolean(sigCheck.valid), sigAlg: sigB64 ? sigAlg : null });
        } catch (err) {
          cleanupTmp();
          res.status(500).json({ ok: false, error: err?.message || 'Falha ao gravar arquivo enviado.' });
        }
      });
    });
  });

  app.post('/api/releases/publish', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    if (!isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Autenticação necessária para publicar.' });
    }
    const body = req.body || {};
    const version = String(body.version || '').trim().replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
      return res.status(400).json({ ok: false, error: 'Informe uma versão semver válida (ex: 2.7.1).' });
    }
    const minVersion = String(body.minVersion || version).trim().replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(minVersion)) {
      return res.status(400).json({ ok: false, error: 'Versão mínima inválida.' });
    }

    const mandatory = body.mandatory !== undefined ? Boolean(body.mandatory) : true;
    const countdownSec = Math.max(5, Math.min(300, Number(body.countdownSec) || 30));
    const rawRollout = Number(body.rolloutPercent);
    const rolloutPercent = Number.isFinite(rawRollout) && rawRollout >= 1 && rawRollout <= 100 ? Math.round(rawRollout) : 100;
    const buildId = typeof body.buildId === 'string' ? body.buildId.trim().slice(0, 64) : '';
    const changelog = typeof body.changelog === 'string' ? body.changelog.trim() : '';
    const keepExistingAssets = body.keepExistingAssets !== false;
    const allowSameVersionForce = Boolean(body.allowSameVersionForce);

    const current = readJsonSafe(path.join(releasesDir, 'manifest.json')) || { assets: {} };
    const pending = readJsonSafe(pendingFile) || { assets: {} };
    const stagedEntries = pending.assets && typeof pending.assets === 'object' ? pending.assets : {};
    const hasStaged = Object.keys(stagedEntries).length > 0;

    for (const [key, entry] of Object.entries(stagedEntries)) {
      if (!entry?.filename) continue;
      const verMatch = String(entry.filename).match(/-(?:Setup|linux)-(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)\.(?:exe|tar\.gz)$/i);
      if (verMatch && verMatch[1] !== version) {
        return res.status(400).json({
          ok: false,
          error: `Arquivo staged "${entry.filename}" (${key}) possui versão ${verMatch[1]} divergente da versão publicada ${version}.`
        });
      }
    }

    // Bloqueia republicação silenciosa com mesma versão e binários/buildId distintos (estações ignorariam sem bump)
    if (!allowSameVersionForce && current.version && String(current.version).trim() === version) {
      let hashDiverged = false;
      for (const [key, entry] of Object.entries(stagedEntries)) {
        const curSha = String(current.assets?.[key]?.sha256 || '').toLowerCase();
        const newSha = String(entry?.sha256 || '').toLowerCase();
        if (curSha && newSha && curSha !== newSha) {
          hashDiverged = true;
          break;
        }
      }
      const buildIdDiverged = Boolean(buildId && current.buildId && buildId !== current.buildId);
      if (hashDiverged || buildIdDiverged) {
        return res.status(409).json({
          ok: false,
          code: 'VERSION_BUMP_REQUIRED',
          error: `A versão ${version} já está publicada com artefatos/buildId diferentes. Incremente VERSION (ex.: nova patch) antes de publicar para garantir entrega às estações.`
        });
      }
    }

    // Arquiva binários da versão anterior para permitir rollback 1-clique
    if (current.version && current.assets && typeof current.assets === 'object') {
      try {
        const archDir = path.join(releasesDir, 'archive', String(current.version).replace(/[^A-Za-z0-9._-]/g, ''));
        fs.mkdirSync(archDir, { recursive: true });
        for (const [, prevEntry] of Object.entries(current.assets)) {
          if (!prevEntry?.filename) continue;
          const prevSrc = resolveInsideDir(releasesDir, prevEntry.filename);
          const prevDst = resolveInsideDir(archDir, prevEntry.filename);
          if (prevSrc && prevDst && fs.existsSync(prevSrc) && !fs.existsSync(prevDst)) {
            fs.copyFileSync(prevSrc, prevDst);
          }
        }
      } catch {}
    }

    const nextAssets = {};
    if (keepExistingAssets || !hasStaged) {
      for (const [k, v] of Object.entries(current.assets || {})) {
        if (Object.prototype.hasOwnProperty.call(ASSET_CATALOG, k) && v && v.filename) {
          nextAssets[k] = v;
        }
      }
    }

    for (const [key, entry] of Object.entries(stagedEntries)) {
      if (!Object.prototype.hasOwnProperty.call(ASSET_CATALOG, key) || !entry?.filename) continue;
      const src = resolveInsideDir(stagingDir, entry.filename);
      const dst = resolveInsideDir(releasesDir, entry.filename);
      if (src && dst && fs.existsSync(src)) {
        fs.renameSync(src, dst);
        const fSize = Number(entry.size || fs.statSync(dst).size);
        const fSha = String(entry.sha256 || '').trim().toLowerCase();
        const fSig = typeof entry.signature === 'string' ? entry.signature.trim() : '';
        const fAlg = typeof entry.sigAlg === 'string' ? entry.sigAlg.trim() : fSig ? 'ed25519' : '';
        const sigVerify = fSig
          ? verifyAssetFile({
              filePath: dst,
              assetKey: key,
              version,
              filename: entry.filename,
              expectedSha256: fSha,
              signature: fSig,
              sigAlg: fAlg || 'ed25519'
            })
          : { valid: false };
        nextAssets[key] = {
          filename: entry.filename,
          size: fSize,
          sha256: fSha,
          sigAlg: sigVerify.valid ? fAlg || 'ed25519' : fAlg || null,
          signature: fSig || null,
          signed: Boolean(sigVerify.valid)
        };
      }
    }

    if (fs.existsSync(pendingFile)) {
      try { fs.unlinkSync(pendingFile); } catch {}
    }

    const publishedAt = new Date().toISOString();
    const effectiveBuildId =
      buildId ||
      `${publishedAt.replace(/[-:.]/g, '').slice(0, 15)}Z-${crypto
        .createHash('sha256')
        .update(JSON.stringify(nextAssets))
        .digest('hex')
        .slice(0, 8)}`;
    const rawManifest = {
      version,
      buildId: effectiveBuildId,
      minVersion,
      mandatory,
      countdownSec,
      rolloutPercent,
      pinnedVersion: null,
      stationPins: current.stationPins && typeof current.stationPins === 'object' ? current.stationPins : {},
      publishedAt,
      changelog,
      assets: nextAssets,
      history: buildVersionHistory(current, {
        version,
        buildId: effectiveBuildId,
        mandatory,
        publishedAt,
        changelog,
        assets: nextAssets
      })
    };
    writeJsonAtomic(path.join(releasesDir, 'manifest.json'), rawManifest);

    const published = getCurrentManifest(dataDir, appVersion);
    addTaskLog?.('ok', 'ParksNM', 'Repositório', `Versão ${version} publicada (${mandatory ? 'obrigatória' : 'opcional'}, rollout=${rolloutPercent}%)`);
    onPublished?.(req, published);
    broadcastEvent?.({ type: 'release-update-available', manifest: published });

    res.json({ ok: true, manifest: published });
  });

  app.post('/api/releases/rollout', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    if (!isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Autenticação necessária.' });
    }
    const pct = Math.max(1, Math.min(100, Math.round(Number(req.body?.rolloutPercent) || 100)));
    const current = readJsonSafe(path.join(releasesDir, 'manifest.json'));
    if (!current || !current.version) {
      return res.status(404).json({ ok: false, error: 'Nenhum manifesto publicado.' });
    }
    current.rolloutPercent = pct;
    writeJsonAtomic(path.join(releasesDir, 'manifest.json'), current);
    const updated = getCurrentManifest(dataDir, appVersion);
    addTaskLog?.('ok', 'ParksNM', 'Repositório', `Rollout canário ajustado para ${pct}% na versão ${updated.version}`);
    broadcastEvent?.({ type: 'release-update-available', manifest: updated });
    res.json({ ok: true, version: updated.version, manifest: updated });
  });

  app.post('/api/releases/rollback', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    if (!isAuthorized(req)) {
      return res.status(401).json({ ok: false, error: 'Autenticação necessária para rollback.' });
    }
    const targetVersion = String(req.body?.targetVersion || req.body?.version || '').trim().replace(/^v/i, '');
    const stationId = String(req.body?.stationId || '').trim().slice(0, 80);
    const current = readJsonSafe(path.join(releasesDir, 'manifest.json')) || {};

    if (stationId) {
      current.stationPins = current.stationPins && typeof current.stationPins === 'object' ? current.stationPins : {};
      if (!targetVersion) {
        delete current.stationPins[stationId];
      } else {
        current.stationPins[stationId] = targetVersion;
      }
      writeJsonAtomic(path.join(releasesDir, 'manifest.json'), current);
      const updated = getCurrentManifest(dataDir, appVersion);
      broadcastEvent?.({ type: 'release-update-available', manifest: updated });
      return res.json({ ok: true, manifest: updated });
    }

    if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(targetVersion)) {
      return res.status(400).json({ ok: false, error: 'Informe uma versão alvo válida para rollback.' });
    }

    const hist = Array.isArray(current.history) ? current.history : [];
    const histEntry = hist.find((h) => String(h?.version || '') === targetVersion);
    const restoredAssets = {};
    for (const [key, meta] of Object.entries(ASSET_CATALOG)) {
      const candidateName = histEntry?.assets?.[key]?.filename
        ? sanitizeAssetFilename(histEntry.assets[key].filename, meta.ext)
        : key === 'client-win'
          ? `ParksNM-Client-Setup-${targetVersion}.exe`
          : key === 'admin-win'
            ? `ParksNM-Admin-Setup-${targetVersion}.exe`
            : key === 'server-win'
              ? `ParksNM-Server-Setup-${targetVersion}.exe`
              : key === 'client-linux'
                ? `parksnm-client-linux-${targetVersion}.tar.gz`
                : `parksnm-server-linux-${targetVersion}.tar.gz`;
      const found = resolveAssetFileOnDisk(releasesDir, candidateName, targetVersion);
      if (found && fs.existsSync(found)) {
        const directDst = resolveInsideDir(releasesDir, candidateName);
        if (directDst && found !== directDst && !fs.existsSync(directDst)) {
          try { fs.copyFileSync(found, directDst); } catch {}
        }
        const sha =
          histEntry?.assets?.[key]?.sha256 ||
          crypto.createHash('sha256').update(fs.readFileSync(found)).digest('hex');
        restoredAssets[key] = {
          filename: candidateName,
          size: fs.statSync(found).size,
          sha256: sha,
          sigAlg: histEntry?.assets?.[key]?.sigAlg || null,
          signature: histEntry?.assets?.[key]?.signature || null,
          signed: Boolean(
            histEntry?.assets?.[key]?.signature &&
              verifyAssetSignature({
                assetKey: key,
                version: targetVersion,
                filename: candidateName,
                size: fs.statSync(found).size,
                sha256: sha,
                signature: histEntry.assets[key].signature,
                sigAlg: histEntry.assets[key].sigAlg || 'ed25519'
              }).valid
          )
        };
      }
    }

    if (Object.keys(restoredAssets).length === 0) {
      return res.status(404).json({
        ok: false,
        error: `Artefatos binários da versão ${targetVersion} não estão disponíveis no repositório/arquivo para restauração.`
      });
    }

    const nowIso = new Date().toISOString();
    const rbManifest = {
      version: targetVersion,
      buildId: histEntry?.buildId || `rollback-${targetVersion}`,
      minVersion: targetVersion,
      mandatory: true,
      countdownSec: 30,
      rolloutPercent: 100,
      pinnedVersion: targetVersion,
      stationPins: current.stationPins || {},
      publishedAt: nowIso,
      changelog: histEntry?.changelog || `Rollback ativado para ParksNM v${targetVersion}.`,
      assets: restoredAssets,
      history: buildVersionHistory(current, {
        version: targetVersion,
        buildId: histEntry?.buildId || `rollback-${targetVersion}`,
        mandatory: true,
        publishedAt: nowIso,
        changelog: histEntry?.changelog || `Rollback ativado para ParksNM v${targetVersion}.`,
        assets: restoredAssets
      })
    };
    writeJsonAtomic(path.join(releasesDir, 'manifest.json'), rbManifest);
    const updated = getCurrentManifest(dataDir, appVersion);
    addTaskLog?.('warn', 'ParksNM', 'Repositório', `Rollback executado para versão ${targetVersion}`);
    onPublished?.(req, updated);
    broadcastEvent?.({ type: 'release-update-available', manifest: updated });
    res.json({ ok: true, version: updated.version, manifest: updated });
  });

  app.get('/downloads/install-linux.sh', (req, res) => {
    if (checkRepoDisabled(req, res, false)) return;
    if (!isAuthorized(req)) {
      return res
        .status(401)
        .type('text/plain')
        .send(
          'echo "Erro (401): token invalido, ausente ou expirado. Desbloqueie a Area Tecnica no Portal Web (/downloads) para copiar o comando com ?token=<TOKEN> (valido por 2h) ou informe X-ParksNM-Cluster-Token."; exit 1\n'
        );
    }
    const manifest = getCurrentManifest(dataDir, appVersion);
    const srvLinux = manifest.assets['server-linux'];
    if (!srvLinux || !srvLinux.available) {
      return res.status(404).type('text/plain').send('echo "Erro: pacote server-linux nao disponivel no repositorio."; exit 1\n');
    }
    const rawHost = String(req.get('host') || '127.0.0.1:18200').replace(/[^A-Za-z0-9.:\[\]-]/g, '');
    const proto = req.protocol === 'https' || req.secure ? 'https' : 'http';
    const baseUrl = `${proto}://${rawHost}`;
    const tok = extractToken(req);
    const clusterTok = String(req.headers['x-parksnm-cluster-token'] || '').trim();
    const expectedSha = String(srvLinux.sha256 || '').replace(/[^a-f0-9]/gi, '');
    const expectedSig = String(srvLinux.signature || '').replace(/[^A-Za-z0-9+/=]/g, '');
    const expectedSize = Number(srvLinux.size || 0);
    const targetVer = String(manifest.version || appVersion).replace(/[^A-Za-z0-9._-]/g, '');
    const pubPem = getEmbeddedPublicKeyPem();

    const script = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '',
      `REPO_URL="${baseUrl}"`,
      `RELEASE_TOKEN="${tok}"`,
      `CLUSTER_TOKEN="${clusterTok}"`,
      `TARGET_VERSION="${targetVer}"`,
      `EXPECTED_FILENAME="${String(srvLinux.filename || '').replace(/[^A-Za-z0-9._-]/g, '')}"`,
      `EXPECTED_SIZE="${expectedSize}"`,
      `EXPECTED_SHA="${expectedSha}"`,
      `EXPECTED_SIG="${expectedSig}"`,
      'WORK_DIR="$(mktemp -d /tmp/parksnm-linux-XXXXXX)"',
      'cleanup() { rm -rf "$WORK_DIR"; }',
      'trap cleanup EXIT',
      '',
      'HDR_FILE="$WORK_DIR/curl.headers"',
      'umask 077',
      'if [ -n "$RELEASE_TOKEN" ]; then',
      '  printf "X-Release-Token: %s\\n" "$RELEASE_TOKEN" > "$HDR_FILE"',
      'elif [ -n "$CLUSTER_TOKEN" ]; then',
      '  printf "X-ParksNM-Cluster-Token: %s\\n" "$CLUSTER_TOKEN" > "$HDR_FILE"',
      'else',
      '  : > "$HDR_FILE"',
      'fi',
      'chmod 600 "$HDR_FILE"',
      '',
      'echo "[ParksNM] Baixando pacote ParksNM Server do repositorio..."',
      'PKG="$WORK_DIR/parksnm-server-linux.tar.gz"',
      'curl -fsSL -H "@$HDR_FILE" "$REPO_URL/api/releases/download/server-linux" -o "$PKG"',
      '',
      'if [ -n "$EXPECTED_SHA" ] && command -v sha256sum >/dev/null 2>&1; then',
      '  ACTUAL_SHA="$(sha256sum "$PKG" | awk \'{print $1}\')"',
      '  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then',
      '    echo "[ERRO] SHA-256 divergente! Esperado=$EXPECTED_SHA Atual=$ACTUAL_SHA"',
      '    exit 1',
      '  fi',
      '  echo "[ParksNM] Integridade SHA-256 confirmada."',
      'fi',
      '',
      'if [ -z "$EXPECTED_SIG" ]; then',
      '  echo "[ERRO] Assinatura Ed25519 ausente no manifesto! Instalacao abortada."',
      '  exit 1',
      'fi',
      'NODE_BIN=""',
      'for c in /opt/parksnm-server/node/bin/node /usr/local/bin/node /usr/bin/node "$(command -v node 2>/dev/null || true)"; do',
      '  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi',
      'done',
      'if [ -z "$NODE_BIN" ]; then',
      '  echo "[ERRO] Node.js >= 22.13 (recomendado Node 24 LTS) necessario para verificar assinatura Ed25519 antes de instalar."',
      '  exit 1',
      'fi',
      'PUB_PEM_FILE="$WORK_DIR/release-pub.pem"',
      `cat > "$PUB_PEM_FILE" <<'PUBEOF'\n${pubPem.trim()}\nPUBEOF`,
      '"$NODE_BIN" - "$PKG" "$PUB_PEM_FILE" "server-linux" "$TARGET_VERSION" "$EXPECTED_FILENAME" "$EXPECTED_SIZE" "$EXPECTED_SHA" "$EXPECTED_SIG" <<\'VERIF\'',
      'const fs = require("fs");',
      'const crypto = require("crypto");',
      'const [pkg, pubPath, assetKey, ver, fname, szStr, shaHex, sigB64] = process.argv.slice(2);',
      'const buf = fs.readFileSync(pkg);',
      'const actualSha = crypto.createHash("sha256").update(buf).digest("hex").toLowerCase();',
      'if (shaHex && actualSha !== shaHex.toLowerCase()) { console.error("SHA mismatch"); process.exit(1); }',
      'if (Number(szStr) > 0 && buf.length !== Number(szStr)) { console.error("Size mismatch"); process.exit(1); }',
      'const msg = Buffer.from(`parksnm-release-v1\\n${assetKey}\\n${ver}\\n${fname}\\n${buf.length}\\n${actualSha}\\n`, "utf8");',
      'const ok = crypto.verify(null, msg, crypto.createPublicKey(fs.readFileSync(pubPath, "utf8")), Buffer.from(sigB64, "base64"));',
      'if (!ok) { console.error("[ERRO] Assinatura Ed25519 invalida!"); process.exit(1); }',
      'VERIF',
      'echo "[ParksNM] Assinatura Ed25519 verificada com sucesso."',
      '',
      'tar -xzf "$PKG" -C "$WORK_DIR"',
      'INSTALL_SCRIPT="$(find "$WORK_DIR" -maxdepth 2 -name install-systemd.sh | head -n 1)"',
      'if [ -z "$INSTALL_SCRIPT" ]; then',
      '  echo "[ERRO] install-systemd.sh nao encontrado no pacote."',
      '  exit 1',
      'fi',
      '',
      'chmod +x "$INSTALL_SCRIPT"',
      'cd "$(dirname "$INSTALL_SCRIPT")"',
      'bash ./install-systemd.sh',
      ''
    ].join('\n');

    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(script);
  });
}

module.exports = {
  ASSET_CATALOG,
  compareSemver,
  getReleasesDir,
  ensureReleasesSeeded,
  getCurrentManifest,
  registerReleaseRoutes
};
