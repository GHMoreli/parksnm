#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a.startsWith('--data-dir=')) {
    const val = a.slice('--data-dir='.length).trim();
    if (val) process.env.UNM_DATA_DIR = path.resolve(val);
    break;
  }
  if (a === '--data-dir' && process.argv[i + 1]) {
    process.env.UNM_DATA_DIR = path.resolve(process.argv[i + 1]);
    break;
  }
}

const readline = require('readline');
const { spawn, execFileSync } = require('child_process');

const store = require('./store');
const { getSqliteStore } = require('./sqliteStore');
const { AuditLogger } = require('./auditLog');

const { isBlockedCommand } = require('./parksCli');
const optionalConnectors = require('./optionalConnectors');

const BOOL_FLAGS = new Set([
  'json',
  'yes',
  'follow',
  'full',
  'audit',
  'summary',
  'help',
  'all',
  'password-env',
  'password-stdin',
  'totp-stdin'
]);

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const nxt = argv[i + 1];
        if (!BOOL_FLAGS.has(key) && nxt && !nxt.startsWith('--')) {
          flags[key] = nxt;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (a === '-n' && argv[i + 1]) {
      flags.lines = argv[++i];
    } else if (a === '-f') {
      flags.follow = true;
    } else if (a === '-y') {
      flags.yes = true;
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function getRuntimeContext(flags) {
  const dataDir = path.resolve(String(flags['data-dir'] || process.env.UNM_DATA_DIR || store.DATA_DIR));
  const unitName = String(flags.service || process.env.PARKSNM_SYSTEMD_UNIT || 'parksnm-server.service').trim();
  const ctlAuthFile = path.join(dataDir, '.ctl-auth.json');
  const actor = process.env.SUDO_USER || process.env.USER || os.userInfo().username || 'ssh-admin';
  return { dataDir, unitName, ctlAuthFile, actor, jsonMode: Boolean(flags.json), autoYes: Boolean(flags.yes) };
}

function readCtlAuth(ctx) {
  try {
    if (!fs.existsSync(ctx.ctlAuthFile)) return null;
    const raw = JSON.parse(fs.readFileSync(ctx.ctlAuthFile, 'utf8'));
    if (raw && raw.token && raw.port) return raw;
  } catch {}
  return null;
}

function ctlRequest(ctx, method, reqPath, body = null) {
  const auth = readCtlAuth(ctx);
  if (!auth) return Promise.resolve({ ok: false, offline: true, message: 'Serviço local offline (.ctl-auth.json ausente).' });
  return new Promise((resolve) => {
    const transport = auth.tls ? https : http;
    const payload = body !== null ? JSON.stringify(body) : null;
    const opts = {
      hostname: auth.host || '127.0.0.1',
      port: Number(auth.port),
      path: reqPath,
      method,
      timeout: 15000,
      ...(auth.tls ? { rejectUnauthorized: false } : {}),
      headers: {
        'X-ParksNM-Ctl-Token': auth.token,
        'X-ParksNM-Ctl-Actor': ctx.actor,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    };
    const req = transport.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          parsed = JSON.parse(txt);
        } catch {}
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          ...(parsed && typeof parsed === 'object' ? parsed : { raw: txt })
        });
      });
    });
    req.on('error', (err) => {
      resolve({ ok: false, offline: true, message: err.message });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Timeout na API local'));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function askLine(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(promptText, (ans) => {
      rl.close();
      resolve(String(ans || '').trim());
    });
  });
}

function readHiddenStdin(promptText) {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        data += chunk;
      });
      process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl._writeToOutput = function _writeToOutput(str) {
      if (rl.stdoutMuted) rl.output.write('*');
      else rl.output.write(str);
    };
    rl.stdoutMuted = false;
    process.stdout.write(promptText);
    rl.stdoutMuted = true;
    rl.question('', (ans) => {
      rl.stdoutMuted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(String(ans || ''));
    });
  });
}

async function confirmRisk(ctx, warningMessage) {
  if (ctx.autoYes) return true;
  if (!process.stdin.isTTY) {
    console.error(`[BLOQUEADO] ${warningMessage} (use --yes para automação não interativa)`);
    return false;
  }
  console.log(`\n[AVISO DE RISCO] ${warningMessage}`);
  const ans = await askLine('Digite CONFIRMAR para prosseguir: ');
  if (ans.toUpperCase() !== 'CONFIRMAR') {
    console.log('Operação cancelada.');
    return false;
  }
  return true;
}

function writeOfflineConfigMutator(ctx, summary, mutatorFn) {
  return store.withConfigLock(() => {
    let cfg = store.loadConfig();
    const res = mutatorFn(cfg);
    if (res && res.error) return { ok: false, message: res.error };
    const nextCfg = res?.config || cfg;
    store.saveConfig(nextCfg);
    try {
      const audit = new AuditLogger({ dataDir: ctx.dataDir });
      audit.append({
        actorUser: ctx.actor,
        originRole: 'ssh-cli',
        workstationHost: os.hostname(),
        category: 'config_change',
        action: 'CTL_OFFLINE_EDIT',
        status: 'ok',
        summary
      });
    } catch {}
    return { ok: true, offlineApplied: true, config: store.sanitizeConfigForClient(nextCfg, false) };
  });
}

function parseValueLiteral(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function buildConfigPatchFromPairs(pairs) {
  const patch = {};
  for (const rawPair of pairs) {
    const idx = rawPair.indexOf('=');
    if (idx <= 0) throw new Error(`Par inválido "${rawPair}" (use chave=valor)`);
    const key = rawPair.slice(0, idx).trim();
    const val = parseValueLiteral(rawPair.slice(idx + 1).trim());
    if (key.includes('.')) {
      const parts = key.split('.');
      let cur = patch;
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = val;
    } else {
      patch[key] = val;
    }
  }
  return patch;
}

function normalizeCliProfile(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'comum') return 'operator';
  return store.normalizeAccessProfileName(clean);
}

