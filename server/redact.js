const SECRET_KEY_RE =
  /^(?:pass(?:word|wd|phrase)?|pwd|masterPassword|autoUnlockWrap|universalPassword|customPassword|serverPassword|adminPass|sshPass|releasePortalPassword|portalPassword|snmpCommunity|community|token|sessionToken|clusterToken|clusterUpdateToken|downloadToken|accessToken|refreshToken|secret|privateKey|apiKey|authorization|cookie)$/i;

function maskOsUserPaths(text) {
  let out = String(text || '');
  out = out.replace(/([A-Za-z]:\\Users\\)([^\\/:*?"<>|\r\n]+)/gi, (m, pfx, usr) => {
    if (/^(?:public|default|default user|all users|<user>)$/i.test(usr)) return m;
    return `${pfx}<USER>`;
  });
  out = out.replace(/(\/home\/)([^\/\s\r\n:]+)/g, (m, pfx, usr) => {
    if (usr === '<USER>') return m;
    return `${pfx}<USER>`;
  });
  return out;
}

function redactUrlSecrets(urlStr) {
  const raw = String(urlStr || '');
  if (!raw) return '';
  let masked = raw.replace(
    /((?:https?|wss?):\/\/[^\/\s:@]+:)([^@\s\/]+)(@)/gi,
    '$1[REDACTED]$3'
  );
  masked = masked.replace(
    /([?&](?:token|sessionToken|clusterToken|downloadToken|pass|password|passwd|pwd|snmp|community|secret|auth|apiKey)=)([^&#\s]+)/gi,
    '$1[REDACTED]'
  );
  return masked;
}

function redactSecrets(text) {
  let out = String(text || '');
  if (!out) return '';

  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]'
  );
  out = redactUrlSecrets(out);

  // HTTP / WS headers
  out = out.replace(
    /((?:Authorization|Proxy-Authorization)\s*:\s*(?:Bearer|Basic|Token)?\s*)([^\r\n]+)/gi,
    '$1[REDACTED]'
  );
  out = out.replace(
    /((?:Cookie|Set-Cookie|X-ParksNM-Token|X-ParksNM-Cluster-Token|X-Session-Token)\s*:\s*)([^\r\n]+)/gi,
    '$1[REDACTED]'
  );

  // Key=value / JSON quoted pairs
  out = out.replace(
    /(["']?\b(?:pass|password|passwd|pwd|masterPassword|autoUnlockWrap|universalPassword|customPassword|serverPassword|releasePortalPassword|portalPassword|snmpCommunity|token|sessionToken|clusterToken|clusterUpdateToken|downloadToken|accessToken|refreshToken|secret|privateKey|passphrase|apiKey)\b["']?\s*[:=]\s*["']?)([^"'\s,;}\]]+)/gi,
    '$1[REDACTED]'
  );

  // Cryptographic / DPAPI / Vault envelopes
  out = out.replace(/\bdpapi(?:-v\d+)?\s*:[A-Za-z0-9+/=_-]{8,}/gi, '[REDACTED_DPAPI]');
  out = out.replace(/\b(?:enc:v1|pbkdf2|scrypt)\$?[A-Za-z0-9+/=$:_-]{12,}/gi, '[REDACTED_ENC]');
  out = out.replace(/\bv1:[0-9a-f]{16,}:[0-9a-f]{16,}(?::[0-9a-f]{16,})?/gi, '[REDACTED_V1_VAULT]');

  // Parks OLT / network CLI secret lines
  out = out.replace(
    /\b(ppp\s+(?:(?:chap|pap)\s+)?password|password(?:\s+[07])?|enable\s+(?:secret|password)|snmp-server\s+community|set\s+password)\s+([^\r\n\s]+)/gi,
    '$1 [REDACTED]'
  );

  out = maskOsUserPaths(out);
  return out;
}

function sanitizeTelemetryValue(val, depth = 0, keyHint = '') {
  if (val === null || val === undefined) return val;
  if (keyHint && SECRET_KEY_RE.test(keyHint)) {
    return val ? '[REDACTED]' : '';
  }
  if (typeof val === 'string') {
    const clean = redactSecrets(val);
    return clean.length > 4000 ? `${clean.slice(0, 3980)}...[truncated]` : clean;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (depth >= 5) {
    return '[MAX_DEPTH]';
  }
  if (Array.isArray(val)) {
    return val.slice(0, 60).map((item) => sanitizeTelemetryValue(item, depth + 1, ''));
  }
  if (typeof val === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(val)) {
      if (count >= 80) {
        out._truncated = true;
        break;
      }
      out[k] = sanitizeTelemetryValue(v, depth + 1, k);
      count += 1;
    }
    return out;
  }
  return redactSecrets(String(val));
}

module.exports = {
  SECRET_KEY_RE,
  maskOsUserPaths,
  redactUrlSecrets,
  redactSecrets,
  sanitizeTelemetryValue
};
