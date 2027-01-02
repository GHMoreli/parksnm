const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { redactSecrets } = require('./redact');

const DAY_FILE_RE = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

function formatLocalDay(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

class AuditLogger {
  constructor({ dataDir, getRetentionDays, serverRole = 'server', serverHost = '', onEntry = null }) {
    this.dataDir = dataDir;
    this.auditDir = path.join(dataDir, 'audit-logs');
    this.getRetentionDays = typeof getRetentionDays === 'function' ? getRetentionDays : () => 30;
    this.serverRole = serverRole;
    this.serverHost = serverHost;
    this.onEntry = typeof onEntry === 'function' ? onEntry : null;
    this._cleanupTimer = null;
  }

  _ensureDir() {
    if (!fs.existsSync(this.auditDir)) {
      fs.mkdirSync(this.auditDir, { recursive: true });
    }
  }

  _effectiveRetentionDays(overrideDays) {
    const raw = overrideDays !== undefined ? Number(overrideDays) : Number(this.getRetentionDays());
    if (!Number.isFinite(raw)) return 30;
    return Math.min(365, Math.max(7, Math.round(raw)));
  }

  record(rawEntry) {
    this._ensureDir();
    const src = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
    const now = new Date();
    const rawCommands = Array.isArray(src.commands) ? src.commands : [];
    const commands = rawCommands
      .slice(0, 100)
      .map((c) => redactSecrets(String(c ?? '')).slice(0, 300))
      .filter((c) => c.length > 0);

    const detail = redactSecrets(String(src.detail || '')).slice(0, 1200);
    const summary = redactSecrets(String(src.summary || '')).slice(0, 400);

    const status =
      src.status === 'error' || src.status === 'blocked' ? src.status : 'ok';

    const entry = {
      id: `aud-${now.getTime()}-${crypto.randomBytes(2).toString('hex')}`,
      ts: now.toISOString(),
      category: String(src.category || 'olt_write'),
      action: String(src.action || 'ACTION').toUpperCase(),
      status,
      actorUser: String(src.actorUser || 'sistema').trim() || 'sistema',
      actorProfile: String(src.actorProfile || '').trim(),
      riskLevel: String(src.riskLevel || '').trim(),
      sshAccountUsed: String(src.sshAccountUsed || '').trim(),
      clientIp: String(src.clientIp || '').trim(),
      workstationHost: String(src.workstationHost || '').trim(),
      workstationUser: String(src.workstationUser || '').trim(),
      originRole: String(src.originRole || 'client').trim(),
      serverRole: String(src.serverRole || this.serverRole),
      serverHost: String(src.serverHost || this.serverHost),
      oltId: String(src.oltId || '').trim(),
      oltName: String(src.oltName || '').trim(),
      oltHost: String(src.oltHost || '').trim(),
      iface: String(src.iface || '').trim(),
      serial: String(src.serial || '').trim(),
      summary,
      commands,
      detail,
      durationMs: Number.isFinite(Number(src.durationMs)) ? Math.max(0, Math.round(Number(src.durationMs))) : 0
    };

    const filePath = path.join(this.auditDir, `audit-${formatLocalDay(now)}.jsonl`);
    try {
      fs.appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
    } catch {}

    if (this.onEntry) {
      try {
        this.onEntry(entry);
      } catch {}
    }
    return entry;
  }

  _listLogFiles() {
    this._ensureDir();
    const out = [];
    try {
      for (const name of fs.readdirSync(this.auditDir)) {
        const m = DAY_FILE_RE.exec(name);
        if (!m) continue;
        out.push({
          name,
          date: m[1],
          fullPath: path.join(this.auditDir, name)
        });
      }
    } catch {}
    out.sort((a, b) => b.date.localeCompare(a.date));
    return out;
  }

  pruneExpired(overrideDays) {
    const retentionDays = this._effectiveRetentionDays(overrideDays);
    const cutoffDate = new Date(Date.now() - retentionDays * 86400_000);
    const cutoffStr = formatLocalDay(cutoffDate);
    let removedFiles = 0;

    for (const file of this._listLogFiles()) {
      if (file.date < cutoffStr) {
        try {
          fs.unlinkSync(file.fullPath);
          removedFiles++;
        } catch {}
      }
    }
    return { removedFiles, retentionDays, cutoffDate: cutoffStr };
  }

  startCleanupTimer() {
    this.pruneExpired();
    this.stopCleanupTimer();
    this._cleanupTimer = setInterval(() => {
      try {
        this.pruneExpired();
      } catch {}
    }, SIX_HOURS_MS);
    if (typeof this._cleanupTimer.unref === 'function') {
      this._cleanupTimer.unref();
    }
  }

  stopCleanupTimer() {
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
      this._cleanupTimer = null;
    }
  }

  query(filters = {}) {
    const actor = String(filters.actor || '').trim().toLowerCase();
    const status = String(filters.status || '').trim().toLowerCase();
    const category = String(filters.category || '').trim().toLowerCase();
    const oltFilter = String(filters.olt || '').trim().toLowerCase();
    const versionFilter = String(filters.version || filters.appVersion || '').trim().toLowerCase();
    const q = String(filters.q || '').trim().toLowerCase();
    const fromStr = String(filters.from || '').trim().slice(0, 10);
    const toStr = String(filters.to || '').trim().slice(0, 10);
    const maxAllowed = Math.max(1000, parseInt(String(filters.maxLimit || '1000'), 10) || 1000);
    const limit = Math.min(maxAllowed, Math.max(1, parseInt(String(filters.limit || '200'), 10) || 200));
    const offset = Math.max(0, parseInt(String(filters.offset || '0'), 10) || 0);

    const fromMs = /^\d{4}-\d{2}-\d{2}$/.test(fromStr) ? Date.parse(`${fromStr}T00:00:00`) : null;
    const toMs = /^\d{4}-\d{2}-\d{2}$/.test(toStr) ? Date.parse(`${toStr}T23:59:59.999`) : null;

    const files = this._listLogFiles();
    const oldestDate = files.length > 0 ? files[files.length - 1].date : null;
    const newestDate = files.length > 0 ? files[0].date : null;

    const actorSet = new Set();
    const oltMap = new Map();
    const matched = [];

    for (const file of files) {
      // Allow 1 day slack around UTC/local boundary before checking exact entry timestamps
      if (fromStr && file.date < fromStr) {
        const diffDays = (Date.parse(`${fromStr}T00:00:00Z`) - Date.parse(`${file.date}T00:00:00Z`)) / 86400_000;
        if (diffDays > 1) continue;
      }
      if (toStr && file.date > toStr) {
        const diffDays = (Date.parse(`${file.date}T00:00:00Z`) - Date.parse(`${toStr}T00:00:00Z`)) / 86400_000;
        if (diffDays > 1) continue;
      }

      let rawText = '';
      try {
        rawText = fs.readFileSync(file.fullPath, 'utf8');
      } catch {
        continue;
      }
      const lines = rawText.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        if (!line) continue;
        let entry = null;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (!entry || typeof entry !== 'object') continue;

        if (entry.actorUser) actorSet.add(entry.actorUser);
        if (entry.oltId || entry.oltName || entry.oltHost) {
          const k = entry.oltId || entry.oltHost || entry.oltName;
          if (!oltMap.has(k)) {
            oltMap.set(k, {
              oltId: entry.oltId || k,
              oltName: entry.oltName || k,
              oltHost: entry.oltHost || ''
            });
          }
        }

        const entryMs = Date.parse(entry.ts || '');
        if (fromMs !== null && Number.isFinite(entryMs) && entryMs < fromMs) continue;
        if (toMs !== null && Number.isFinite(entryMs) && entryMs > toMs) continue;
        if (actor && String(entry.actorUser || '').toLowerCase() !== actor) continue;
        if (status && String(entry.status || '').toLowerCase() !== status) continue;
        if (category && String(entry.category || '').toLowerCase() !== category) continue;
        if (oltFilter) {
          const matchesOlt =
            String(entry.oltId || '').toLowerCase() === oltFilter ||
            String(entry.oltName || '').toLowerCase() === oltFilter ||
            String(entry.oltHost || '').toLowerCase() === oltFilter;
          if (!matchesOlt) continue;
        }
        if (q) {
          const hay = [
            entry.actorUser,
            entry.sshAccountUsed,
            entry.clientIp,
            entry.workstationHost,
            entry.workstationUser,
            entry.action,
            entry.oltName,
            entry.oltHost,
            entry.iface,
            entry.serial,
            entry.summary,
            Array.isArray(entry.commands) ? entry.commands.join(' ') : '',
            entry.detail
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) continue;
        }

        matched.push(entry);
      }
    }

    const total = matched.length;
    const entries = matched.slice(offset, offset + limit);

    return {
      ok: true,
      total,
      entries,
      actors: Array.from(actorSet).sort((a, b) => a.localeCompare(b)),
      olts: Array.from(oltMap.values()).sort((a, b) => a.oltName.localeCompare(b.oltName)),
      retentionDays: this._effectiveRetentionDays(),
      oldestDate,
      newestDate
    };
  }

  exportCsv(filters = {}) {
    const { buildCsvString } = require('./csv');
    const res = this.query({ ...filters, limit: 50000, maxLimit: 50000, offset: 0 });
    const verFilter = String(filters.version || filters.appVersion || '').trim().toLowerCase();
    const entries = verFilter
      ? res.entries.filter((e) => String(e.appVersion || '').toLowerCase() === verFilter)
      : res.entries;
    const headers = [
      'DataHora_ISO',
      'Status',
      'Categoria',
      'Acao',
      'Usuario_Responsavel',
      'Perfil_Operador',
      'Nivel_Risco',
      'Conta_SSH_OLT',
      'IP_Estacao',
      'PC_Estacao',
      'Usuario_SO',
      'Origem',
      'Servidor',
      'OLT',
      'IP_OLT',
      'Porta_PON',
      'Serial_ONU',
      'Resumo',
      'Comandos_CLI',
      'Detalhe',
      'Duracao_ms'
    ];
    const rows = entries.map((e) => [
      e.ts,
      e.status,
      e.category,
      e.action,
      e.actorUser,
      e.actorProfile || '',
      e.riskLevel || '',
      e.sshAccountUsed,
      e.clientIp,
      e.workstationHost,
      e.workstationUser,
      e.originRole,
      `${e.serverRole || ''}:${e.serverHost || ''}`,
      e.oltName,
      e.oltHost,
      e.iface,
      e.serial,
      e.summary,
      Array.isArray(e.commands) ? e.commands.join(' ; ') : '',
      e.detail,
      e.durationMs
    ]);
    return buildCsvString(headers, rows, { includeBom: true });
  }

  getRevision() {
    const files = this._listLogFiles();
    if (files.length === 0) return 'empty';
    const hash = crypto.createHash('sha1');
    for (const file of files) {
      try {
        const st = fs.statSync(file.fullPath);
        hash.update(`${file.name}:${st.size}:${Math.round(st.mtimeMs)}|`);
      } catch {}
    }
    return hash.digest('hex').slice(0, 16);
  }

  exportDaysSince(sinceDateStr = '', maxDays = 30) {
    const cleanSince = String(sinceDateStr || '').trim().slice(0, 10);
    const limitDays = Math.min(365, Math.max(1, Number(maxDays) || 30));
    const files = this._listLogFiles().filter((f) => {
      if (cleanSince && /^\d{4}-\d{2}-\d{2}$/.test(cleanSince)) {
        return f.date >= cleanSince;
      }
      return true;
    }).slice(0, limitDays);

    const days = {};
    for (const file of files) {
      const dayEntries = [];
      try {
        const raw = fs.readFileSync(file.fullPath, 'utf8');
        for (const line of raw.split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean) continue;
          try {
            const parsed = JSON.parse(clean);
            if (parsed && typeof parsed === 'object' && parsed.id) {
              dayEntries.push(parsed);
            }
          } catch {}
        }
      } catch {}
      if (dayEntries.length > 0) {
        days[file.date] = dayEntries;
      }
    }
    return {
      revision: this.getRevision(),
      days
    };
  }

  mergeRemoteEntries(entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return { mergedCount: 0, totalReceived: 0 };
    }
    this._ensureDir();
    const byDay = new Map();
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || '').trim();
      if (!id) continue;
      const parsedTs = Date.parse(raw.ts || '');
      const dateObj = Number.isFinite(parsedTs) ? new Date(parsedTs) : new Date();
      const day = formatLocalDay(dateObj);
      if (!byDay.has(day)) byDay.set(day, []);
      const safeCmds = Array.isArray(raw.commands)
        ? raw.commands.slice(0, 100).map((c) => redactSecrets(String(c ?? '')).slice(0, 300)).filter(Boolean)
        : [];
      byDay.get(day).push({
        ...raw,
        id,
        ts: dateObj.toISOString(),
        summary: redactSecrets(String(raw.summary || '')).slice(0, 400),
        detail: redactSecrets(String(raw.detail || '')).slice(0, 1200),
        commands: safeCmds
      });
    }

    let mergedCount = 0;
    for (const [day, incoming] of byDay.entries()) {
      const targetPath = path.join(this.auditDir, `audit-${day}.jsonl`);
      const byId = new Map();
      if (fs.existsSync(targetPath)) {
        try {
          const rawText = fs.readFileSync(targetPath, 'utf8');
          for (const line of rawText.split(/\r?\n/)) {
            const clean = line.trim();
            if (!clean) continue;
            try {
              const obj = JSON.parse(clean);
              if (obj && obj.id) byId.set(String(obj.id), obj);
            } catch {}
          }
        } catch {}
      }

      let addedThisDay = 0;
      for (const item of incoming) {
        if (!byId.has(item.id)) {
          byId.set(item.id, item);
          addedThisDay++;
          mergedCount++;
        }
      }

      if (addedThisDay > 0) {
        const sorted = Array.from(byId.values()).sort((a, b) =>
          String(a.ts || '').localeCompare(String(b.ts || ''))
        );
        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          fs.writeFileSync(
            tmpPath,
            sorted.map((e) => JSON.stringify(e)).join('\n') + '\n',
            'utf8'
          );
          fs.renameSync(tmpPath, targetPath);
        } catch {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        }
      }
    }

    if (mergedCount > 0) {
      this.pruneExpired();
    }
    return { mergedCount, totalReceived: entries.length };
  }
}

module.exports = {
  AuditLogger,
  redactSecrets,
  formatLocalDay
};