function printOut(ctx, data, humanFormatter) {
  if (ctx.jsonMode) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  humanFormatter(data);
}

async function cmdStatus(ctx) {
  const res = await ctlRequest(ctx, 'GET', '/api/ctl/overview');
  if (res.offline) {
    const cfg = store.loadConfig();
    const sqlStats = getSqliteStore(ctx.dataDir).getStats();
    const fallback = {
      ok: true,
      online: false,
      unit: ctx.unitName,
      dataDir: ctx.dataDir,
      storage: sqlStats,
      config: store.sanitizeConfigForClient(cfg, false)
    };
    printOut(ctx, fallback, (d) => {
      console.log(`=== ParksNM Headless Status (OFFLINE) ===`);
      console.log(`Unidade:   ${d.unit} | Pasta Dados: ${d.dataDir}`);
      console.log(`Storage:   ${d.storage.engine} (WAL=${d.storage.walActive}) | SQLite=${d.storage.dbBytes} B`);
      console.log(`Cidade:    ${d.config.cityName} | OLTs=${(d.config.customOlts || []).length}`);
      console.log(`Conta SSH: ${d.config.serverAccountConfigured ? d.config.serverAccountUsername : 'não configurada'}`);
    });
    return;
  }
  printOut(ctx, res, (d) => {
    const si = d.serverInfo || {};
    console.log(`=== ParksNM Headless Status (ONLINE) ===`);
    console.log(`Versão:    ${si.version} (${si.buildId || '-'}) | Papel=${si.role} | Tier=${si.tier}`);
    console.log(`Serviço:   http${d.tlsActive ? 's' : ''}://${si.host}:${si.port} | DiscoveryUDP=${d.discoveryDisabled ? 'DESATIVADO' : 'ATIVO'}`);
    console.log(`Recursos:  Uptime=${d.uptimeSec}s | RAM=${d.memoryMb} MB | Cofre=${d.vaultUnlocked ? 'Desbloqueado' : 'Bloqueado'} (AutoUnlock=${d.autoUnlockConfigured ? 'SIM' : 'NÃO'})`);
    console.log(`SQLite:    ${d.storage?.engine} (WAL=${d.storage?.walActive}) | DB=${d.storage?.dbBytes} B | WAL=${d.storage?.walBytes} B | Quedas=${d.storage?.dropEventsCount || 0}`);
    console.log(`Rede:      OLTs ${d.oltsOnline}/${d.oltsTotal} online (${d.oltsOffline} offline) | Sessões Ativas=${(d.activeSessions || []).length}`);
    console.log(`Incidentes: ${(d.activeIncidents || []).length} ativo(s) | Alarmes Ativos=${d.activeAlarmsCount || 0}`);
  });
}

async function cmdLogs(ctx, flags) {
  const lines = Math.max(10, Math.min(500, parseInt(flags.lines || '60', 10) || 60));
  if (flags.audit) {
    const audit = new AuditLogger({ dataDir: ctx.dataDir });
    const res = audit.query({ limit: lines });
    printOut(ctx, res, (d) => {
      console.log(`=== Auditoria Operacional (${d.entries.length} registros) ===`);
      for (const e of d.entries) {
        console.log(`[${e.ts}] (${e.originRole || '-'}) ${e.actorUser || '-'} | ${e.action} | ${e.status} | ${e.summary || ''}`);
      }
    });
    return;
  }
  const args = ['-u', ctx.unitName, '-n', String(lines), '--no-pager'];
  if (flags.follow) args.push('-f');
  await new Promise((resolve) => {
    const child = spawn('journalctl', args, { stdio: 'inherit' });
    child.on('error', () => {
      const evFile = path.join(ctx.dataDir, 'telemetry', 'server-events.jsonl');
      if (fs.existsSync(evFile)) {
        const tail = fs.readFileSync(evFile, 'utf8').trim().split(/\r?\n/).slice(-lines);
        console.log(tail.join('\n'));
      } else {
        console.log('journalctl indisponível e nenhum log de eventos encontrado.');
      }
      resolve();
    });
    child.on('close', () => resolve());
  });
}

async function cmdConfig(ctx, args) {
  const sub = args[0] || 'show';
  if (sub === 'show') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/config');
    const out = res.offline ? { ok: true, offline: true, config: store.sanitizeConfigForClient(store.loadConfig(), false) } : res;
    printOut(ctx, out, (d) => {
      console.log(JSON.stringify(d.config, null, 2));
    });
    return;
  }
  if (sub === 'set') {
    const pairs = args.slice(1);
    if (pairs.length === 0) throw new Error('Informe ao menos um campo: config set chave=valor');
    const patch = buildConfigPatchFromPairs(pairs);
    const res = await ctlRequest(ctx, 'PUT', '/api/ctl/config', patch);
    if (res.offline) {
      const offRes = writeOfflineConfigMutator(ctx, `Edição offline de config (${pairs.join(', ')})`, (cfg) => {
        const merged = { ...cfg, ...patch };
        if (patch.network) merged.network = store.normalizeNetworkConfig({ ...cfg.network, ...patch.network });
        if (patch.audit) merged.audit = store.normalizeAuditConfig({ ...cfg.audit, ...patch.audit });
        if (patch.cluster) merged.cluster = store.normalizeClusterConfig({ ...cfg.cluster, ...patch.cluster });
        if (patch.alarms) merged.alarms = store.normalizeAlarmsConfig({ ...cfg.alarms, ...patch.alarms });
        if (patch.accessControl) merged.accessControl = store.normalizeAccessControlConfig({ ...cfg.accessControl, ...patch.accessControl });
        return { config: merged };
      });
      printOut(ctx, offRes, () => console.log('Configuração salva em modo offline (aplique reinício do serviço).'));
      return;
    }
    printOut(ctx, res, () => console.log('Configuração aplicada e sincronizada com Admin remoto.'));
    return;
  }
  throw new Error(`Subcomando config desconhecido: ${sub}`);
}

