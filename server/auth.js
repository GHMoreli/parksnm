const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client: SshClient } = require('ssh2');
const { getSqliteStore } = require('./sqliteStore');

const MAX_AUTH_FAILURES = 10;
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const PERSISTENT_SESSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias sliding TTL

const PARKS_SSH_ALGORITHMS = {
  kex: [
    'curve25519-sha256',
    'ecdh-sha2-nistp256',
    'diffie-hellman-group14-sha256',
    'diffie-hellman-group14-sha1',
    'diffie-hellman-group1-sha1'
  ],
  cipher: [
    'aes128-ctr',
    'aes192-ctr',
    'aes256-ctr',
    'aes128-gcm@openssh.com',
    'aes256-gcm@openssh.com',
    'aes128-cbc',
    '3des-cbc'
  ]
};

function extractClientIp(req) {
  if (!req) return '';
  const raw = String(req.socket?.remoteAddress || req.ip || '').trim();
  return raw.replace(/^::ffff:/i, '');
}

function isPrivateLanIpv4(ip) {
  const clean = String(ip || '').trim().replace(/^::ffff:/i, '');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function pickPreferredLanIp(reportedLanIp, socketIp) {
  const rep = String(reportedLanIp || '').trim().replace(/^::ffff:/i, '');
  const sock = String(socketIp || '').trim().replace(/^::ffff:/i, '');
  if (isPrivateLanIpv4(rep)) return rep;
  if (isPrivateLanIpv4(sock)) return sock;
  return rep || sock;
}

function isLocalLoopback(ip) {
  const clean = String(ip || '').trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

function isPrivilegedRole(originRole) {
  const r = String(originRole || '').trim().toLowerCase();
  return r !== 'client' && r !== 'client-failover-admin' && r !== 'backup' && r !== 'web';
}

function hasNocPrivilege(sess) {
  if (!sess) return false;
  const prof = String(typeof sess.profile === 'string' ? sess.profile : sess.profile?.name || '')
    .trim()
    .toLowerCase();
  if (prof === 'readonly' || prof === 'field_tech' || prof === 'operator') return false;
  if (prof === 'noc' || prof === 'admin') return true;
  return isPrivilegedRole(sess.originRole);
}

function hasServerAdminPrivilege(sess) {
  if (!sess) return false;
  const prof = String(typeof sess.profile === 'string' ? sess.profile : sess.profile?.name || '')
    .trim()
    .toLowerCase();
  if (prof === 'readonly' || prof === 'field_tech' || prof === 'operator' || prof === 'noc') return false;
  if (prof === 'admin') return true;
  return isPrivilegedRole(sess.originRole);
}

function isFailoverEligible(sess) {
  if (!sess) return false;
  const prof = String(typeof sess.profile === 'string' ? sess.profile : sess.profile?.name || '')
    .trim()
    .toLowerCase();
  if (prof === 'noc' || prof === 'readonly' || prof === 'field_tech' || prof === 'operator') return false;
  if (prof === 'admin') return true;
  return isPrivilegedRole(sess.originRole);
}

function resolveOperatorProfile(username, originRole, cfg = {}) {
  const user = String(username || '').trim().toLowerCase();
  const orig = String(originRole || 'client').trim().toLowerCase();
  const ac = cfg?.accessControl && typeof cfg.accessControl === 'object' ? cfg.accessControl : {};
  const map = ac.userProfiles && typeof ac.userProfiles === 'object' ? ac.userProfiles : {};
  const mapped = user ? String(map[user] || '').trim().toLowerCase() : '';
  if (['readonly', 'field_tech', 'operator', 'noc', 'admin'].includes(mapped)) {
    return mapped;
  }
  if (isPrivilegedRole(orig) && orig !== 'backup') {
    return 'admin';
  }
  const def = String(ac.defaultProfile || 'operator').trim().toLowerCase();
  return ['readonly', 'field_tech', 'operator', 'noc', 'admin'].includes(def) ? def : 'operator';
}

function sanitizeOperator(sess) {
  if (!sess) return null;
  const profile = sess.profile || (isPrivilegedRole(sess.originRole) ? 'admin' : 'operator');
  const normalizedSess = { ...sess, profile };
  const canWrite = profile !== 'readonly';
  const canUseAdvancedTools = hasNocPrivilege(normalizedSess);
  const canManageServer = hasServerAdminPrivilege(normalizedSess);
  const failoverEligible = isFailoverEligible(normalizedSess);
  return {
    username: sess.username,
    nodeId: sess.nodeId || '',
    rememberMe: sess.rememberMe !== false,
    clientIp: sess.clientIp,
    workstationHost: sess.workstationHost,
    workstationUser: sess.workstationUser,
    originRole: sess.originRole,
    profile,
    canWrite,
    isNoc: profile === 'noc',
    isAdmin: canManageServer,
    canUseAdvancedTools,
    canUseSsh: canUseAdvancedTools,
    canManageServer,
    failoverEligible,
    validatedOnOltId: sess.validatedOnOltId,
    validatedOnOltName: sess.validatedOnOltName,
    tokenPrefix: sess.token ? String(sess.token).slice(0, 12) : '',
    lastSeenAt: sess.lastSeenAt || sess.createdAt,
    createdAt: sess.createdAt,
    expiresAt: new Date(sess.expiresAt).toISOString()
  };
}

class OperatorAuthManager {
  constructor({
    getConfig,
    getOlts,
    getOltStates = null,
    auditLogger = null,
    dataDir = '',
    getMachineSecret = null,
    onBeforeVerifyOlt = null,
    serverRole = 'admin',
    hasValidClusterToken = null,
    onSessionRevoked = null
  }) {
    this.getConfig = getConfig;
    this.getOlts = getOlts;
    this.getOltStates = typeof getOltStates === 'function' ? getOltStates : () => ({});
    this.auditLogger = auditLogger;
    this.dataDir = dataDir || '';
    this.serverRole = String(serverRole || 'admin').trim().toLowerCase();
    this.hasValidClusterToken = typeof hasValidClusterToken === 'function' ? hasValidClusterToken : null;
    this.onSessionRevoked = typeof onSessionRevoked === 'function' ? onSessionRevoked : null;
    this._cachedSecret = '';
    this._cachedKey = null;
    this.getMachineSecret =
      typeof getMachineSecret === 'function'
        ? getMachineSecret
        : () => 'parksnm-operator-sessions-fallback';
    this.onBeforeVerifyOlt = typeof onBeforeVerifyOlt === 'function' ? onBeforeVerifyOlt : null;
    this.sessions = new Map(); // token -> session (sincronizado em sessions.enc AES-256-GCM)
    this.failuresByIp = new Map();
    this._saveTimer = null;
    this._sqlite = this.dataDir ? getSqliteStore(this.dataDir) : null;
    this._knownUsersCache = new Map();
    this._loadKnownUsersFallback();
    this._backfillKnownUsersFromAudit();
    this._loadSessionsFromDisk();
  }

  _knownUsersFallbackPath() {
    return this.dataDir ? path.join(this.dataDir, 'known-users.json') : '';
  }

  _loadKnownUsersFallback() {
    if (this._sqlite?.available) return;
    const fp = this._knownUsersFallbackPath();
    if (!fp || !fs.existsSync(fp)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const u of parsed) {
          if (u?.username) this._knownUsersCache.set(String(u.username).toLowerCase(), u);
        }
      }
    } catch {}
  }

  _saveKnownUsersFallback() {
    if (this._sqlite?.available) return;
    const fp = this._knownUsersFallbackPath();
    if (!fp) return;
    try {
      const dir = path.dirname(fp);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${fp}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Array.from(this._knownUsersCache.values()), null, 2), 'utf8');
      if (process.platform !== 'win32') {
        try { fs.chmodSync(tmp, 0o600); } catch {}
      }
      fs.renameSync(tmp, fp);
    } catch {}
  }

  _backfillKnownUsersFromAudit() {
    try {
      if (!this.auditLogger?.query) return;
      const hist = this.auditLogger.query({ category: 'auth', limit: 1500 })?.entries || [];
      for (const e of hist) {
        if (e?.action !== 'AUTH_LOGIN' || e?.status !== 'ok') continue;
        const uname = String(e.actorUser || '').trim().toLowerCase();
        if (!uname) continue;
        if (this.getKnownUser(uname)) continue;
        this._recordKnownUserLogin({
          username: uname,
          originRole: e.originRole || 'client',
          clientIp: e.clientIp || '',
          workstationHost: e.workstationHost || '',
          workstationUser: e.workstationUser || '',
          validatedOnOltName: e.oltName || '',
          ts: e.ts || new Date().toISOString(),
          incrementCount: false
        });
      }
    } catch {}
  }

  _recordKnownUserLogin({
    username,
    originRole = 'client',
    clientIp = '',
    workstationHost = '',
    workstationUser = '',
    validatedOnOltName = '',
    ts = new Date().toISOString(),
    incrementCount = true
  }) {
    const uname = String(username || '').trim().toLowerCase().slice(0, 64);
    if (!uname) return null;
    if (this._sqlite?.available) {
      return this._sqlite.upsertKnownUserLogin({
        username: uname,
        originRole,
        clientIp,
        workstationHost,
        workstationUser,
        validatedOnOltName,
        ts,
        incrementCount
      });
    }
    const prev = this._knownUsersCache.get(uname);
    const next = {
      username: uname,
      displayName: prev?.displayName || uname,
      firstLoginAt: prev?.firstLoginAt || ts,
      lastLoginAt: ts > (prev?.lastLoginAt || '') ? ts : prev?.lastLoginAt || ts,
      loginCount: prev ? Number(prev.loginCount || 0) + (incrementCount ? 1 : 0) : 1,
      lastOriginRole: originRole || prev?.lastOriginRole || 'client',
      lastClientIp: clientIp || prev?.lastClientIp || '',
      lastWorkstationHost: workstationHost || prev?.lastWorkstationHost || '',
      lastWorkstationUser: workstationUser || prev?.lastWorkstationUser || '',
      lastValidatedOlt: validatedOnOltName || prev?.lastValidatedOlt || '',
      accessStatus: prev?.accessStatus || 'active',
      notes: prev?.notes || '',
      updatedBy: prev?.updatedBy || '',
      updatedAt: ts
    };
    this._knownUsersCache.set(uname, next);
    this._saveKnownUsersFallback();
    return next;
  }

  getKnownUser(username) {
    const uname = String(username || '').trim().toLowerCase().slice(0, 64);
    if (!uname) return null;
    if (this._sqlite?.available) {
      return this._sqlite.getKnownUser(uname);
    }
    return this._knownUsersCache.get(uname) || null;
  }

  listKnownUsers() {
    if (this._sqlite?.available) {
      return this._sqlite.listKnownUsers();
    }
    return Array.from(this._knownUsersCache.values()).sort((a, b) =>
      String(b.lastLoginAt || '').localeCompare(String(a.lastLoginAt || ''))
    );
  }

  updateKnownUser(username, patch = {}) {
    const uname = String(username || '').trim().toLowerCase().slice(0, 64);
    if (!uname) return null;
    const validStatuses = new Set(['active', 'whitelisted', 'blacklisted', 'suspended']);
    const cleanPatch = {
      ...(patch.accessStatus && validStatuses.has(String(patch.accessStatus).toLowerCase())
        ? { accessStatus: String(patch.accessStatus).toLowerCase() }
        : {}),
      ...(patch.displayName !== undefined ? { displayName: String(patch.displayName || '').trim().slice(0, 80) } : {}),
      ...(patch.notes !== undefined ? { notes: String(patch.notes || '').trim().slice(0, 300) } : {}),
      ...(patch.updatedBy !== undefined ? { updatedBy: String(patch.updatedBy || '').trim().slice(0, 64) } : {})
    };
    if (this._sqlite?.available) {
      return this._sqlite.updateKnownUserAccess(uname, cleanPatch);
    }
    const nowIso = new Date().toISOString();
    const prev = this._knownUsersCache.get(uname) || {
      username: uname,
      displayName: uname,
      firstLoginAt: nowIso,
      lastLoginAt: nowIso,
      loginCount: 0,
      lastOriginRole: '',
      lastClientIp: '',
      lastWorkstationHost: '',
      lastWorkstationUser: '',
      lastValidatedOlt: '',
      accessStatus: 'active',
      notes: ''
    };
    const next = { ...prev, ...cleanPatch, updatedAt: nowIso };
    this._knownUsersCache.set(uname, next);
    this._saveKnownUsersFallback();
    return next;
  }

  _sessionsFilePath() {
    return this.dataDir ? path.join(this.dataDir, 'sessions.enc') : '';
  }

  _deriveSessionsKey() {
    const secret = String(this.getMachineSecret() || 'parksnm-operator-sessions-fallback');
    if (this._cachedKey && this._cachedSecret === secret) {
      return this._cachedKey;
    }
    this._cachedSecret = secret;
    this._cachedKey = crypto.scryptSync(secret, 'parksnm-sessions-v1', 32);
    return this._cachedKey;
  }

  _loadSessionsFromDisk() {
    const filePath = this._sessionsFilePath();
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const raw = String(fs.readFileSync(filePath, 'utf8') || '').trim();
      if (!raw.startsWith('v1:')) return;
      const parts = raw.split(':');
      if (parts.length !== 4) return;
      const iv = Buffer.from(parts[1], 'hex');
      const tag = Buffer.from(parts[2], 'hex');
      const ciphertext = Buffer.from(parts[3], 'hex');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this._deriveSessionsKey(), iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain);
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const item of parsed) {
        if (
          item &&
          typeof item === 'object' &&
          item.token &&
          item.username &&
          item.password &&
          Number(item.expiresAt) > now
        ) {
          this.sessions.set(String(item.token), item);
        }
      }
    } catch {}
  }

  _saveSessionsToDisk(immediate = false) {
    const filePath = this._sessionsFilePath();
    if (!filePath) return;
    const writeNow = () => {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const now = Date.now();
        const active = [];
        for (const sess of this.sessions.values()) {
          if (sess && sess.expiresAt > now) {
            active.push(sess);
          }
        }
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this._deriveSessionsKey(), iv);
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(active), 'utf8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        const envelope = `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
        const tmp = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, envelope, 'utf8');
        fs.renameSync(tmp, filePath);
        const nowBak = Date.now();
        if (!this._lastSessionsBakMs || nowBak - this._lastSessionsBakMs >= 15 * 60 * 1000) {
          this._lastSessionsBakMs = nowBak;
          try {
            const { rotateConfigBackupSnapshot } = require('./store');
            rotateConfigBackupSnapshot('sessions', filePath, 10, 0);
          } catch {}
        }
      } catch {}
    };

    if (immediate) {
      writeNow();
      return;
    }
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(writeNow, 400);
    if (typeof this._saveTimer.unref === 'function') this._saveTimer.unref();
  }

  flushSessionsToDisk() {
    this._saveSessionsToDisk(true);
  }

  _idleMs() {
    const min = Number(this.getConfig()?.audit?.sessionIdleMin || 480);
    const clamped = Number.isFinite(min) ? Math.min(1440, Math.max(15, min)) : 480;
    return clamped * 60 * 1000;
  }

  _ttlForSession(sess) {
    const priv = isPrivilegedRole(sess?.originRole);
    return sess?.rememberMe !== false || priv ? PERSISTENT_SESSION_MS : this._idleMs();
  }

  extractToken(req) {
    if (!req) return '';
    const hdr = String(req.headers?.['x-parksnm-session'] || '').trim();
    if (hdr) return hdr;
    const auth = String(req.headers?.authorization || '');
    if (auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim();
    }
    const q = typeof req.query?.sessionToken === 'string' ? req.query.sessionToken.trim() : '';
    return q;
  }

  getSessionFromToken(token) {
    const clean = String(token || '').trim();
    if (!clean) return null;
    const sess = this.sessions.get(clean);
    if (!sess) return null;
    const now = Date.now();
    if (sess.expiresAt <= now) {
      this.sessions.delete(clean);
      this._saveSessionsToDisk(false);
      try {
        this.onSessionRevoked?.(clean, sess, 'Sessão expirada');
      } catch {}
      return null;
    }
    sess.lastSeenAt = new Date(now).toISOString();
    sess.expiresAt = now + this._ttlForSession(sess);
    this._saveSessionsToDisk(false);
    return sess;
  }

  getSessionFromRequest(req) {
    const tok = this.extractToken(req);
    const sess = this.getSessionFromToken(tok);
    if (sess) {
      const known = this.getKnownUser(sess.username);
      if (known && (known.accessStatus === 'blacklisted' || known.accessStatus === 'suspended')) {
        this.sessions.delete(tok);
        this._saveSessionsToDisk(true);
        try {
          this.onSessionRevoked?.(tok, sess, `Acesso bloqueado (${known.accessStatus})`);
        } catch {}
        return null;
      }
      sess.profile = resolveOperatorProfile(sess.username, sess.originRole, this.getConfig());
      sess.accessStatus = known?.accessStatus || 'active';
      if (req) {
        const hdrNode = String(req.headers?.['x-parksnm-node-id'] || req.query?.nodeId || '').trim().slice(0, 80);
        if (
          hdrNode &&
          sess.nodeId &&
          sess.nodeId !== hdrNode &&
          !isPrivilegedRole(sess.originRole) &&
          !hasServerAdminPrivilege(sess)
        ) {
          return null;
        }
      }
    }
    return sess;
  }

  resolveEffectiveOriginRole(req, requestedRole) {
    const raw = String(requestedRole || 'client').trim().toLowerCase().slice(0, 24);
    const clientModeHdr = String(req?.headers?.['x-parksnm-client-mode'] || '').trim().toLowerCase();
    const ip = extractClientIp(req);
    const local = isLocalLoopback(ip);
    const pairedTokenOk = Boolean(this.hasValidClusterToken && this.hasValidClusterToken(req));

    if (this.serverRole === 'backup') {
      return 'backup';
    }
    if (clientModeHdr === 'web' || raw === 'web') {
      return 'web';
    }
    if (raw === 'client' || raw === 'client-failover-admin') {
      return raw;
    }
    if (raw === 'admin') {
      if ((local && this.serverRole === 'admin') || pairedTokenOk) {
        return 'admin';
      }
      return 'client';
    }
    if (raw === 'server') {
      if (local && this.serverRole === 'server') {
        return 'server';
      }
      return 'client';
    }
    if (local && (this.serverRole === 'server' || this.serverRole === 'admin')) {
      return this.serverRole;
    }
    return 'client';
  }

  verifySshLoginOnOlt(olt, username, password, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const conn = new SshClient();
      let settled = false;
      const done = (result, closeDelayMs = 0) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          conn.end();
        } catch {}
        const destroyTimer = setTimeout(() => {
          try {
            conn.destroy();
          } catch {}
        }, 400);
        if (typeof destroyTimer.unref === 'function') destroyTimer.unref();
        if (closeDelayMs > 0) {
          setTimeout(() => resolve(result), closeDelayMs);
        } else {
          resolve(result);
        }
      };

      const timer = setTimeout(() => {
        done({ ok: false, kind: 'unreachable', message: `Timeout SSH em ${olt.host}:${olt.port || 22}` });
      }, timeoutMs);

      conn.on('ready', () => {
        done({ ok: true }, 120);
      });

      conn.on('error', (err) => {
        const msg = String(err?.message || 'Erro SSH');
        const isAuthFail =
          err?.level === 'client-authentication' ||
          /auth|authentication|all configured authentication methods failed|denied/i.test(msg);
        done({
          ok: false,
          kind: isAuthFail ? 'auth_failed' : 'unreachable',
          message: msg
        });
      });

      conn.on('close', () => {
        done({ ok: false, kind: 'unreachable', message: 'Conexão encerrada antes da autenticação.' });
      });

      try {
        conn.connect({
          host: String(olt.host || '').trim(),
          port: parseInt(olt.port || '22', 10) || 22,
          username,
          password,
          readyTimeout: timeoutMs,
          algorithms: PARKS_SSH_ALGORITHMS
        });
      } catch (err) {
        done({ ok: false, kind: 'unreachable', message: String(err?.message || err) });
      }
    });
  }

  async login({
    req,
    username,
    password,
    oltId = '',
    workstationHost = '',
    workstationUser = '',
    workstationIp = '',
    originRole = 'client',
    nodeId = '',
    rememberMe = true,
    forceTakeover = false
  }) {
    const socketIp = extractClientIp(req);
    const lanIp = String(workstationIp || '').trim().replace(/^::ffff:/i, '').slice(0, 64);
    const clientIp = pickPreferredLanIp(lanIp, socketIp);
    const now = Date.now();
    let tracker = this.failuresByIp.get(socketIp);
    if (tracker && tracker.resetAt <= now) {
      this.failuresByIp.delete(socketIp);
      tracker = null;
    }
    if (tracker && tracker.count >= MAX_AUTH_FAILURES) {
      return {
        ok: false,
        statusCode: 429,
        message: 'Muitas tentativas de login inválidas. Aguarde alguns minutos.'
      };
    }

    const user = String(username || '').trim();
    const pass = String(password || '');
    const wsHost = String(workstationHost || '').trim().slice(0, 80);
    const wsUser = String(workstationUser || '').trim().slice(0, 80);
    const orig = this.resolveEffectiveOriginRole(req, originRole);

    if (!user || !pass) {
      return {
        ok: false,
        statusCode: 400,
        message: 'Informe seu usuário e senha SSH pessoais.'
      };
    }

    const cfg = this.getConfig() || {};
    const knownUser = this.getKnownUser(user);
    if (knownUser && (knownUser.accessStatus === 'blacklisted' || knownUser.accessStatus === 'suspended')) {
      this.auditLogger?.record({
        category: 'auth',
        action: 'AUTH_LOGIN_BLOCKED',
        status: 'blocked',
        actorUser: user,
        sshAccountUsed: user,
        clientIp,
        workstationHost: wsHost,
        workstationUser: wsUser,
        originRole: orig,
        summary: `Login bloqueado (${knownUser.accessStatus}) para operador ${user}`
      });
      return {
        ok: false,
        statusCode: 403,
        code: 'USER_BLACKLISTED',
        message: 'Acesso negado: este usuário está bloqueado (blacklist/suspenso) pelo administrador do ParksNM.'
      };
    }

    const plannedProfile = resolveOperatorProfile(user, orig, cfg);
    if (
      cfg.accessControl?.whitelistMode === true &&
      !isPrivilegedRole(orig) &&
      plannedProfile !== 'admin' &&
      knownUser?.accessStatus !== 'whitelisted'
    ) {
      this.auditLogger?.record({
        category: 'auth',
        action: 'AUTH_LOGIN_BLOCKED',
        status: 'blocked',
        actorUser: user,
        sshAccountUsed: user,
        clientIp,
        workstationHost: wsHost,
        workstationUser: wsUser,
        originRole: orig,
        summary: `Login bloqueado (modo whitelist ativo) para usuário ${user}`
      });
      return {
        ok: false,
        statusCode: 403,
        code: 'USER_NOT_WHITELISTED',
        message: 'Modo Whitelist ativo: solicite ao Administrador a liberação do seu usuário para acessar o ParksNM.'
      };
    }

    const uniUser = String(cfg.universalUsername || '').trim();
    const blockUniversal = cfg.audit?.blockUniversalAsOperator !== false;
    if (blockUniversal && uniUser && user.toLowerCase() === uniUser.toLowerCase()) {
      this.auditLogger?.record({
        category: 'auth',
        action: 'AUTH_LOGIN_FAILED',
        status: 'blocked',
        actorUser: user,
        sshAccountUsed: user,
        clientIp,
        workstationHost: wsHost,
        workstationUser: wsUser,
        originRole: orig,
        summary: 'Tentativa bloqueada de login usando a conta SSH padrão do servidor',
        detail: 'Conta universal é restrita à coleta passiva de leitura.'
      });
      return {
        ok: false,
        statusCode: 403,
        message: 'A conta SSH padrão do servidor é restrita à coleta passiva. Utilize seu usuário e senha SSH pessoais.'
      };
    }

    const allOlts = (this.getOlts() || []).filter((o) => o && o.host);
    let candidates = [];
    if (oltId) {
      const exact = allOlts.find((o) => o.id === oltId);
      if (!exact) {
        return { ok: false, statusCode: 404, message: 'OLT selecionada não encontrada.' };
      }
      candidates = [exact];
    } else {
      const states = this.getOltStates() || {};
      candidates = [...allOlts].sort((a, b) => {
        const sa = states[a.id]?.status;
        const sb = states[b.id]?.status;
        const score = (s) => (s === 'online' ? 0 : s === 'degraded' ? 1 : 2);
        return score(sa) - score(sb);
      });
    }

    if (candidates.length === 0) {
      return {
        ok: false,
        statusCode: 503,
        message: 'Nenhuma OLT cadastrada para validar suas credenciais SSH.'
      };
    }

    let validatedOlt = null;
    let lastAuthErr = null;
    let lastNetErr = null;
    const maxAttempts = Math.min(5, candidates.length);

    for (let i = 0; i < maxAttempts; i += 1) {
      const olt = candidates[i];
      if (this.onBeforeVerifyOlt) {
        try {
          await this.onBeforeVerifyOlt(olt);
        } catch {}
      }
      const res = await this.verifySshLoginOnOlt(
        olt,
        user,
        pass,
        Math.max(12000, Math.min(20000, Number(cfg.sshTimeoutMs) || 15000))
      );
      if (res.ok) {
        validatedOlt = olt;
        break;
      }
      if (res.kind === 'auth_failed') {
        lastAuthErr = { olt, message: res.message };
        break;
      }
      lastNetErr = { olt, message: res.message };
    }

    if (!validatedOlt) {
      const cur = tracker || { count: 0, resetAt: now + AUTH_WINDOW_MS };
      cur.count += 1;
      this.failuresByIp.set(clientIp, cur);

      if (lastAuthErr) {
        this.auditLogger?.record({
          category: 'auth',
          action: 'AUTH_LOGIN_FAILED',
          status: 'error',
          actorUser: user,
          sshAccountUsed: user,
          clientIp,
          workstationHost: wsHost,
          workstationUser: wsUser,
          originRole: orig,
          oltId: lastAuthErr.olt.id,
          oltName: lastAuthErr.olt.name,
          oltHost: lastAuthErr.olt.host,
          summary: `Credenciais SSH pessoais recusadas na OLT ${lastAuthErr.olt.name}`,
          detail: lastAuthErr.message
        });
        return {
          ok: false,
          statusCode: 401,
          message: `Usuário ou senha SSH recusados pela OLT (${lastAuthErr.olt.name}).`
        };
      }

      this.auditLogger?.record({
        category: 'auth',
        action: 'AUTH_LOGIN_FAILED',
        status: 'error',
        actorUser: user,
        sshAccountUsed: user,
        clientIp,
        workstationHost: wsHost,
        workstationUser: wsUser,
        originRole: orig,
        oltId: lastNetErr?.olt?.id || '',
        oltName: lastNetErr?.olt?.name || '',
        oltHost: lastNetErr?.olt?.host || '',
        summary: 'Nenhuma OLT acessível para validar credenciais SSH pessoais',
        detail: lastNetErr?.message || 'OLTs inacessíveis'
      });
      return {
        ok: false,
        statusCode: 503,
        message: 'Nenhuma OLT acessível na rede para validar seu usuário e senha SSH no momento.'
      };
    }

    this.failuresByIp.delete(clientIp);
    const cleanNodeId = String(nodeId || req?.headers?.['x-parksnm-node-id'] || '').trim().slice(0, 80);
    const privRole = isPrivilegedRole(orig);
    const singleOperatorScope = !privRole || this.serverRole === 'backup';
    const remember = rememberMe !== false || privRole;

    const conflicting = [];
    for (const [oldTok, oldSess] of this.sessions.entries()) {
      if (!oldSess || oldSess.expiresAt <= now) continue;
      if (this.serverRole === 'backup') {
        conflicting.push([oldTok, oldSess]);
        continue;
      }
      if (singleOperatorScope) {
        const sameNode = Boolean(cleanNodeId && oldSess.nodeId && oldSess.nodeId === cleanNodeId);
        const sameNonLocalClientIp = Boolean(
          orig !== 'web' &&
            oldSess.originRole !== 'web' &&
            clientIp &&
            !isLocalLoopback(clientIp) &&
            oldSess.clientIp === clientIp &&
            !isPrivilegedRole(oldSess.originRole)
        );
        if (sameNode || sameNonLocalClientIp) {
          conflicting.push([oldTok, oldSess]);
        }
      } else if (cleanNodeId && oldSess.nodeId === cleanNodeId && String(oldSess.username || '').toLowerCase() === user.toLowerCase()) {
        // Exceção controlada Admin/Server: mantém sessões paralelas de outros operadores; substitui apenas o mesmo operador+nodeId
        conflicting.push([oldTok, oldSess]);
      }
    }

    if (singleOperatorScope && !forceTakeover) {
      const other = conflicting.find(
        ([, s]) => String(s.username || '').toLowerCase() !== user.toLowerCase()
      );
      if (other) {
        const [, otherSess] = other;
        this.auditLogger?.record({
          category: 'auth',
          action: 'AUTH_CONCURRENT_BLOCKED',
          status: 'blocked',
          actorUser: user,
          sshAccountUsed: user,
          clientIp,
          workstationHost: wsHost,
          workstationUser: wsUser,
          originRole: orig,
          summary: `Sessão simultânea bloqueada para ${user}; estação já conectada como ${otherSess.username}`
        });
        return {
          ok: false,
          statusCode: 409,
          code: 'OPERATOR_SESSION_ACTIVE',
          activeOperator: otherSess.username,
          message: `Esta estação já possui uma sessão SSH ativa com o operador "${otherSess.username}". Encerre a sessão atual ou confirme para assumir o controle.`
        };
      }
    }

    for (const [oldTok, oldSess] of conflicting) {
      this.sessions.delete(oldTok);
      try {
        const reason =
          String(oldSess.username || '').toLowerCase() === user.toLowerCase()
            ? 'Substituída por novo login'
            : `Sessão assumida por ${user}`;
        this.onSessionRevoked?.(oldTok, oldSess, reason);
      } catch {}
    }
    const token = crypto.randomBytes(32).toString('hex');
    const profile = resolveOperatorProfile(user, orig, cfg);
    const sess = {
      token,
      username: user,
      password: pass,
      nodeId: cleanNodeId,
      rememberMe: remember,
      clientIp,
      lanIp: isPrivateLanIpv4(lanIp) ? lanIp : '',
      remoteIp: socketIp,
      workstationHost: wsHost,
      workstationUser: wsUser,
      originRole: orig,
      profile,
      validatedOnOltId: validatedOlt.id,
      validatedOnOltName: validatedOlt.name,
      validatedOnOltHost: validatedOlt.host,
      createdAt: new Date(now).toISOString(),
      lastSeenAt: new Date(now).toISOString(),
      expiresAt: now + (remember ? PERSISTENT_SESSION_MS : this._idleMs())
    };
    this.sessions.set(token, sess);
    this._saveSessionsToDisk(true);
    this._recordKnownUserLogin({
      username: user,
      originRole: orig,
      clientIp,
      workstationHost: wsHost,
      workstationUser: wsUser,
      validatedOnOltName: validatedOlt.name,
      ts: sess.createdAt,
      incrementCount: true
    });

    this.auditLogger?.record({
      category: 'auth',
      action: 'AUTH_LOGIN',
      status: 'ok',
      actorUser: user,
      sshAccountUsed: user,
      clientIp,
      workstationHost: wsHost,
      workstationUser: wsUser,
      originRole: orig,
      oltId: validatedOlt.id,
      oltName: validatedOlt.name,
      oltHost: validatedOlt.host,
      summary: `Operador ${user} autenticado via SSH em ${validatedOlt.name}`
    });

    return { ok: true, token, operator: sanitizeOperator(sess) };
  }

  logout(token, req = null) {
    const clean = String(token || '').trim();
    const sess = clean ? this.sessions.get(clean) : null;
    if (clean) {
      this.sessions.delete(clean);
      this._saveSessionsToDisk(true);
      try {
        this.onSessionRevoked?.(clean, sess, 'Logout do operador');
      } catch {}
    }
    if (sess) {
      this.auditLogger?.record({
        category: 'auth',
        action: 'AUTH_LOGOUT',
        status: 'ok',
        actorUser: sess.username,
        sshAccountUsed: sess.username,
        clientIp: extractClientIp(req) || sess.clientIp,
        workstationHost: sess.workstationHost,
        workstationUser: sess.workstationUser,
        originRole: sess.originRole,
        summary: `Operador ${sess.username} encerrou a sessão`
      });
    }
    return { ok: true };
  }

  findSessionForNode(nodeId, ip = '') {
    const now = Date.now();
    const cleanNode = String(nodeId || '').trim();
    const cleanIp = String(ip || '').trim();
    let fallbackByIp = null;
    for (const sess of this.sessions.values()) {
      if (!sess || sess.expiresAt <= now) continue;
      if (cleanNode && sess.nodeId === cleanNode) {
        return sess;
      }
      if (!sess.nodeId && cleanIp && sess.clientIp === cleanIp && !fallbackByIp) {
        fallbackByIp = sess;
      }
    }
    return fallbackByIp;
  }

  listActiveSessions() {
    const now = Date.now();
    const out = [];
    for (const sess of this.sessions.values()) {
      if (sess && sess.expiresAt > now) out.push(sess);
    }
    return out;
  }

  revokeByNodeId(targetNodeId, targetIp = '', excludeToken = '') {
    const cleanNode = String(targetNodeId || '').trim();
    const cleanIp = String(targetIp || '').trim();
    const users = [];
    const revokedPairs = [];
    let count = 0;
    for (const [tok, sess] of this.sessions.entries()) {
      if (excludeToken && tok === excludeToken) continue;
      const matchNode = Boolean(cleanNode && sess.nodeId === cleanNode);
      const matchIp = Boolean(!sess.nodeId && cleanIp && sess.clientIp === cleanIp);
      if (matchNode || matchIp) {
        if (sess.username && !users.includes(sess.username)) users.push(sess.username);
        this.sessions.delete(tok);
        revokedPairs.push([tok, sess]);
        count += 1;
      }
    }
    if (count === 0 && cleanIp && !isLocalLoopback(cleanIp)) {
      for (const [tok, sess] of this.sessions.entries()) {
        if (excludeToken && tok === excludeToken) continue;
        if (sess.clientIp === cleanIp && String(sess.originRole || '').toLowerCase() === 'client') {
          if (sess.username && !users.includes(sess.username)) users.push(sess.username);
          this.sessions.delete(tok);
          revokedPairs.push([tok, sess]);
          count += 1;
        }
      }
    }
    if (count > 0) {
      this._saveSessionsToDisk(true);
      for (const [revTok, revSess] of revokedPairs) {
        try {
          this.onSessionRevoked?.(revTok, revSess, 'Sessão encerrada pelo servidor/admin');
        } catch {}
      }
    }
    return { count, users };
  }

  resolveOperatorProfile(username, originRole) {
    return resolveOperatorProfile(username, originRole, this.getConfig() || {});
  }

  requireOperator(req, res, next) {
    const cfg = this.getConfig() || {};
    const sess = this.getSessionFromRequest(req);
    if (!sess) {
      if (!cfg.initialized && req.method === 'GET') {
        return next();
      }
      return res.status(401).json({
        ok: false,
        authRequired: true,
        message: 'Autenticação SSH pessoal obrigatória.'
      });
    }
    req.operator = sess;
    req.actorCreds = {
      username: sess.username,
      password: sess.password,
      credSource: 'operator'
    };
    next();
  }
  requireWriteAccess(req, res, next) {
    return this.requireOperator(req, res, () => {
      const prof = String(req?.operator?.profile || 'operator').toLowerCase();
      if (prof === 'readonly') {
        try {
          this.auditLogger?.record({
            category: 'auth',
            action: 'RBAC_DENIED',
            status: 'blocked',
            actorUser: req.operator?.username || 'sistema',
            actorProfile: prof,
            clientIp: extractClientIp(req),
            workstationHost: req.operator?.workstationHost || '',
            workstationUser: req.operator?.workstationUser || '',
            originRole: req.operator?.originRole || 'client',
            summary: `Ação de escrita bloqueada para perfil ${prof} (${req.method} ${req.originalUrl})`
          });
        } catch {}
        return res.status(403).json({
          ok: false,
          code: 'READONLY_PROFILE',
          message: 'Perfil "RO (Somente Leitura)" não possui permissão para editar, provisionar ou remover ONUs.'
        });
      }
      next();
    });
  }

  requireNocOrAdmin(req, res, next) {
    return this.requireOperator(req, res, () => {
      if (!hasNocPrivilege(req.operator)) {
        const prof = String(req?.operator?.profile || 'operator').toLowerCase();
        try {
          this.auditLogger?.record({
            category: 'auth',
            action: 'RBAC_DENIED',
            status: 'blocked',
            actorUser: req.operator?.username || 'sistema',
            actorProfile: prof,
            clientIp: extractClientIp(req),
            workstationHost: req.operator?.workstationHost || '',
            workstationUser: req.operator?.workstationUser || '',
            originRole: req.operator?.originRole || 'client',
            summary: `Operação NOC/Admin negada para perfil ${prof} (${req.method} ${req.originalUrl})`
          });
        } catch {}
        return res.status(403).json({
          ok: false,
          code: 'NOC_OR_ADMIN_REQUIRED',
          message: 'Acesso restrito aos perfis NOC ou Admin para operações avançadas, manutenção em lote, SSH e contingência.'
        });
      }
      next();
    });
  }
}

module.exports = {
  OperatorAuthManager,
  sanitizeOperator,
  resolveOperatorProfile,
  extractClientIp,
  isPrivateLanIpv4,
  pickPreferredLanIp,
  isPrivilegedRole,
  hasNocPrivilege,
  hasServerAdminPrivilege,
  isFailoverEligible,
  PARKS_SSH_ALGORITHMS
};
