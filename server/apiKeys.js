'use strict';

const crypto = require('crypto');

const ALLOWED_SCOPES = new Set([
  'read:alerts',
  'write:alerts',
  'read:inventory',
  'read:telemetry',
  'read:diagnostics',
  'read:findings',
  'write:findings',
  'read:annotations',
  'write:annotations',
  'write:onu',
  'write:maintenance',
  'read:voalle',
  'write:voalle'
]);

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

class ApiKeyManager {
  constructor({ sqliteStore = null } = {}) {
    this.sqlite = sqliteStore;
    this._buckets = new Map();
  }

  _db() {
    return this.sqlite?.available && this.sqlite?.db ? this.sqlite.db : null;
  }

  normalizeScopes(scopesInput) {
    const arr = Array.isArray(scopesInput)
      ? scopesInput
      : typeof scopesInput === 'string'
      ? scopesInput.split(',').map((s) => s.trim())
      : [];
    const clean = [...new Set(arr.map((s) => String(s || '').trim().toLowerCase()).filter((s) => ALLOWED_SCOPES.has(s)))];
    return clean.length > 0 ? clean : ['read:alerts'];
  }

  createKey({ name = 'Integracao', scopes = ['read:alerts'], rateLimitRpm = 120, createdBy = 'admin', expiresAt = null } = {}) {
    const db = this._db();
    if (!db) throw new Error('SQLite indisponível para gerenciar API keys.');
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Nome da API key é obrigatório.');
    const normScopes = this.normalizeScopes(scopes);
    const hasWrite = normScopes.some((s) => s.startsWith('write:'));
    const prefix = hasWrite ? 'pnm_rw_' : 'pnm_ro_';
    const rawSecret = `${prefix}${crypto.randomBytes(16).toString('hex')}`;
    const keyHash = sha256Hex(rawSecret);
    const id = `key-${crypto.randomBytes(6).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const rpm = Math.max(10, Math.min(2000, Number(rateLimitRpm) || 120));

    db.prepare(`
      INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes_json, rate_limit_rpm, created_by, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      cleanName,
      rawSecret.slice(0, 12),
      keyHash,
      JSON.stringify(normScopes),
      rpm,
      String(createdBy || 'admin').slice(0, 64),
      nowIso,
      expiresAt ? String(expiresAt) : null
    );

    return {
      plainKey: rawSecret,
      item: {
        id,
        name: cleanName,
        keyPrefix: rawSecret.slice(0, 12),
        scopes: normScopes,
        rateLimitRpm: rpm,
        createdBy: String(createdBy || 'admin'),
        createdAt: nowIso,
        expiresAt: expiresAt || null,
        revokedAt: null
      }
    };
  }

  listKeys() {
    const db = this._db();
    if (!db) return [];
    try {
      return db
        .prepare('SELECT id, name, key_prefix, scopes_json, rate_limit_rpm, created_by, created_at, last_used_at, expires_at, revoked_at FROM api_keys ORDER BY created_at DESC')
        .all()
        .map((r) => {
          let scopes = [];
          try {
            scopes = JSON.parse(r.scopes_json || '[]');
          } catch {}
          return {
            id: r.id,
            name: r.name,
            keyPrefix: r.key_prefix,
            scopes: Array.isArray(scopes) ? scopes : [],
            rateLimitRpm: Number(r.rate_limit_rpm || 120),
            createdBy: r.created_by,
            createdAt: r.created_at,
            lastUsedAt: r.last_used_at,
            expiresAt: r.expires_at,
            revokedAt: r.revoked_at
          };
        });
    } catch {
      return [];
    }
  }

  revokeKey(id) {
    const db = this._db();
    if (!db || !id) return false;
    const ch = Number(
      db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(new Date().toISOString(), String(id))?.changes || 0
    );
    return ch > 0;
  }

  extractRawKey(req) {
    const hdrKey = String(req?.headers?.['x-api-key'] || '').trim();
    if (hdrKey.startsWith('pnm_')) return hdrKey;
    const auth = String(req?.headers?.authorization || '').trim();
    if (/^Bearer\s+/i.test(auth)) {
      const tok = auth.replace(/^Bearer\s+/i, '').trim();
      if (tok.startsWith('pnm_')) return tok;
    }
    return '';
  }

  authenticateRequest(req, requiredScope = '') {
    const rawKey = this.extractRawKey(req);
    if (!rawKey) return { matched: false, ok: false, status: 401, error: 'API key ausente.' };
    const db = this._db();
    if (!db) return { matched: true, ok: false, status: 503, error: 'SQLite indisponível.' };

    const incomingHash = sha256Hex(rawKey);
    const rows = db
      .prepare('SELECT id, name, key_prefix, key_hash, scopes_json, rate_limit_rpm, expires_at, revoked_at FROM api_keys WHERE key_prefix = ?')
      .all(rawKey.slice(0, 12));

    let matchedRow = null;
    const inBuf = Buffer.from(incomingHash, 'hex');
    for (const r of rows) {
      try {
        const storedBuf = Buffer.from(String(r.key_hash || ''), 'hex');
        if (storedBuf.length === inBuf.length && crypto.timingSafeEqual(storedBuf, inBuf)) {
          matchedRow = r;
          break;
        }
      } catch {}
    }
    if (!matchedRow) {
      return { matched: true, ok: false, status: 401, error: 'API key inválida.' };
    }
    if (matchedRow.revoked_at) {
      return { matched: true, ok: false, status: 403, error: 'API key revogada.' };
    }
    if (matchedRow.expires_at && (Date.parse(matchedRow.expires_at) || 0) <= Date.now()) {
      return { matched: true, ok: false, status: 403, error: 'API key expirada.' };
    }

    // Token-bucket RPM rate limit
    const nowMs = Date.now();
    const limitRpm = Math.max(10, Number(matchedRow.rate_limit_rpm || 120));
    let bucket = this._buckets.get(matchedRow.id);
    if (!bucket) {
      bucket = { tokens: limitRpm, lastRefillMs: nowMs };
      this._buckets.set(matchedRow.id, bucket);
    }
    const elapsedMin = Math.max(0, (nowMs - bucket.lastRefillMs) / 60000);
    bucket.tokens = Math.min(limitRpm, bucket.tokens + elapsedMin * limitRpm);
    bucket.lastRefillMs = nowMs;
    if (bucket.tokens < 1) {
      return { matched: true, ok: false, status: 429, error: `Rate limit excedido (${limitRpm} req/min).` };
    }
    bucket.tokens -= 1;

    let scopes = [];
    try {
      scopes = JSON.parse(matchedRow.scopes_json || '[]');
    } catch {}
    if (requiredScope && !scopes.includes(requiredScope)) {
      return { matched: true, ok: false, status: 403, error: `Escopo insuficiente (requer ${requiredScope}).` };
    }

    try {
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date(nowMs).toISOString(), matchedRow.id);
    } catch {}

    return {
      matched: true,
      ok: true,
      key: {
        id: matchedRow.id,
        name: matchedRow.name,
        keyPrefix: matchedRow.key_prefix,
        scopes,
        rateLimitRpm: limitRpm
      },
      actorLabel: `apikey:${matchedRow.name}`
    };
  }
}

module.exports = { ApiKeyManager, ALLOWED_SCOPES };