async function cmdUsers(ctx, args) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/users');
    const out = res.offline
      ? { ok: true, offline: true, ...store.normalizeAccessControlConfig(store.loadConfig().accessControl), knownUsers: [], activeSessions: [] }
      : res;
    printOut(ctx, out, (d) => {
      const list = d.knownUsers || d.users || [];
      console.log(`=== Registro Permanente de Usuários (${list.length}) | Perfil Padrão=${d.defaultProfile} | ModoWhitelist=${d.whitelistMode ? 'ATIVADO' : 'DESATIVADO'} ===`);
      for (const u of list) {
        if (typeof u === 'string') {
          console.log(`  - ${u}`);
          continue;
        }
        const stTag = String(u.accessStatus || 'active').toUpperCase();
        console.log(
          `  - ${String(u.username).padEnd(18)} | perfil=${String(u.profile || 'operator').padEnd(10)} | status=${stTag.padEnd(11)} | logins=${String(u.loginCount || 0).padStart(3)} | ativas=${u.activeSessionsCount || 0} | ultimo=${u.lastLoginAt || '-'} | ip=${u.lastClientIp || '-'} (${u.lastWorkstationHost || '-'})`
        );
      }
      if ((d.activeSessions || []).length > 0) {
        console.log(`\nSessões Ativas (${d.activeSessions.length}):`);
        for (const s of d.activeSessions) {
          console.log(`  * ${s.username} | papel=${s.originRole} | perfil=${s.profile} | host=${s.workstationHost || s.clientIp} | prefix=${s.tokenPrefix}`);
        }
      }
    });
    return;
  }
  if (sub === 'whitelist' || sub === 'blacklist' || sub === 'unban' || sub === 'activate') {
    const username = String(args[1] || '').trim().toLowerCase();
    if (!username) throw new Error(`Uso: users ${sub} <usuario>`);
    const nextStatus = sub === 'whitelist' ? 'whitelisted' : sub === 'blacklist' ? 'blacklisted' : 'active';
    if (nextStatus === 'blacklisted' && !(await confirmRisk(ctx, `Bloquear usuário "${username}" (blacklist) e encerrar sessões?`))) return;
    const res = await ctlRequest(ctx, 'PUT', `/api/ctl/users/${encodeURIComponent(username)}/access`, { accessStatus: nextStatus });
    printOut(ctx, res, () => console.log(`Usuário "${username}" marcado como "${nextStatus}".`));
    return;
  }
  if (sub === 'whitelist-mode') {
    const modeArg = String(args[1] || '').trim().toLowerCase();
    if (!['on', 'off', 'true', 'false', '1', '0'].includes(modeArg)) {
      throw new Error('Uso: users whitelist-mode <on|off>');
    }
    const enabled = modeArg === 'on' || modeArg === 'true' || modeArg === '1';
    if (enabled && !(await confirmRisk(ctx, 'Ativar MODO WHITELIST? Apenas usuários marcados como whitelisted ou admins poderão logar.'))) return;
    const res = await ctlRequest(ctx, 'PUT', '/api/ctl/config', { accessControl: { whitelistMode: enabled } });
    printOut(ctx, res, () => console.log(`Modo Whitelist ${enabled ? 'ATIVADO' : 'DESATIVADO'}.`));
    return;
  }
  if (sub === 'set-profile') {
    const username = String(args[1] || '').trim().toLowerCase();
    const prof = normalizeCliProfile(args[2]);
    if (!username || !prof) throw new Error('Uso: users set-profile <usuario> <readonly|field_tech|operator|noc|admin>');
    if (!(await confirmRisk(ctx, `Alterar perfil do operador "${username}" para "${prof}"?`))) return;
    let res = await ctlRequest(ctx, 'PUT', `/api/ctl/users/${encodeURIComponent(username)}/profile`, { profile: prof });
    if (res.offline) {
      res = writeOfflineConfigMutator(ctx, `Perfil ${username}=${prof}`, (cfg) => {
        const ac = store.normalizeAccessControlConfig(cfg.accessControl);
        ac.userProfiles[username] = prof;
        return { config: { ...cfg, accessControl: ac } };
      });
    }
    printOut(ctx, res, () => console.log(`Perfil de "${username}" atualizado para "${prof}".`));
    return;
  }
  if (sub === 'grant-noc' || sub === 'revoke-noc') {
    const username = String(args[1] || '').trim().toLowerCase();
    if (!username) throw new Error(`Uso: users ${sub} <usuario>`);
    const nextProf = sub === 'grant-noc' ? 'noc' : 'operator';
    if (!(await confirmRisk(ctx, `${sub === 'grant-noc' ? 'Atribuir perfil NOC para' : 'Revogar perfil NOC (rebaixar para Comum/operator) de'} "${username}"?`))) return;
    let res = await ctlRequest(ctx, 'PUT', `/api/ctl/users/${encodeURIComponent(username)}/profile`, { profile: nextProf });
    if (res.offline) {
      res = writeOfflineConfigMutator(ctx, `NOC ${sub} ${username}=${nextProf}`, (cfg) => {
        const ac = store.normalizeAccessControlConfig(cfg.accessControl);
        ac.userProfiles[username] = nextProf;
        return { config: { ...cfg, accessControl: ac } };
      });
    }
    printOut(ctx, res, () => console.log(`Perfil NOC ${sub === 'grant-noc' ? 'atribuído a' : 'revogado de'} "${username}" (atual: ${nextProf}).`));
    return;
  }
  if (sub === 'remove-profile') {
    const username = String(args[1] || '').trim().toLowerCase();
    if (!username) throw new Error('Uso: users remove-profile <usuario>');
    if (!(await confirmRisk(ctx, `Revogar perfil customizado de "${username}"?`))) return;
    let res = await ctlRequest(ctx, 'DELETE', `/api/ctl/users/${encodeURIComponent(username)}/profile`);
    if (res.offline) {
      res = writeOfflineConfigMutator(ctx, `Perfil removido de ${username}`, (cfg) => {
        const ac = store.normalizeAccessControlConfig(cfg.accessControl);
        delete ac.userProfiles[username];
        return { config: { ...cfg, accessControl: ac } };
      });
    }
    printOut(ctx, res, () => console.log(`Perfil customizado removido de "${username}".`));
    return;
  }
  if (sub === 'default-profile') {
    const prof = normalizeCliProfile(args[1]);
    if (!prof) throw new Error('Uso: users default-profile <readonly|field_tech|operator|noc|admin>');
    if (!(await confirmRisk(ctx, `Alterar perfil padrão global para "${prof}"?`))) return;
    const res = await ctlRequest(ctx, 'PUT', '/api/ctl/config', { accessControl: { defaultProfile: prof } });
    printOut(ctx, res, () => console.log(`Perfil padrão global atualizado para "${prof}".`));
    return;
  }
  throw new Error(`Subcomando users desconhecido: ${sub}`);
}

