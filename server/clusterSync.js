const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { extractClientIp, hasServerAdminPrivilege, pickPreferredLanIp } = require('./auth');
const { verifyPortalPassword } = require('./store');
const { getCurrentManifest } = require('./releases');
const { writeCsvStream, makeExportFilename } = require('./csv');

const NODE_STALE_MS = 75 * 1000;
const NODE_PRUNE_MS = 5 * 60 * 1000;
const PAIR_MAX_FAILURES = 10;
const PAIR_WINDOW_MS = 5 * 60 * 1000;
const PASSIVE_SALT = 'parksnm-cluster-passive-v1';

function derivePassiveClusterKey(clusterToken) {
  return crypto.scryptSync(String(clusterToken || ''), PASSIVE_SALT, 32);
}

function encryptPassiveVault(plainObj, clusterToken) {
  const token = String(clusterToken || '').trim();
  if (!token || token.length < 16 || !plainObj || typeof plainObj !== 'object') return '';
  const key = derivePassiveClusterKey(token);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const json = JSON.stringify(plainObj);
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptPassiveVault(envelopeStr, clusterToken) {
  const raw = String(envelopeStr || '').trim();
  const token = String(clusterToken || '').trim();
  if (!raw || !token || token.length < 16 || !raw.startsWith('v1:')) return null;
  const parts = raw.split(':');
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const ciphertext = Buffer.from(parts[3], 'hex');
    const key = derivePassiveClusterKey(token);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function sha1Short(input) {
  return crypto.createHash('sha1').update(String(input || '')).digest('hex').slice(0, 14);
}

function timingSafeStrEqual(aStr, bStr) {
  const a = Buffer.from(String(aStr || ''), 'utf8');
  const b = Buffer.from(String(bStr || ''), 'utf8');
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

class ClusterSyncManager {
  constructor({
    dataDir,
    appVersion,
    role,
    getConfig,
    saveConfig,
    loadLayout,
    saveLayout,
    getServerInfo,
    poller,
    auditLogger,
    operatorAuth = null,
    disconnectNodeSsh = null,
    getActiveSshSessions = null,
    pushWsToNode = null,
    getPassiveSecretsPayload,
    reloadInventory,
    broadcastEvent
  }) {
    this.dataDir = dataDir;
    this.appVersion = appVersion;
    this.role = role;
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.loadLayout = loadLayout;
    this.saveLayout = saveLayout;
    this.getServerInfo = getServerInfo;
    this.poller = poller;
    this.auditLogger = auditLogger;
    this.operatorAuth = operatorAuth;
    this.disconnectNodeSsh = disconnectNodeSsh;
    this.getActiveSshSessions = getActiveSshSessions || (() => []);
    this.pushWsToNode = pushWsToNode;
    this.getPassiveSecretsPayload = getPassiveSecretsPayload;
    this.reloadInventory = reloadInventory;
    this.broadcastEvent = broadcastEvent;

    this.nodes = new Map();
    this.pairFailuresByIp = new Map();
    this.lastReconcileAt = null;
    this._gracePrevToken = '';
    this._gracePrevUntil = 0;
  }

  setNodeStandby(nodeId, ip = '', standby = false, clearOperator = false) {
    const cleanNode = String(nodeId || '').trim();
    const cleanIp = String(ip || '').trim();
    if (cleanNode && this.nodes.has(cleanNode)) {
      const cur = this.nodes.get(cleanNode);
      cur.standby = Boolean(standby);
      if (standby) cur.sshSessionsCount = 0;
      if (clearOperator) cur.operatorUser = '';
      return cur;
    }
    if (cleanIp) {
      for (const cur of this.nodes.values()) {
        if (cur.ip === cleanIp) {
          cur.standby = Boolean(standby);
          if (standby) cur.sshSessionsCount = 0;
          if (clearOperator) cur.operatorUser = '';
          return cur;
        }
      }
    }
    return null;
  }

  _pruneNodes() {
    const now = Date.now();
    for (const [id, node] of this.nodes.entries()) {
      if (now - node.lastSeenMs > NODE_PRUNE_MS) {
        this.nodes.delete(id);
      }
    }
  }

  getConnectedNodesCount() {
    this._pruneNodes();
    const now = Date.now();
    let count = 0;
    for (const node of this.nodes.values()) {
      if (now - node.lastSeenMs <= NODE_STALE_MS) count++;
    }
    return count;
  }

  getReplicationLagSec() {
    this._pruneNodes();
    const now = Date.now();
    let maxLagMs = 0;
    for (const node of this.nodes.values()) {
      if (now - node.lastSeenMs > NODE_STALE_MS) continue;
      const syncMs = Date.parse(node.lastSyncAt || node.lastSeenAt || '') || node.lastSeenMs || now;
      const lagMs = Math.max(0, now - syncMs);
      if (lagMs > maxLagMs) maxLagMs = lagMs;
    }
    return Math.round(maxLagMs / 1000);
  }

  listNodes() {
    this._pruneNodes();
    const now = Date.now();
    const byId = new Map();

    for (const n of this.nodes.values()) {
      const liveSess = this.operatorAuth?.findSessionForNode?.(n.nodeId, n.ip) || null;
      const preferredIp = pickPreferredLanIp(n.lanIp || liveSess?.lanIp || liveSess?.clientIp, n.ip);
      byId.set(n.nodeId, {
        nodeId: n.nodeId,
        role: n.role,
        hostname: n.hostname || liveSess?.workstationHost || preferredIp || 'estacao',
        ip: preferredIp,
        osUser: n.osUser || liveSess?.workstationUser || '',
        operatorUser: n.operatorUser || liveSess?.username || '',
        operatorProfile: n.operatorProfile || liveSess?.profile || '',
        failoverEligible:
          n.operatorProfile === 'noc' || liveSess?.profile === 'noc'
            ? false
            : n.failoverEligible !== undefined
            ? Boolean(n.failoverEligible)
            : n.role === 'admin' || n.role === 'server',
        standby: Boolean(n.standby),
        sshSessionsCount: Number(n.sshSessionsCount || 0),
        appVersion: n.appVersion,
        mode: n.mode,
        online: now - n.lastSeenMs <= NODE_STALE_MS,
        paired: Boolean(n.paired),
        firstSeenAt: n.firstSeenAt,
        lastSeenAt: n.lastSeenAt,
        lastSyncAt: n.lastSyncAt,
        syncOk: n.syncOk !== false,
        mirroredReleasesVersion: n.mirroredReleasesVersion || '',
        revisions: n.revisions || {}
      });
    }

    const activeSessions = this.operatorAuth?.listActiveSessions?.() || [];
    for (const sess of activeSessions) {
      const sid = String(sess.nodeId || '').trim();
      if (!sid || byId.has(sid)) continue;
      const lastMs = Date.parse(sess.lastSeenAt || sess.createdAt || '') || now;
      if (now - lastMs > NODE_PRUNE_MS) continue;
      const origRole = String(sess.originRole || 'client').toLowerCase();
      if (origRole === 'server') continue;
      byId.set(sid, {
        nodeId: sid,
        role: origRole.includes('admin') ? 'admin' : 'client',
        hostname: sess.workstationHost || pickPreferredLanIp(sess.lanIp, sess.clientIp) || 'Estação',
        ip: pickPreferredLanIp(sess.lanIp, sess.clientIp) || '',
        osUser: sess.workstationUser || '',
        operatorUser: sess.username || '',
        standby: false,
        sshSessionsCount: 0,
        appVersion: this.appVersion,
        mode: origRole,
        online: now - lastMs <= NODE_STALE_MS,
        paired: false,
        firstSeenAt: sess.createdAt,
        lastSeenAt: sess.lastSeenAt || sess.createdAt,
        lastSyncAt: sess.lastSeenAt || sess.createdAt,
        syncOk: true,
        mirroredReleasesVersion: '',
        revisions: {}
      });
    }

    return Array.from(byId.values()).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.role !== b.role) {
        if (a.role === 'admin') return -1;
        if (b.role === 'admin') return 1;
      }
      return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
    });
  }

  getRevisions() {
    const cfg = this.getConfig() || {};
    const layout = this.loadLayout() || {};
    const cacheData = this.poller?.cache?.data || {};
    const manifest = getCurrentManifest(this.dataDir, this.appVersion);

    const invSig = JSON.stringify({
      cityName: cfg.cityName || '',
      oltFilter: cfg.oltFilter || [],
      pingIntervalSec: cfg.pingIntervalSec || 30,
      autoRefreshMin: cfg.autoRefreshMin !== undefined ? cfg.autoRefreshMin : 5,
      idleTimeoutMin: cfg.idleTimeoutMin !== undefined ? cfg.idleTimeoutMin : 30,
      unconfRefreshSec: cfg.unconfRefreshSec !== undefined ? cfg.unconfRefreshSec : 180,
      sshTimeoutMs: cfg.sshTimeoutMs || 18000,
      snmpEnabled: cfg.snmpEnabled !== false,
      snmpPollSec: cfg.snmpPollSec || 45,
      presetsCustomized: Boolean(cfg.presetsCustomized),
      presets: Array.isArray(cfg.presets) ? cfg.presets : [],
      releaseRepoHash: cfg.releaseRepo?.passwordHash || '',
      customRepoUrl: cfg.releaseRepo?.customRepoUrl || '',
      audit: cfg.audit || {},
      cluster: cfg.cluster || {},
      universalUsername: cfg.universalUsername || '',
      hasUniPwd: Boolean(cfg.universalPassword),
      hasSnmpComm: Boolean(cfg.snmpCommunity),
      hasPassiveVault: Boolean(cfg.clusterPassiveVault),
      olts: (cfg.customOlts || []).map((o) => ({
        id: o.id,
        name: o.name,
        host: o.host,
        port: o.port || 22,
        originGroup: o.originGroup || '',
        username: o.username || '',
        notes: o.notes || '',
        hasPwd: Boolean(o.password)
      })),
      sshHosts: (cfg.sshHosts || []).map((h) => ({
        id: h.id,
        name: h.name,
        host: h.host,
        port: h.port || 22,
        username: h.username || ''
      }))
    });

    const cacheSig = Object.keys(cacheData)
      .sort()
      .map((id) => {
        const entry = cacheData[id] || {};
        const pons = entry.ponDetails ? Object.keys(entry.ponDetails).length : 0;
        return `${id}:${entry.updatedAt || ''}:${pons}`;
      })
      .join('|');

    const assetSig = Object.entries(manifest.assets || {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, a]) => `${k}:${a?.sha256 || ''}:${Boolean(a?.available)}`)
      .join('|');

    return {
      inventory: sha1Short(invSig),
      layout: sha1Short(JSON.stringify(layout)),
      cache: sha1Short(cacheSig || 'empty'),
      onuTracker: String(this.poller?.onuTracker?.getRevision?.() || 'empty'),
      audit: String(this.auditLogger?.getRevision?.() || 'empty'),
      releases: sha1Short(`${manifest.version}|${manifest.publishedAt || ''}|${assetSig}`)
    };
  }

  _extractClusterToken(req) {
    const hdr = String(req.headers?.['x-parksnm-cluster-token'] || '').trim();
    if (hdr) return hdr;
    const auth = String(req.headers?.authorization || '');
    if (auth.toLowerCase().startsWith('bearer ')) {
      return auth.slice(7).trim();
    }
    return '';
  }

  _hasValidClusterToken(req) {
    const cfg = this.getConfig() || {};
    const expected = String(cfg.releaseRepo?.clusterUpdateToken || '').trim();
    const presented = this._extractClusterToken(req);
    if (!presented) return false;
    if (expected && timingSafeStrEqual(presented, expected)) return true;
    if (this._gracePrevToken && Date.now() <= this._gracePrevUntil && timingSafeStrEqual(presented, this._gracePrevToken)) {
      return true;
    }
    return false;
  }

  _safeOltsForClient(cfg) {
    return (cfg.customOlts || []).map((o) => ({
      id: o.id,
      name: o.name,
      host: o.host,
      port: parseInt(o.port || '22', 10) || 22,
      originGroup: o.originGroup || '',
      username: '',
      notes: o.notes || ''
    }));
  }

  registerClusterRoutes(app, { requireOp }) {
    app.post('/api/cluster/pair', (req, res) => {
      const ip = extractClientIp(req);
      const now = Date.now();
      let tracker = this.pairFailuresByIp.get(ip);
      if (tracker && tracker.resetAt <= now) {
        this.pairFailuresByIp.delete(ip);
        tracker = null;
      }
      if (tracker && tracker.count >= PAIR_MAX_FAILURES) {
        return res.status(429).json({ ok: false, message: 'Muitas tentativas de pareamento. Aguarde alguns minutos.' });
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const nodeRole = String(body.role || '').trim().toLowerCase();
      if (nodeRole !== 'admin') {
        return res.status(403).json({
          ok: false,
          message: 'Pareamento de espelho completo é exclusivo para o nó Admin.'
        });
      }

      const password = String(body.password || '');
      const cfg = this.getConfig() || {};
      if (!verifyPortalPassword(password, cfg.releaseRepo)) {
        const cur = tracker || { count: 0, resetAt: now + PAIR_WINDOW_MS };
        cur.count += 1;
        this.pairFailuresByIp.set(ip, cur);
        this.auditLogger?.record({
          category: 'auth',
          action: 'CLUSTER_PAIR_FAILED',
          status: 'error',
          actorUser: String(body.hostname || 'admin').slice(0, 64),
          clientIp: ip,
          workstationHost: String(body.hostname || '').slice(0, 80),
          originRole: 'admin',
          summary: 'Tentativa de pareamento Admin com senha incorreta'
        });
        return res.status(401).json({ ok: false, message: 'Senha técnica do repositório inválida.' });
      }

      this.pairFailuresByIp.delete(ip);
      const clusterToken = String(cfg.releaseRepo?.clusterUpdateToken || '').trim();
      const nodeId = String(body.nodeId || '').trim().slice(0, 80);
      if (nodeId) {
        const prev = this.nodes.get(nodeId) || {};
        const lanIp = String(body.lanIp || prev.lanIp || '').trim().slice(0, 64);
        const preferredIp = pickPreferredLanIp(lanIp, ip);
        this.nodes.set(nodeId, {
          ...prev,
          nodeId,
          role: 'admin',
          hostname: String(body.hostname || prev.hostname || 'Admin').slice(0, 80),
          ip: preferredIp,
          lanIp,
          remoteIp: ip,
          appVersion: String(body.appVersion || prev.appVersion || '').slice(0, 32),
          mode: String(body.mode || prev.mode || 'admin_standby').slice(0, 32),
          paired: true,
          firstSeenAt: prev.firstSeenAt || new Date(now).toISOString(),
          lastSeenAt: new Date(now).toISOString(),
          lastSeenMs: now,
          lastSyncAt: prev.lastSyncAt || null,
          syncOk: true,
          mirroredReleasesVersion: prev.mirroredReleasesVersion || '',
          revisions: prev.revisions || {}
        });
      }

      this.auditLogger?.record({
        category: 'config_change',
        action: 'CLUSTER_PAIR',
        status: 'ok',
        actorUser: 'admin-cluster',
        clientIp: ip,
        workstationHost: String(body.hostname || '').slice(0, 80),
        originRole: 'admin',
        summary: `PC Admin ${body.hostname || ip} pareado para espelho completo`
      });

      res.json({
        ok: true,
        clusterToken,
        serverInfo: this.getServerInfo()
      });
    });

    app.post('/api/cluster/heartbeat', (req, res) => {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ip = extractClientIp(req);
      const nodeId = String(body.nodeId || `${body.hostname || ip}:${body.role || 'client'}`).trim().slice(0, 80);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const prev = this.nodes.get(nodeId) || {};
      const lanIp = String(body.lanIp || prev.lanIp || '').trim().slice(0, 64);
      const preferredIp = pickPreferredLanIp(lanIp, ip);
      const pairedNow = this._hasValidClusterToken(req) || Boolean(prev.paired);
      const pendingCommands = Array.isArray(prev.pendingCommands) ? [...prev.pendingCommands] : [];

      const operatorProfile =
        body.operatorProfile !== undefined
          ? String(body.operatorProfile || '').trim().toLowerCase().slice(0, 24)
          : String(prev.operatorProfile || '').trim().toLowerCase().slice(0, 24);
      const failoverEligible =
        operatorProfile === 'noc'
          ? false
          : body.failoverEligible !== undefined
          ? Boolean(body.failoverEligible) && operatorProfile !== 'noc'
          : prev.failoverEligible !== undefined
          ? Boolean(prev.failoverEligible)
          : String(body.role || prev.role || 'client').trim().toLowerCase() === 'admin';

      this.nodes.set(nodeId, {
        nodeId,
        role: String(body.role || prev.role || 'client').trim().slice(0, 24),
        hostname: String(body.hostname || prev.hostname || preferredIp || 'estacao').trim().slice(0, 80),
        ip: preferredIp,
        lanIp,
        remoteIp: ip,
        osUser: body.osUser !== undefined ? String(body.osUser || '').trim().slice(0, 80) : prev.osUser || '',
        operatorUser:
          body.operatorUser !== undefined
            ? String(body.operatorUser || '').trim().slice(0, 80)
            : prev.operatorUser || '',
        operatorProfile,
        failoverEligible,
        standby: body.standby !== undefined ? Boolean(body.standby) : Boolean(prev.standby),
        sshSessionsCount:
          body.sshSessionsCount !== undefined
            ? Math.max(0, parseInt(body.sshSessionsCount || '0', 10) || 0)
            : Number(prev.sshSessionsCount || 0),
        appVersion: String(body.appVersion || prev.appVersion || '').trim().slice(0, 32),
        mode: String(body.mode || prev.mode || '').trim().slice(0, 40),
        paired: pairedNow,
        firstSeenAt: prev.firstSeenAt || nowIso,
        lastSeenAt: nowIso,
        lastSeenMs: now,
        lastSyncAt: body.lastSyncAt ? String(body.lastSyncAt) : prev.lastSyncAt || nowIso,
        syncOk: body.syncOk !== undefined ? Boolean(body.syncOk) : true,
        mirroredReleasesVersion: String(body.mirroredReleasesVersion || prev.mirroredReleasesVersion || '').slice(0, 32),
        revisions: body.revisions && typeof body.revisions === 'object' ? body.revisions : prev.revisions || {},
        pendingCommands: []
      });

      res.json({
        ok: true,
        serverTime: nowIso,
        serverInfo: this.getServerInfo(),
        revisions: this.getRevisions(),
        commands: pendingCommands
      });
    });

    app.get('/api/cluster/nodes', requireOp, (req, res) => {
      const prof = String(req.operator?.profile || '').toLowerCase();
      if (!hasServerAdminPrivilege(req.operator) && prof !== 'noc') {
        return res.status(403).json({
          ok: false,
          message: 'Visualização do Cluster restrita aos perfis NOC, Admin e Servidor.'
        });
      }
      res.json({
        ok: true,
        serverInfo: {
          ...(this.getServerInfo() || {}),
          syncHealth: this.poller?.getSyncHealth?.() || null
        },
        revisions: this.getRevisions(),
        lastReconcileAt: this.lastReconcileAt,
        nodes: this.listNodes()
      });
    });

    app.get('/api/cluster/sessions/export.csv', requireOp, (req, res) => {
      if (!hasServerAdminPrivilege(req.operator)) {
        return res.status(403).json({
          ok: false,
          message: 'Exportação de sessões restrita às estações Admin e Servidor.'
        });
      }
      const q = req.query || {};
      const scope = String(q.scope || 'stations').trim().toLowerCase();
      if (scope === 'active_sessions') {
        const activeOps = this.operatorAuth?.listActiveSessions?.() || [];
        const liveSsh = typeof this.getActiveSshSessions === 'function' ? this.getActiveSshSessions() : [];
        const rows = [
          ...activeOps.map((s) => [
            'operator_session',
            s.username || '',
            s.originRole || 'client',
            s.workstationHost || '',
            s.clientIp || '',
            s.workstationUser || '',
            '',
            '',
            '',
            s.createdAt || '',
            s.lastSeenAt || ''
          ]),
          ...liveSsh.map((s) => [
            'ssh_terminal',
            s.operatorUser || '',
            s.originRole || 'client',
            '',
            s.clientIp || '',
            '',
            s.targetName || '',
            s.targetHost || '',
            s.sshAccountUsed || '',
            s.openedAt || '',
            s.nodeId || ''
          ])
        ];
        const fn = makeExportFilename('ParksNM_Sessoes_Ativas', 'csv');
        return writeCsvStream(
          res,
          fn,
          ['Tipo', 'Operador', 'PerfilEstacao', 'Hostname', 'IP', 'UsuarioSO', 'OLT', 'HostOLT', 'ContaSSH', 'AbertaEm', 'UltimoContatoOuNodeId'],
          rows
        );
      }

      if (scope === 'ssh_history') {
        const resAudit = this.auditLogger?.query?.({
          category: 'ssh_terminal',
          actor: q.actor,
          status: q.status,
          from: q.from,
          to: q.to,
          limit: 50000
        }) || { items: [] };
        const items = Array.isArray(resAudit.items) ? resAudit.items : [];
        const fn = makeExportFilename('ParksNM_Sessoes_SSH', 'csv');
        return writeCsvStream(
          res,
          fn,
          ['Timestamp', 'Operador', 'ContaSSH', 'OLT', 'Host', 'Acao', 'Status', 'Origem', 'Estacao', 'IPCliente', 'Resumo', 'Detalhe'],
          items.map((e) => [
            e.ts || '',
            e.actorUser || '',
            e.sshAccountUsed || '',
            e.oltName || '',
            e.oltHost || '',
            e.action || '',
            e.status || '',
            e.originRole || '',
            e.workstationHost || '',
            e.clientIp || '',
            e.summary || '',
            e.detail || ''
          ])
        );
      }

      // Default: scope === 'stations'
      const nodes = this.listNodes();
      const fn = makeExportFilename('ParksNM_Estacoes_Conectadas', 'csv');
      return writeCsvStream(
        res,
        fn,
        ['NodeId', 'Papel', 'Hostname', 'IP', 'UsuarioSO', 'OperadorAtivo', 'Online', 'EmRepouso', 'SessoesSSH', 'VersaoApp', 'SincronizadoEm', 'PrimeiroContato', 'UltimoContato'],
        nodes.map((n) => [
          n.nodeId || '',
          n.role || '',
          n.hostname || '',
          n.ip || '',
          n.osUser || '',
          n.operatorUser || '',
          n.online ? 'Sim' : 'Não',
          n.standby ? 'Sim' : 'Não',
          Number(n.sshSessionsCount || 0),
          n.appVersion || '',
          n.lastSyncAt || '',
          n.firstSeenAt || '',
          n.lastSeenAt || ''
        ])
      );
    });

    app.post('/api/cluster/rotate-token', requireOp, (req, res) => {
      if (!hasServerAdminPrivilege(req.operator)) {
        return res.status(403).json({
          ok: false,
          message: 'Apenas Admin ou Servidor podem rotacionar o token do cluster.'
        });
      }
      const cfg = this.getConfig() || {};
      const oldToken = String(cfg.releaseRepo?.clusterUpdateToken || '').trim();
      const newToken = crypto.randomBytes(24).toString('hex');
      if (oldToken) {
        this._gracePrevToken = oldToken;
        this._gracePrevUntil = Date.now() + 5 * 60 * 1000;
      }
      const nextCfg = {
        ...cfg,
        releaseRepo: {
          ...(cfg.releaseRepo || {}),
          clusterUpdateToken: newToken
        }
      };
      this.saveConfig(nextCfg);
      const rotatedAt = new Date().toISOString();
      this.auditLogger?.record({
        category: 'config_change',
        action: 'CLUSTER_TOKEN_ROTATE',
        status: 'ok',
        actorUser: req.operator?.username || 'admin',
        originRole: req.operator?.originRole || this.role,
        clientIp: extractClientIp(req),
        summary: 'Token de sincronização do cluster rotacionado (janela de transição 5 min)'
      });
      res.json({
        ok: true,
        clusterToken: newToken,
        rotatedAt,
        graceWindowSec: 300
      });
    });

    app.post('/api/cluster/nodes/:target/action', requireOp, (req, res) => {
      if (!hasServerAdminPrivilege(req.operator)) {
        return res.status(403).json({
          ok: false,
          message: 'Apenas estações Admin ou o Servidor podem gerenciar sessões remotas.'
        });
      }

      const target = String(req.params.target || '').trim();
      const action = String(req.body?.action || '').trim().toLowerCase();
      if (!['logout', 'standby', 'resume'].includes(action)) {
        return res.status(400).json({ ok: false, message: 'Ação inválida. Use logout, standby ou resume.' });
      }

      const callerToken = req.operator?.token || '';
      const callerNodeId = req.operator?.nodeId || '';
      const targets = [];

      if (target === 'all-clients') {
        for (const item of this.listNodes()) {
          if (item.role === 'client' && item.nodeId && item.nodeId !== callerNodeId) {
            targets.push(item);
          }
        }
      } else {
        const found = this.listNodes().find((n) => n.nodeId === target);
        if (!found) {
          return res.status(404).json({ ok: false, message: 'Estação não encontrada no mapa.' });
        }
        targets.push(found);
      }

      let revokedSessions = 0;
      let closedSsh = 0;
      const affectedHosts = [];
      const issuedAt = new Date().toISOString();

      for (const item of targets) {
        const cmd = {
          id: crypto.randomUUID(),
          action,
          targetNodeId: item.nodeId,
          by: req.operator?.username || 'admin',
          issuedAt
        };

        let stored = this.nodes.get(item.nodeId);
        if (!stored) {
          stored = {
            nodeId: item.nodeId,
            role: item.role || 'client',
            hostname: item.hostname || 'Estação',
            ip: item.ip || '',
            osUser: item.osUser || '',
            operatorUser: item.operatorUser || '',
            standby: Boolean(item.standby),
            sshSessionsCount: 0,
            appVersion: item.appVersion || '',
            mode: item.mode || 'client',
            paired: false,
            firstSeenAt: item.firstSeenAt || issuedAt,
            lastSeenAt: item.lastSeenAt || issuedAt,
            lastSeenMs: Date.now(),
            lastSyncAt: item.lastSyncAt || issuedAt,
            syncOk: true,
            mirroredReleasesVersion: '',
            revisions: {},
            pendingCommands: []
          };
          this.nodes.set(item.nodeId, stored);
        }

        if (!Array.isArray(stored.pendingCommands)) stored.pendingCommands = [];
        stored.pendingCommands.push(cmd);
        if (stored.pendingCommands.length > 10) {
          stored.pendingCommands.splice(0, stored.pendingCommands.length - 10);
        }

        this.pushWsToNode?.(item.nodeId, item.ip, {
          type: 'remote-session-command',
          ...cmd
        });

        if (action === 'logout') {
          const rev = this.operatorAuth?.revokeByNodeId?.(item.nodeId, item.ip, callerToken) || { count: 0 };
          revokedSessions += rev.count || 0;
          closedSsh += Number(
            this.disconnectNodeSsh?.(item.nodeId, item.ip, `Logout remoto executado por ${req.operator?.username || 'Admin'}`) || 0
          );
          stored.operatorUser = '';
          stored.standby = false;
          stored.sshSessionsCount = 0;
        } else if (action === 'standby') {
          closedSsh += Number(
            this.disconnectNodeSsh?.(item.nodeId, item.ip, `Repouso remoto ativado por ${req.operator?.username || 'Admin'}`) || 0
          );
          stored.standby = true;
          stored.sshSessionsCount = 0;
        } else if (action === 'resume') {
          stored.standby = false;
        }

        affectedHosts.push(item.hostname || item.ip || item.nodeId);
      }

      const auditActionMap = {
        logout: 'REMOTE_LOGOUT',
        standby: 'REMOTE_STANDBY',
        resume: 'REMOTE_RESUME'
      };
      this.auditLogger?.record({
        category: 'auth',
        action: auditActionMap[action],
        status: 'ok',
        actorUser: req.operator?.username || 'admin',
        sshAccountUsed: req.operator?.username || '',
        clientIp: extractClientIp(req),
        workstationHost: req.operator?.workstationHost || '',
        workstationUser: req.operator?.workstationUser || '',
        originRole: req.operator?.originRole || this.role,
        summary: `Controle remoto (${action}) enviado para ${affectedHosts.length} estação(ões): ${affectedHosts.slice(0, 5).join(', ') || 'nenhuma'}`,
        detail: `target=${target} sessoesRevogadas=${revokedSessions} terminaisEncerrados=${closedSsh}`
      });

      const updatedNodes = this.listNodes();
      this.broadcastEvent?.({
        type: 'cluster-nodes-updated',
        nodes: updatedNodes
      });

      res.json({
        ok: true,
        action,
        affectedCount: affectedHosts.length,
        revokedSessions,
        closedSsh,
        nodes: updatedNodes
      });
    });

    app.get('/api/cluster/client-bundle', (req, res) => {
      const cfg = this.getConfig() || {};
      const rev = this.getRevisions();
      const srvInfo = this.getServerInfo();
      const sinceInv = String(req.query?.sinceInventory || '');
      const sinceLay = String(req.query?.sinceLayout || '');
      const sinceCache = String(req.query?.sinceCache || '');
      const sinceInstanceId = String(req.query?.sinceInstanceId || '');
      const sinceCacheSeq = parseInt(String(req.query?.sinceCacheSeq || '0'), 10) || 0;

      const changed = {
        inventory: sinceInv !== rev.inventory,
        layout: sinceLay !== rev.layout,
        cache: sinceCache !== rev.cache
      };

      const cacheSeq = this.poller?.cache?.getSeq ? this.poller.cache.getSeq() : 0;
      const payload = {
        ok: true,
        generatedAt: new Date().toISOString(),
        serverInfo: srvInfo,
        revisions: { ...rev, cacheSeq, instanceId: srvInfo?.instanceId || '' },
        changed
      };

      if (changed.inventory) {
        payload.cityName = cfg.cityName || 'Rede Unificada';
        payload.olts = this._safeOltsForClient(cfg);
        payload.oltFilter = Array.isArray(cfg.oltFilter) ? cfg.oltFilter : [];
        payload.cluster = cfg.cluster || {};
      }
      if (changed.layout) {
        payload.layout = this.loadLayout() || {};
      }
      if (changed.cache) {
        if (
          sinceInstanceId &&
          sinceInstanceId === srvInfo?.instanceId &&
          sinceCacheSeq > 0 &&
          typeof this.poller?.cache?.exportDelta === 'function'
        ) {
          const delta = this.poller.cache.exportDelta(sinceCacheSeq);
          if (delta.mode === 'delta') {
            payload.cacheMode = 'delta';
            payload.cacheDelta = delta;
          } else {
            payload.cacheMode = 'snapshot';
            payload.cache = this.poller?.cache?.data || {};
          }
        } else {
          payload.cacheMode = 'snapshot';
          payload.cache = this.poller?.cache?.data || {};
        }
      }

      res.json(payload);
    });

    app.get('/api/cluster/admin-bundle', (req, res) => {
      if (!this._hasValidClusterToken(req)) {
        return res.status(401).json({
          ok: false,
          pairingRequired: true,
          message: 'Token de cluster inválido ou ausente.'
        });
      }

      const cfg = this.getConfig() || {};
      const rev = this.getRevisions();
      const q = req.query || {};
      const changed = {
        inventory: String(q.sinceInventory || '') !== rev.inventory,
        layout: String(q.sinceLayout || '') !== rev.layout,
        cache: String(q.sinceCache || '') !== rev.cache,
        onuTracker: String(q.sinceOnuTracker || '') !== rev.onuTracker,
        audit: String(q.sinceAudit || '') !== rev.audit,
        releases: String(q.sinceReleases || '') !== rev.releases
      };

      const nodeId = String(req.headers['x-parksnm-node-id'] || q.nodeId || '').trim().slice(0, 80);
      if (nodeId && this.nodes.has(nodeId)) {
        const cur = this.nodes.get(nodeId);
        cur.lastSyncAt = new Date().toISOString();
        cur.syncOk = true;
        cur.paired = true;
      }

      const srvInfo = this.getServerInfo();
      const sinceInstanceId = String(q.sinceInstanceId || '');
      const sinceCacheSeq = parseInt(String(q.sinceCacheSeq || '0'), 10) || 0;
      const sinceOnuSeq = parseInt(String(q.sinceOnuSeq || '0'), 10) || 0;
      const cacheSeq = this.poller?.cache?.getSeq ? this.poller.cache.getSeq() : 0;
      const onuSeq = this.poller?.onuTracker?.getSeq ? this.poller.onuTracker.getSeq() : 0;

      const payload = {
        ok: true,
        generatedAt: new Date().toISOString(),
        serverInfo: srvInfo,
        revisions: { ...rev, cacheSeq, onuSeq, instanceId: srvInfo?.instanceId || '' },
        changed
      };

      if (changed.inventory) {
        payload.inventory = {
          cityName: cfg.cityName || 'Rede Unificada',
          oltFilter: Array.isArray(cfg.oltFilter) ? cfg.oltFilter : [],
          pingIntervalSec: cfg.pingIntervalSec || 30,
          autoRefreshMin: cfg.autoRefreshMin !== undefined ? cfg.autoRefreshMin : 5,
          idleTimeoutMin: cfg.idleTimeoutMin !== undefined ? cfg.idleTimeoutMin : 30,
          unconfRefreshSec: cfg.unconfRefreshSec !== undefined ? cfg.unconfRefreshSec : 180,
          sshTimeoutMs: cfg.sshTimeoutMs || 18000,
          snmpEnabled: cfg.snmpEnabled !== false,
          snmpPollSec: cfg.snmpPollSec || 45,
          presetsCustomized: Boolean(cfg.presetsCustomized),
          presets: Array.isArray(cfg.presets) ? cfg.presets : [],
          releaseRepo: {
            passwordSalt: cfg.releaseRepo?.passwordSalt || '',
            passwordHash: cfg.releaseRepo?.passwordHash || '',
            customRepoUrl: cfg.releaseRepo?.customRepoUrl || ''
          },
          audit: cfg.audit || {},
          cluster: cfg.cluster || {},
          accessControl: cfg.accessControl || {},
          backupSchedule: cfg.backupSchedule || {},
          alarms: cfg.alarms
            ? {
                ...cfg.alarms,
                telegramBotToken: cfg.alarms.telegramBotToken ? '' : '',
                webhookUrl: cfg.alarms.webhookUrl ? '' : ''
              }
            : {},
          universalUsername: cfg.universalUsername || '',
          customOlts: (cfg.customOlts || []).map((o) => ({
            id: o.id,
            name: o.name,
            host: o.host,
            port: parseInt(o.port || '22', 10) || 22,
            originGroup: o.originGroup || '',
            username: o.username || '',
            password: '',
            notes: o.notes || ''
          })),
          sshHosts: (cfg.sshHosts || []).map((h) => ({
            id: h.id,
            name: h.name,
            host: h.host,
            port: parseInt(h.port || '22', 10) || 22,
            username: h.username || ''
          }))
        };
        const clusterToken = String(cfg.releaseRepo?.clusterUpdateToken || '').trim();
        const passivePayload = this.getPassiveSecretsPayload ? this.getPassiveSecretsPayload() : null;
        payload.passiveCredsEncrypted = passivePayload
          ? encryptPassiveVault(passivePayload, clusterToken)
          : String(cfg.clusterPassiveVault || '');
      }

      if (changed.layout) {
        payload.layout = this.loadLayout() || {};
      }
      if (changed.cache) {
        if (
          sinceInstanceId &&
          sinceInstanceId === srvInfo?.instanceId &&
          sinceCacheSeq > 0 &&
          typeof this.poller?.cache?.exportDelta === 'function'
        ) {
          const delta = this.poller.cache.exportDelta(sinceCacheSeq);
          if (delta.mode === 'delta') {
            payload.cacheMode = 'delta';
            payload.cacheDelta = delta;
          } else {
            payload.cacheMode = 'snapshot';
            payload.cache = this.poller?.cache?.data || {};
          }
        } else {
          payload.cacheMode = 'snapshot';
          payload.cache = this.poller?.cache?.data || {};
        }
      }
      if (changed.onuTracker) {
        if (
          sinceInstanceId &&
          sinceInstanceId === srvInfo?.instanceId &&
          sinceOnuSeq > 0 &&
          typeof this.poller?.onuTracker?.exportDelta === 'function'
        ) {
          const delta = this.poller.onuTracker.exportDelta(sinceOnuSeq);
          if (delta.mode === 'delta') {
            payload.onuMode = 'delta';
            payload.onuDelta = delta;
          } else {
            payload.onuMode = 'snapshot';
            payload.onuHistory = this.poller?.onuTracker?.exportSnapshot?.() || null;
          }
        } else {
          payload.onuMode = 'snapshot';
          payload.onuHistory = this.poller?.onuTracker?.exportSnapshot?.() || null;
        }
      }
      if (changed.audit) {
        const maxDays = Number(cfg.audit?.retentionDays) || 30;
        payload.auditDays = this.auditLogger?.exportDaysSince?.(q.sinceAuditDate || '', maxDays)?.days || {};
      }
      if (changed.releases) {
        payload.releasesManifest = getCurrentManifest(this.dataDir, this.appVersion);
      }

      res.json(payload);
    });

    app.post('/api/cluster/reconcile', (req, res) => {
      if (!this._hasValidClusterToken(req)) {
        return res.status(401).json({ ok: false, message: 'Token de cluster inválido ou ausente.' });
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ip = extractClientIp(req);

      const auditEntries = Array.isArray(body.auditEntries) ? body.auditEntries : [];
      const mergeRes = this.auditLogger?.mergeRemoteEntries?.(auditEntries) || { mergedCount: 0 };

      let updatedLayout = false;
      if (body.layout && typeof body.layout === 'object' && body.layoutUpdatedAtMs) {
        const layoutPath = path.join(this.dataDir, 'layout.json');
        let curMtime = 0;
        try {
          if (fs.existsSync(layoutPath)) curMtime = fs.statSync(layoutPath).mtimeMs;
        } catch {}
        if (Number(body.layoutUpdatedAtMs) > curMtime + 2000) {
          this.saveLayout(body.layout);
          updatedLayout = true;
        }
      }

      let addedOlts = 0;
      if (Array.isArray(body.customOlts) && body.customOlts.length > 0) {
        const cfg = this.getConfig();
        const existing = Array.isArray(cfg.customOlts) ? cfg.customOlts : [];
        const ids = new Set(existing.map((o) => o.id));
        const hosts = new Set(existing.map((o) => String(o.host || '').toLowerCase()));
        for (const o of body.customOlts) {
          if (!o || !o.id || !o.host) continue;
          if (ids.has(o.id) || hosts.has(String(o.host).toLowerCase())) continue;
          existing.push({
            id: String(o.id),
            name: String(o.name || o.id),
            host: String(o.host),
            port: parseInt(o.port || '22', 10) || 22,
            originGroup: String(o.originGroup || ''),
            username: String(o.username || ''),
            password: '',
            notes: String(o.notes || '')
          });
          ids.add(o.id);
          hosts.add(String(o.host).toLowerCase());
          addedOlts++;
        }
        if (addedOlts > 0) {
          cfg.customOlts = existing;
          this.saveConfig(cfg);
          this.reloadInventory?.('cluster-reconcile');
        }
      }

      this.lastReconcileAt = new Date().toISOString();
      this.auditLogger?.record({
        category: 'config_change',
        action: 'CLUSTER_RECONCILE',
        status: 'ok',
        actorUser: 'admin-failback',
        clientIp: ip,
        workstationHost: String(body.hostname || ip).slice(0, 80),
        originRole: 'admin',
        summary: `Reconciliação pós-failover: +${mergeRes.mergedCount} log(s), +${addedOlts} OLT(s)`,
        detail: `layoutAtualizado=${updatedLayout}`
      });

      this.broadcastEvent?.({
        type: 'cluster-reconciled',
        at: this.lastReconcileAt,
        mergedAuditCount: mergeRes.mergedCount
      });

      res.json({
        ok: true,
        mergedAuditCount: mergeRes.mergedCount,
        updatedLayout,
        addedOlts
      });
    });

    app.get('/api/cluster/export-snapshot', requireOp, (req, res) => {
      if (!hasServerAdminPrivilege(req.operator)) {
        return res.status(403).json({
          ok: false,
          message: 'Exportação completa restrita às estações Admin e Servidor.'
        });
      }
      const cfg = this.getConfig() || {};
      const day = new Date().toISOString().slice(0, 10);
      const { sanitizeConfigForClient } = require('./store');
      const snap = {
        format: 'parksnm-snapshot-v1',
        exportedAt: new Date().toISOString(),
        exportedBy: req.operator?.username || 'operador',
        serverInfo: this.getServerInfo(),
        config: sanitizeConfigForClient(cfg, false),
        layout: this.loadLayout() || {},
        cache: this.poller?.cache?.data || {},
        onuHistory: this.poller?.onuTracker?.exportSnapshot?.() || null,
        auditDays: this.auditLogger?.exportDaysSince?.('', Number(cfg.audit?.retentionDays) || 30)?.days || {}
      };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="parksnm-snapshot-${day}.json"`);
      res.send(JSON.stringify(snap, null, 2));
    });
  }
}

module.exports = {
  ClusterSyncManager,
  encryptPassiveVault,
  decryptPassiveVault
};
