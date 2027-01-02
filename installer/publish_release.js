#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VERSION_FILE = path.join(ROOT, 'VERSION');

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--upload-only') {
      flags.uploadOnly = true;
    } else if (a === '--url' && argv[i + 1]) {
      flags.url = argv[++i];
    } else if (a === '--version' && argv[i + 1]) {
      flags.version = argv[++i];
    } else if (a === '--rollout' && argv[i + 1]) {
      flags.rollout = Number(argv[++i]);
    } else if (a === '--token' && argv[i + 1]) {
      flags.token = argv[++i];
    }
  }
  return flags;
}

function readLocalClusterConfig() {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const homeDir = process.env.USERPROFILE || os.homedir();
  const candidates = [
    path.join(localApp, 'ParksNM', 'data', 'config.json'),
    path.join(localApp, 'ParksNM', 'data', 'client.json'),
    path.join(homeDir, 'ParksNM-Private', 'live-config', 'admin-config.json'),
    path.join(ROOT, 'dist', 'ParksNM-Data', 'config.json')
  ];
  let foundToken = '';
  let foundUrl = '';
  for (const fp of candidates) {
    try {
      if (!fs.existsSync(fp)) continue;
      const cfg = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const tok = String(
        cfg?.releaseRepo?.clusterUpdateToken ||
          cfg?.cluster?.clusterUpdateToken ||
          cfg?.clusterToken ||
          cfg?.clusterUpdateToken ||
          ''
      ).trim();
      const url = String(
        cfg?.cluster?.primaryServerUrl || cfg?.primaryServerUrl || cfg?.cluster?.serverUrl || ''
      ).trim();
      if (!foundToken && tok) foundToken = tok;
      if (!foundUrl && url) foundUrl = url;
    } catch {}
  }
  return { token: foundToken, url: foundUrl };
}

function findLocalReleaseRepo(version) {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(ROOT, 'dist', 'ParksNM-Data', 'releases'),
    path.join(localApp, 'ParksNM', 'data', 'releases')
  ];
  for (const dir of candidates) {
    const manPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manPath)) continue;
    try {
      const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
      if (String(man?.version || '') === version && man?.assets) {
        return { dir, manifest: man };
      }
    } catch {}
  }
  throw new Error(`Manifesto local assinado v${version} não encontrado em dist/ParksNM-Data/releases ou %LOCALAPPDATA%/ParksNM/data/releases.`);
}