async function cmdSessions(ctx, args) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/users');
    printOut(ctx, res, (d) => {
      const list = d.activeSessions || [];
      console.log(`=== Sessões Ativas (${list.length}) ===`);
      for (const s of list) {
        console.log(`  - ${s.username} | ${s.originRole} | perfil=${s.profile} | host=${s.workstationHost || s.clientIp} | nodeId=${s.nodeId || '-'} | visto=${s.lastSeenAt}`);
      }
    });
    return;
  }
  if (sub === 'reset') {
    const target = args[1] || '--all';
    const isAll = target === '--all';
    if (!(await confirmRisk(ctx, isAll ? 'Encerrar TODAS as sessões ativas de operadores?' : `Encerrar sessões do operador "${target}"?`))) return;
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/sessions/revoke', isAll ? { all: true } : { username: target });
    printOut(ctx, res, (d) => console.log(`Sessões encerradas: ${d.revokedCount ?? 0}.`));
    return;
  }
  throw new Error(`Subcomando sessions desconhecido: ${sub}`);
}

async function cmdVault(ctx, args, flags) {
  const sub = args[0] || 'status';
  if (sub === 'status') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/overview');
    printOut(ctx, res, (d) => {
      console.log(`Cofre: ${d.vaultUnlocked ? 'Desbloqueado' : 'Bloqueado'} | AutoUnlock=${d.autoUnlockConfigured ? 'SIM' : 'NÃO'} | Conta OLT=${d.config?.serverAccountConfigured ? d.config.serverAccountUsername : 'não configurada'}`);
    });
    return;
  }
  if (sub === 'set-olt-account') {
    const username = String(flags.user || args[1] || '').trim();
    if (!username) throw new Error('Uso: vault set-olt-account --user <usuario> [--password-stdin]');
    const password = await readHiddenStdin(`Senha SSH para "${username}": `);
    if (!password) throw new Error('Senha vazia cancelada.');
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/vault/configure', {
      username,
      password,
      ...(flags['olt-id'] ? { oltId: flags['olt-id'], oltName: flags['olt-name'], oltHost: flags['olt-host'], oltPort: flags['olt-port'], originGroup: flags.group } : {})
    });
    if (!res.ok) throw new Error(res.message || 'Falha ao configurar cofre no servidor em execução.');
    printOut(ctx, res, () => console.log(`Conta SSH "${username}" gravada com segurança no cofre criptografado.`));
    return;
  }
  throw new Error(`Subcomando vault desconhecido: ${sub}`);
}

async function cmdVoalle(ctx, args, flags) {
  if (!optionalConnectors.hasVoalleSync) {
    printOut(ctx, { ok: false, disabled: true, message: 'Conector Voalle Sync não incluído nesta edição.' }, (d) => {
      console.log(d.message);
    });
    return;
  }
  const sub = String(args[0] || 'status').toLowerCase();
  if (sub === 'status') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/voalle/status');
    if (res.offline) {
      const cfgPath = path.join(ctx.dataDir, 'voalle-worker.json');
      let localSt = { status: 'disabled_unconfigured', configured: false, enabled: false };
      try {
        if (fs.existsSync(cfgPath)) {
          const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          localSt = {
            enabled: Boolean(raw.enabled),
            configured: Boolean(raw.usernameEnc && raw.passwordEnc),
            maskedUsername: raw.maskedUsername || '',
            hasTotpSecret: Boolean(raw.totpSecretEnc),
            intervalMin: Number(raw.intervalMin || 12),
            fullSyncHour: Number(raw.fullSyncHour ?? 3),
            status: !raw.enabled ? (raw.usernameEnc ? 'disabled' : 'disabled_unconfigured') : 'offline',
            lastSyncAt: raw.lastSyncAt || null,
            lastFullSyncAt: raw.lastFullSyncAt || null,
            lastError: raw.lastError || null,
            syncedCount: Number(raw.syncedCount || 0)
          };
        }
      } catch {}
      printOut(ctx, { ok: true, offline: true, worker: localSt }, (d) => {
        const w = d.worker;
        console.log(`Voalle Worker (offline): status=${w.status} configurado=${w.configured ? 'SIM' : 'NÃO'} user=${w.maskedUsername || '-'} totp=${w.hasTotpSecret ? 'SIM' : 'NÃO'} intervalo=${w.intervalMin || 12}m`);
      });
      return;
    }
    if (!res.ok) throw new Error(res.message || 'Falha ao consultar Voalle Worker.');
    printOut(ctx, res, (d) => {
      const w = d.worker || {};
      const c = d.cache || {};
      console.log(`Voalle Worker: status=${w.status} habilitado=${w.enabled ? 'SIM' : 'NÃO'} user=${w.maskedUsername || '-'} TOTP=${w.hasTotpSecret ? 'SIM' : 'NÃO'}`);
      console.log(`Sync: intervalo=${w.intervalMin || 12}m | full=${w.fullSyncHour ?? 3}h | última=${w.lastSyncAt || '-'} | cache=${c.totalEntries ?? 0} registros`);
      if (w.lastError) console.log(`Último erro: ${w.lastError}`);
    });
    return;
  }
  if (sub === 'set-account') {
    const username = String(flags.user || args[1] || '').trim();
    if (!username) {
      throw new Error('Uso: voalle set-account --user <usuario_ou_cpf> [--totp <base32>] [--url <url>] [--interval 12] [--full-hour 3]');
    }
    let password = '';
    if (flags['password-env'] && process.env.PARKSNM_VOALLE_PASS) {
      password = String(process.env.PARKSNM_VOALLE_PASS);
    } else {
      password = await readHiddenStdin(`Senha Voalle para "${username}": `);
    }
    if (!password) throw new Error('Senha vazia cancelada.');
    let totpSecret = String(flags.totp || '').trim();
    if (!totpSecret && flags['totp-stdin']) {
      totpSecret = (await readHiddenStdin('Segredo TOTP Base32 Voalle (opcional): ')).trim();
    }
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/voalle/configure', {
      username,
      password,
      totpSecret,
      baseUrl: String(flags.url || '').trim(),
      intervalMin: flags.interval ? Number(flags.interval) : 12,
      fullSyncHour: flags['full-hour'] !== undefined ? Number(flags['full-hour']) : 3,
      enabled: true
    });
    if (!res.ok) throw new Error(res.message || 'Falha ao configurar conta Voalle Worker.');
    printOut(ctx, res, (d) => {
      console.log(`Conta Voalle Worker configurada (${d.worker?.maskedUsername || username}) | status=${d.worker?.status || 'idle'}`);
    });
    return;
  }
  if (sub === 'disable') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/voalle/configure', { disable: true });
    if (!res.ok) throw new Error(res.message || 'Falha ao desativar Voalle Worker.');
    printOut(ctx, res, () => console.log('Voalle Worker desativado.'));
    return;
  }
  if (sub === 'sync-now') {
    const mode = flags.full ? 'full' : 'incremental';
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/voalle/sync-now', { mode });
    if (!res.ok) throw new Error(res.error || res.message || 'Falha no sync Voalle.');
    printOut(ctx, res, (d) => console.log(`Sync Voalle (${d.mode || mode}) concluída: +${d.upserted || 0} registro(s).`));
    return;
  }
  throw new Error(`Subcomando voalle desconhecido: ${sub}`);
}

async function cmdHub(ctx, args, flags) {
  if (!optionalConnectors.hasHubSync) {
    printOut(ctx, { ok: false, disabled: true, message: 'Conector Hub Sync não incluído nesta edição.' }, (d) => {
      console.log(d.message);
    });
    return;
  }
  const sub = String(args[0] || 'status').toLowerCase();
  if (sub === 'status') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/hub/status');
    if (res.offline) {
      const cfgPath = path.join(ctx.dataDir, 'hub-worker.json');
      let localSt = { status: 'disabled_unconfigured', configured: false, enabled: false };
      try {
        if (fs.existsSync(cfgPath)) {
          const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
          localSt = {
            enabled: Boolean(raw.enabled),
            configured: Boolean(raw.baseUrl && raw.usernameEnc && raw.passwordEnc),
            baseUrl: raw.baseUrl || '',
            maskedUsername: raw.maskedUsername || '',
            status: !raw.enabled ? (raw.usernameEnc ? 'disabled' : 'disabled_unconfigured') : 'offline',
            lastSyncAt: raw.lastSyncAt || null,
            lastError: raw.lastError || null
          };
        }
      } catch {}
      printOut(ctx, { ok: true, offline: true, hub: localSt }, (d) => {
        const h = d.hub;
        console.log(`Hub Worker (offline): status=${h.status} configurado=${h.configured ? 'SIM' : 'NÃO'} user=${h.maskedUsername || '-'} url=${h.baseUrl || '-'}`);
      });
      return;
    }
    if (!res.ok) throw new Error(res.message || 'Falha ao consultar Hub Worker.');
    printOut(ctx, res, (d) => {
      const h = d.hub || {};
      const cc = h.callcenter || {};
      console.log(`Hub Worker: status=${h.status} configurado=${h.configured ? 'SIM' : 'NÃO'} user=${h.maskedUsername || '-'} url=${h.baseUrl || '-'}`);
      console.log(`Callcenter: agentesOnline=${cc.onlineAgents ?? 0} emAtendimento=${cc.inAttendanceAgents ?? 0} chamadas=${cc.activeCallsCount ?? 0} fila=${cc.queuedCallsCount ?? 0} spike=${cc.callSpikeDetected ? 'SIM' : 'NÃO'}`);
      console.log(`ISP Incidents: permitido=${h.ispMonitorPermitted === null ? 'n/d' : h.ispMonitorPermitted ? 'SIM' : '403'} | cache=${h.externalIncidentsCount ?? 0}`);
      if (h.lastError) console.log(`Último erro: ${h.lastError}`);
    });
    return;
  }
  if (sub === 'set-account') {
    const username = String(flags.user || args[1] || '').trim();
    const baseUrl = String(flags.url || '').trim();
    if (!username || !baseUrl) {
      throw new Error('Uso: hub set-account --url <https://hub...> --user <usuario> [--password-stdin|--password-env]');
    }
    let password = '';
    if (flags['password-env'] && process.env.PARKSNM_HUB_PASS) {
      password = String(process.env.PARKSNM_HUB_PASS);
    } else if (flags['password-stdin'] || !process.stdin.isTTY) {
      password = await new Promise((resolve) => {
        let buf = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => { buf += c; });
        process.stdin.on('end', () => resolve(buf.replace(/[\r\n]+$/g, '')));
      });
    } else {
      password = await readHiddenStdin(`Senha Hub para "${username}": `);
    }
    if (!password) throw new Error('Senha vazia cancelada.');
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/hub/configure', {
      baseUrl,
      username,
      password,
      intervalSec: flags.interval ? Number(flags.interval) : 120,
      enabled: true
    });
    if (!res.ok) throw new Error(res.message || 'Falha ao configurar Hub Worker.');
    printOut(ctx, res, (d) => {
      console.log(`Conta Hub configurada (${d.hub?.maskedUsername || username}) | status=${d.hub?.status || 'idle'}`);
    });
    return;
  }
  if (sub === 'disable') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/hub/configure', { disable: true });
    if (!res.ok) throw new Error(res.message || 'Falha ao desativar Hub Worker.');
    printOut(ctx, res, () => console.log('Hub Worker desativado.'));
    return;
  }
  if (sub === 'sync-now') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/hub/sync-now', {});
    if (!res.ok) throw new Error(res.error || res.message || 'Falha no sync Hub.');
    printOut(ctx, res, (d) => {
      const cc = d.status?.callcenter || {};
      console.log(`Sync Hub concluída: status=${d.status?.status || 'ok'} | agentes=${cc.onlineAgents ?? 0} | chamadas=${cc.activeCallsCount ?? 0}`);
    });
    return;
  }
  throw new Error(`Subcomando hub desconhecido: ${sub}`);
}