async function fetchWithRetry(url, opts = {}, retries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetch(url, {
        ...opts,
        signal: opts.signal || AbortSignal.timeout(90000)
      });
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }
  throw lastErr || new Error('Falha de rede');
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  const version = String(
    flags.version || (fs.existsSync(VERSION_FILE) ? fs.readFileSync(VERSION_FILE, 'utf8').trim() : '')
  ).trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`Versão inválida ou VERSION ausente: "${version}"`);
  }

  const localCfg = readLocalClusterConfig();
  const baseUrl = String(flags.url || process.env.PARKSNM_PUBLISH_URL || localCfg.url || '').replace(/\/+$/, '');
  const clusterToken = String(flags.token || process.env.PARKSNM_CLUSTER_TOKEN || localCfg.token || '').trim();
  const rolloutPercent = Number.isFinite(flags.rollout) ? Math.max(1, Math.min(100, flags.rollout)) : 100;

  if (!baseUrl) {
    throw new Error('Defina PARKSNM_PUBLISH_URL ou --url <http(s)://servidor:18200>.');
  }
  if (!clusterToken) {
    throw new Error('Defina PARKSNM_CLUSTER_TOKEN, --token ou configure clusterUpdateToken localmente.');
  }

  const { dir: relDir, manifest: localManifest } = findLocalReleaseRepo(version);

  const expectedAssets = [
    { key: 'client-win', file: `ParksNM-Client-Setup-${version}.exe` },
    { key: 'admin-win', file: `ParksNM-Admin-Setup-${version}.exe` },
    { key: 'server-win', file: `ParksNM-Server-Setup-${version}.exe` },
    { key: 'client-linux', file: `parksnm-client-linux-${version}.tar.gz` },
    { key: 'server-linux', file: `parksnm-server-linux-${version}.tar.gz` }
  ];

  for (const a of expectedAssets) {
    const fp = path.join(relDir, a.file);
    if (!fs.existsSync(fp)) {
      throw new Error(`Artefato obrigatório ausente em ${relDir}: ${a.file}`);
    }
    const metaA = localManifest.assets?.[a.key];
    if (!metaA || metaA.signed !== true || !metaA.signature) {
      throw new Error(`Asset ${a.key} sem assinatura Ed25519 válida no manifest.json local.`);
    }
  }

  for (const a of expectedAssets) {
    const fp = path.join(relDir, a.file);
    const metaA = localManifest.assets[a.key];
    const buf = fs.readFileSync(fp);
    const res = await fetchWithRetry(
      `${baseUrl}/api/releases/upload/${encodeURIComponent(a.key)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-ParksNM-Cluster-Token': clusterToken,
          'X-Filename': a.file,
          'X-Asset-Version': version,
          'X-Signature': String(metaA.signature),
          'X-Sig-Alg': String(metaA.sigAlg || 'ed25519'),
          Connection: 'close'
        },
        body: buf
      },
      1
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok || data?.signed !== true) {
      throw new Error(`Upload falhou (${a.key}): HTTP ${res.status} signed=${data?.signed} ${data?.error || data?.message || ''}`);
    }
    const mb = (buf.length / (1024 * 1024)).toFixed(2);
    console.log(`UPLOADED ${a.key}: ${a.file} (${mb} MB) -> HTTP ${res.status} (signed=${data.signed})`);
  }

  if (flags.uploadOnly) {
    console.log(`UPLOAD_ONLY_OK version=${version} assets=${expectedAssets.length}`);
    return;
  }

  const pubRes = await fetchWithRetry(
    `${baseUrl}/api/releases/publish`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ParksNM-Cluster-Token': clusterToken,
        Connection: 'close'
      },
      body: JSON.stringify({
        version,
        buildId: localManifest.buildId || '',
        minVersion: version,
        mandatory: true,
        countdownSec: 30,
        rolloutPercent,
        changelog: localManifest.changelog || '',
        keepExistingAssets: false,
        allowSameVersionForce: true
      })
    },
    1
  );
  const pubData = await pubRes.json().catch(() => ({}));
  if (!pubRes.ok || !pubData?.ok) {
    throw new Error(`Publish falhou: HTTP ${pubRes.status} ${pubData?.error || pubData?.message || ''}`);
  }

  // Checagem autenticada do manifesto (para retornar também assets admin-win/server-win/server-linux)
  const manRes = await fetchWithRetry(
    `${baseUrl}/api/releases/manifest.json`,
    {
      method: 'GET',
      headers: {
        'X-ParksNM-Cluster-Token': clusterToken,
        Connection: 'close'
      }
    },
    1
  );
  const manData = await manRes.json().catch(() => ({}));
  if (!manRes.ok || !manData?.assets) {
    throw new Error(`Manifesto inválido pós-publish: HTTP ${manRes.status}`);
  }

  for (const a of expectedAssets) {
    const item = manData.assets[a.key];
    if (!item) {
      throw new Error(`Asset ausente no manifesto pós-publish: ${a.key}`);
    }
    if (String(item.version || manData.version) !== version) {
      throw new Error(`Versão divergente no manifesto para ${a.key}: ${item.version || manData.version} != ${version}`);
    }
    if (item.signed !== true) {
      throw new Error(`Asset não marcado como assinado (signed=true) no manifesto: ${a.key}`);
    }
  }

  const healthRes = await fetchWithRetry(
    `${baseUrl}/api/health`,
    { headers: { Connection: 'close' } },
    1
  );
  const health = await healthRes.json().catch(() => ({}));
  console.log(
    `PUBLISH_RELEASE_OK version=${version} rollout=${rolloutPercent}% manifest=${manData.version || version} healthVersion=${health.version || '?'}`
  );
}

main().catch((err) => {
  console.error(`PUBLISH_RELEASE_FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