async function cmdApiKey(ctx, args, flags) {
  const sub = String(args[0] || 'list').toLowerCase();
  if (sub === 'list') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/api-keys');
    if (!res.ok) throw new Error(res.message || 'Falha ao listar API keys.');
    printOut(ctx, res, (d) => {
      const items = d.items || [];
      if (items.length === 0) {
        console.log('Nenhuma API key cadastrada.');
        return;
      }
      for (const k of items) {
        console.log(`${k.id} | prefix=${k.keyPrefix} | name=${k.name} | scopes=${(k.scopes || []).join(',')} | rpm=${k.rateLimitRpm} | status=${k.revokedAt ? 'REVOKED' : 'ACTIVE'}`);
      }
    });
    return;
  }
  if (sub === 'create') {
    const name = String(flags.name || args[1] || '').trim();
    if (!name) throw new Error('Uso: api-key create --name <rotulo> [--scopes read:alerts,read:inventory] [--rpm 120]');
    const scopes = String(flags.scopes || 'read:alerts,read:inventory,read:findings')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rateLimitRpm = flags.rpm ? Number(flags.rpm) : 120;
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/api-keys', { name, scopes, rateLimitRpm });
    if (!res.ok) throw new Error(res.message || 'Falha ao criar API key.');
    printOut(ctx, res, (d) => {
      console.log(`API Key criada (exibida UMA única vez): ${d.plainKey}`);
      console.log(`ID=${d.item?.id} | scopes=${(d.item?.scopes || []).join(',')} | rpm=${d.item?.rateLimitRpm}`);
    });
    return;
  }
  if (sub === 'revoke') {
    const id = String(flags.id || args[1] || '').trim();
    if (!id) throw new Error('Uso: api-key revoke --id <key_id>');
    const res = await ctlRequest(ctx, 'DELETE', `/api/ctl/api-keys/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(res.message || 'Falha ao revogar API key.');
    printOut(ctx, res, () => console.log(`API key ${id} revogada.`));
    return;
  }
  throw new Error(`Subcomando api-key desconhecido: ${sub}`);
}

async function cmdOlt(ctx, args, flags) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const res = await ctlRequest(ctx, 'GET', '/api/ctl/config');
    const cfg = res.offline ? store.sanitizeConfigForClient(store.loadConfig(), false) : res.config;
    const overrides = cfg?.oltOverrides || {};
    const list = (cfg?.customOlts || []).map((o) => {
      const alias = overrides[o.id]?.alias || o.alias || '';
      return {
        ...o,
        alias,
        displayName: alias ? `${alias} (${o.name})` : o.name
      };
    });
    printOut(ctx, { ok: true, olts: list }, () => {
      console.log(`=== OLTs Cadastradas (${list.length}) ===`);
      for (const o of list) {
        const al = o.alias || store.deriveDefaultOltAlias(o.name, o.originGroup) || o.name;
        console.log(`  - ${o.id.padEnd(9)} ${o.name.padEnd(8)} Alias=${String(al).padEnd(18)} ${o.host}:${o.port || 22} (${o.originGroup || '-'})`);
      }
    });
    return;
  }
  if (sub === 'set-alias') {
    const id = String(args[1] || flags.id || '').trim();
    const alias = String(args.slice(2).join(' ') || flags.alias || '').trim();
    if (!id || !alias) throw new Error('Uso: olt set-alias <oltId> "<alias>"');
    const res = await ctlRequest(ctx, 'PUT', '/api/ctl/olts/aliases', { aliases: { [id]: alias } });
    printOut(ctx, res, () => console.log(`Alias da OLT "${id}" definido para "${alias}".`));
    return;
  }
  if (sub === 'apply-default-aliases') {
    const res = await ctlRequest(ctx, 'PUT', '/api/ctl/olts/aliases', { applyDefaults: true });
    printOut(ctx, res, (d) => console.log(`Aliases padrão aplicados em ${d.updatedCount ?? 0} OLT(s).`));
    return;
  }
  if (sub === 'test-ssh') {
    const target = args[1] && args[1] !== '--all' ? args[1] : '';
    const collectSummary = Boolean(flags.summary);
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/test-olt-ssh', {
      ...(target ? { oltId: target } : {}),
      collectSummary
    });
    printOut(ctx, res, (d) => {
      console.log(`=== Teste SSH Somente Leitura (${(d.results || []).length} OLT(s)) ===`);
      for (const r of d.results || []) {
        const extra = r.summaryOk ? ` | PONs=${r.ponCount} ONUs=${r.indexedOnus}` : '';
        console.log(`  [${r.ok ? 'OK' : 'FALHA'}] ${r.oltName} (${r.host}:${r.port}) | user=${r.sshUser || '-'} | ${r.latencyMs}ms${extra} — ${r.reason}`);
      }
    });
    return;
  }
  if (sub === 'add') {
    const id = String(flags.id || args[1] || '').trim();
    const name = String(flags.name || args[2] || id).trim();
    const host = String(flags.host || args[3] || '').trim();
    const port = parseInt(flags.port || '22', 10) || 22;
    const group = String(flags.group || 'Rede Unificada').trim();
    if (!id || !host) throw new Error('Uso: olt add --id <id> --name <nome> --host <ip> [--port 22] [--group GRUPO]');
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/vault/configure', { oltId: id, oltName: name, oltHost: host, oltPort: port, originGroup: group });
    printOut(ctx, res, () => console.log(`OLT ${name} (${host}:${port}) cadastrada.`));
    return;
  }
  if (sub === 'backup' || sub === 'backups') {
    const id = String(args[1] || flags.id || '').trim();
    if (!id) throw new Error(`Uso: olt ${sub} <oltId>`);
    if (sub === 'backups') {
      const res = await ctlRequest(ctx, 'GET', `/api/ctl/olt/${encodeURIComponent(id)}/backups`);
      printOut(ctx, res, (d) => {
        const list = d.backups || [];
        console.log(`=== Backups running-config OLT ${id} (${list.length}) ===`);
        for (const b of list) {
          console.log(`  - ${b.filename} | ${b.sizeBytes || 0} B | ${b.createdAt || ''}`);
        }
      });
      return;
    }
    const res = await ctlRequest(ctx, 'POST', `/api/ctl/olt/${encodeURIComponent(id)}/backup`, {});
    printOut(ctx, res, (d) => console.log(`Backup OLT ${id} criado: ${d.filename || d.backup?.filename || 'OK'}`));
    return;
  }
  if (sub === 'remove') {
    const id = String(args[1] || flags.id || '').trim();
    if (!id) throw new Error('Uso: olt remove <oltId>');
    if (!(await confirmRisk(ctx, `Remover OLT "${id}" do inventário?`))) return;
    const res = writeOfflineConfigMutator(ctx, `OLT removida via CLI: ${id}`, (cfg) => ({
      config: { ...cfg, customOlts: (cfg.customOlts || []).filter((o) => o.id !== id) }
    }));
    await ctlRequest(ctx, 'POST', '/api/ctl/reload');
    printOut(ctx, res, () => console.log(`OLT "${id}" removida.`));
    return;
  }
  throw new Error(`Subcomando olt desconhecido: ${sub}`);
}

async function cmdBackup(ctx, args) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    const backups = store.listConfigBackups();
    printOut(ctx, { ok: true, backups }, () => {
      console.log(`=== Snapshots de Configuração (${backups.length}) ===`);
      for (const b of backups) {
        console.log(`  - ${b.filename} | ${b.sizeBytes} B | ${b.createdAt}`);
      }
    });
    return;
  }
  if (sub === 'create') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/backups/create', { label: 'ssh-manual' });
    const out = res.offline ? { ok: true, offline: true, backup: store.createManualConfigBackup('ssh-offline') } : res;
    printOut(ctx, out, (d) => console.log(`Snapshot criado: ${d.backup?.filename}`));
    return;
  }
  if (sub === 'sqlite') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/sqlite/backup', {});
    printOut(ctx, res, (d) => console.log(`Backup SQLite gerado: ${d.filename} (${d.sizeBytes} B)`));
    return;
  }
  if (sub === 'restore') {
    const filename = String(args[1] || '').trim();
    if (!filename) throw new Error('Uso: backup restore <arquivo.json>');
    if (!(await confirmRisk(ctx, `Restaurar config.json a partir do snapshot "${filename}"? (Um backup de segurança pré-restauração será criado.)`))) return;
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/backups/restore', { filename });
    const out = res.offline ? store.restoreConfigBackup(filename) : res;
    if (!out.ok) throw new Error(out.message || 'Falha ao restaurar snapshot.');
    printOut(ctx, out, () => console.log(`Configuração restaurada de "${filename}".`));
    return;
  }
  throw new Error(`Subcomando backup desconhecido: ${sub}`);
}

async function cmdService(ctx, args) {
  const sub = args[0] || 'status';
  if (sub === 'reload') {
    const res = await ctlRequest(ctx, 'POST', '/api/ctl/reload', {});
    printOut(ctx, res, (d) => console.log(d.ok ? `Configuração recarregada (${d.reloadedAt}).` : d.message));
    return;
  }
  if (sub === 'restart') {
    if (!(await confirmRisk(ctx, `Reiniciar a unidade systemd ${ctx.unitName}?`))) return;
    execFileSync('systemctl', ['restart', ctx.unitName], { stdio: 'inherit' });
    console.log(`Unidade ${ctx.unitName} reiniciada.`);
    return;
  }
  if (sub === 'status') {
    execFileSync('systemctl', ['status', ctx.unitName, '--no-pager', '-n', '15'], { stdio: 'inherit' });
    return;
  }
  throw new Error(`Subcomando service desconhecido: ${sub}`);
}

async function runInteractiveTui(ctx) {
  while (true) {
    console.log('\n=================================================');
    console.log(` ParksNM Headless Manager | Unit: ${ctx.unitName}`);
    console.log('=================================================');
    console.log(' 1) Status, Saúde & SQLite WAL');
    console.log(' 2) Ver Logs de Auditoria Operacional');
    console.log(' 3) Ver Configurações Atuais (config show)');
    console.log(' 4) Listar Usuários / Perfis & Sessões Ativas');
    console.log(' 5) Configurar / Atualizar Conta SSH OLT no Cofre');
    console.log(' 6) Testar Conectividade SSH das OLTs (Somente Leitura)');
    console.log(' 7) Gerar Backup Manual (config + SQLite)');
    console.log(' 8) Listar Snapshots / Restaurar Backup (Rollback)');
    console.log(' 9) Encerrar Sessões Ativas (Reset)');
    console.log(' 0) Sair');
    const choice = await askLine('Escolha uma opção: ');
    try {
      if (choice === '0' || choice.toLowerCase() === 'q') break;
      if (choice === '1') await cmdStatus(ctx);
      else if (choice === '2') await cmdLogs(ctx, { audit: true, lines: '25' });
      else if (choice === '3') await cmdConfig(ctx, ['show']);
      else if (choice === '4') await cmdUsers(ctx, ['list']);
      else if (choice === '5') {
        const u = await askLine('Usuário SSH das OLTs: ');
        if (u) await cmdVault(ctx, ['set-olt-account', u], { user: u });
      } else if (choice === '6') {
        await cmdOlt(ctx, ['test-ssh', '--all'], { summary: true });
      } else if (choice === '7') {
        await cmdBackup(ctx, ['create']);
        await cmdBackup(ctx, ['sqlite']);
      } else if (choice === '8') {
        await cmdBackup(ctx, ['list']);
        const fn = await askLine('Arquivo .json para restaurar (ou Enter para voltar): ');
        if (fn) await cmdBackup(ctx, ['restore', fn]);
      } else if (choice === '9') {
        await cmdSessions(ctx, ['list']);
        const u = await askLine('Usuário para encerrar (ou --all, ou Enter para voltar): ');
        if (u) await cmdSessions(ctx, ['reset', u]);
      }
    } catch (err) {
      console.error(`Erro: ${err.message}`);
    }
  }
}

async function main() {
  const { positionals, flags } = parseArgv(process.argv.slice(2));
  if (flags['data-dir'] && !process.env.UNM_DATA_DIR) {
    process.env.UNM_DATA_DIR = path.resolve(String(flags['data-dir']));
  }
  const ctx = getRuntimeContext(flags);
  const cmd = (positionals[0] || '').toLowerCase();
  const rest = positionals.slice(1);

  if (!cmd || cmd === 'tui' || cmd === 'menu') {
    await runInteractiveTui(ctx);
    return;
  }
  if (cmd === 'help' || cmd === '--help' || flags.help) {
    console.log(`Uso: parksnm-ctl [--data-dir PATH] [--service UNIT] [--json] [--yes] <comando>
Comandos:
  tui / menu                       Menu TUI interativo
  status | health                  Saúde do serviço, SQLite WAL, OLTs e sessões
  logs [--audit] [-f] [-n 50]      Logs systemd ou auditoria JSONL
  config show | set k=v ...        Exibir ou alterar configurações (paridade Admin)
  users list | set-profile | grant-noc | revoke-noc | whitelist | blacklist | unban | whitelist-mode
  sessions list | reset [user|--all]  Listar ou encerrar sessões ativas
  vault status | set-olt-account   Gerenciar conta SSH criptografada das OLTs
  voalle status | set-account | disable | sync-now  Gerenciar worker ERP Voalle no servidor
  hub status | set-account | disable | sync-now     Gerenciar conector operacional Hub
  api-key list | create | revoke   Gerenciar chaves de escopo para /api/v1/*
  olt list | set-alias | apply-default-aliases | add | remove | test-ssh | backup | backups
  backup list | create | sqlite | restore <arq>  Snapshots e rollback de configuração
  service status | reload | restart  Gerenciar daemon systemd`);
    return;
  }
  if (cmd === 'status' || cmd === 'health') return cmdStatus(ctx);
  if (cmd === 'logs') return cmdLogs(ctx, flags);
  if (cmd === 'config') return cmdConfig(ctx, rest);
  if (cmd === 'users') return cmdUsers(ctx, rest);
  if (cmd === 'sessions') return cmdSessions(ctx, rest);
  if (cmd === 'vault') return cmdVault(ctx, rest, flags);
  if (cmd === 'voalle') return cmdVoalle(ctx, rest, flags);
  if (cmd === 'hub') return cmdHub(ctx, rest, flags);
  if (cmd === 'api-key') return cmdApiKey(ctx, rest, flags);
  if (cmd === 'olt') return cmdOlt(ctx, rest, flags);
  if (cmd === 'backup') return cmdBackup(ctx, rest);
  if (cmd === 'service') return cmdService(ctx, rest);
  throw new Error(`Comando desconhecido: ${cmd} (use "parksnm-ctl help")`);
}

main().catch((err) => {
  console.error(`[ERRO] ${err?.message || err}`);
  process.exit(1);
});
