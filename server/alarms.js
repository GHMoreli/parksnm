const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getSqliteStore } = require('./sqliteStore');
const { buildCsvString } = require('./csv');

class AlarmManager {
  constructor({ dataDir, getConfig, saveConfig = null, decryptSecret, getVaultKey, onAlarm = null, isScopeMutedExternal = null, voalleCache = null }) {
    this.dataDir = dataDir;
    this.getConfig = getConfig;
    this.saveConfig = typeof saveConfig === 'function' ? saveConfig : null;
    this.decryptSecret = decryptSecret;
    this.getVaultKey = getVaultKey;
    this.onAlarm = typeof onAlarm === 'function' ? onAlarm : null;
    this.isScopeMutedExternal = typeof isScopeMutedExternal === 'function' ? isScopeMutedExternal : null;
    this.voalleCache = voalleCache || null;
    this.alarmsFile = path.join(dataDir, 'alarms.json');
    this._sqlite = getSqliteStore(dataDir);
    this.events = [];
    this.dedupMap = new Map();
    this._load();
  }

  setVoalleCache(vc) {
    this.voalleCache = vc || null;
  }

  _load() {
    try {
      if (this._sqlite?.available) {
        const rows = this._sqlite._stmts.allAlarms.all();
        const loaded = [];
        for (const r of rows) {
          try {
            const obj = JSON.parse(r.alarm_json);
            if (obj && typeof obj === 'object') loaded.push(obj);
          } catch {}
        }
        this.events = loaded;
        if (this.events.length > 0) return;
      }
      if (fs.existsSync(this.alarmsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.alarmsFile, 'utf8'));
        if (Array.isArray(parsed)) {
          this.events = parsed.slice(0, 1000);
        }
      }
    } catch {
      this.events = [];
    }
  }

  _saveOne(ev) {
    try {
      if (this._sqlite?.available) {
        this._sqlite._stmts.upsertAlarm.run(
          ev.id,
          JSON.stringify(ev),
          ev.createdAt,
          ev.resolvedAt || null
        );
        return;
      }
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.alarmsFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.events.slice(0, 600), null, 2), 'utf8');
      fs.renameSync(tmp, this.alarmsFile);
    } catch {}
  }

  _rules() {
    const cfg = this.getConfig ? this.getConfig() : {};
    return cfg?.alarms || {};
  }

  isMuted(oltId = '', iface = '') {
    const r = this._rules();
    const now = Date.now();
    if (r.mutedUntil && Date.parse(r.mutedUntil) > now) return true;
    const perOlt = oltId && r.mutedOlts ? r.mutedOlts[oltId] : '';
    if (perOlt && Date.parse(perOlt) > now) return true;
    if (this.isScopeMutedExternal && oltId && this.isScopeMutedExternal(oltId, iface)) return true;
    return false;
  }

  _emit({ key, kind, severity = 'warn', oltId = '', oltName = '', oltHost = '', iface = '', title, detail, ts, allowExternalDispatch = false }) {
    const r = this._rules();
    if (r.enabled === false) return null;
    if (this.isScopeMutedExternal && oltId && this.isScopeMutedExternal(oltId, iface)) return null;
    const now = Date.now();
    const last = this.dedupMap.get(key) || 0;
    if (now - last < 5 * 60 * 1000) return null;
    this.dedupMap.set(key, now);

    const muted = this.isMuted(oltId, iface);
    const ev = {
      id: `alm-${crypto.randomBytes(6).toString('hex')}`,
      key,
      kind,
      severity,
      oltId,
      oltName,
      oltHost,
      iface,
      title,
      detail,
      muted,
      externalDispatched: false,
      createdAt: ts || new Date(now).toISOString(),
      resolvedAt: null
    };
    this.events.unshift(ev);
    if (this.events.length > 1000) this.events.length = 1000;
    this._saveOne(ev);
    if (!muted) {
      this.onAlarm?.(ev);
      if (allowExternalDispatch) {
        ev.externalDispatched = true;
        this._saveOne(ev);
        void this._dispatchExternal(ev);
      }
    }
    return ev;
  }

  _resolveByKey(key, ts) {
    let changed = null;
    for (const ev of this.events) {
      if (ev.key === key && !ev.resolvedAt) {
        ev.resolvedAt = ts || new Date().toISOString();
        this._saveOne(ev);
        changed = ev;
        break;
      }
    }
    if (changed) {
      this.dedupMap.delete(key);
    }
    return changed;
  }

  evaluateOltTransition(olt, isUp, ts) {
    if (!olt) return;
    const r = this._rules();
    if (r.enabled === false || r.oltDown === false) return;
    const key = `olt-down:${olt.id}`;
    if (!isUp) {
      this._emit({
        key,
        kind: 'olt_down',
        severity: 'critical',
        oltId: olt.id,
        oltName: olt.name,
        oltHost: olt.host,
        title: `OLT ${olt.name} offline`,
        detail: `Equipamento ${olt.name} (${olt.host}:${olt.port || 22}) não respondeu ao ping.`,
        ts
      });
    } else {
      this._resolveByKey(key, ts);
    }
  }

  evaluatePonSummary(olt, ponSummaryList, ts) {
    // Coerência v3.8.0: não gera falsos alarmes usando (tot - act) ou picos históricos antigos.
    // Alarmes massivos PON derivam exclusivamente dos incidentes confirmados em syncFromOutageIncident().
    if (!olt || !Array.isArray(ponSummaryList)) return;
    for (const p of ponSummaryList) {
      if (!p?.iface) continue;
      if (Number(p.act || 0) > 0) {
        const key = `pon-los:${olt.id}:${p.iface}`;
        const existingOpen = this.events.find((e) => e.key === key && !e.resolvedAt && !e.fromCorrelator);
        if (existingOpen) {
          this._resolveByKey(key, ts);
        }
      }
    }
  }

  syncFromOutageIncident(incident) {
    if (!incident) return;
    const key = incident.scopeKey ? `corr:${incident.scopeKey}` : `corr:${incident.id}`;
    if (incident.resolvedAt) {
      this._resolveByKey(key, incident.resolvedAt);
      return;
    }
    // Somente massivas confirmadas manualmente por um operador disparam alarme formal/externo
    if (incident.tier === 'possible' || incident.manuallyConfirmed !== true) return;
    if (this.isScopeMutedExternal && incident.oltId && this.isScopeMutedExternal(incident.oltId, incident.iface || '')) {
      return;
    }
    this._emit({
      key,
      kind: incident.kind || 'pon_fiber_cut',
      severity: incident.severity === 'critical' ? 'critical' : 'warn',
      oltId: incident.oltId || '',
      oltName: incident.oltName || '',
      oltHost: incident.oltHost || '',
      iface: incident.iface || '',
      title: incident.title,
      detail: incident.detail,
      ts: incident.updatedAt || incident.startedAt,
      allowExternalDispatch: true
    });
  }

  evaluateCriticalOptical(olt, iface, detail, ts) {
    if (!olt || !detail || !Array.isArray(detail.onus)) return;
    const r = this._rules();
    if (r.enabled === false) return;
    const minRx = Number(r.criticalRxDbm);
    const cutoff = Number.isFinite(minRx) ? minRx : -28.5;
    const criticalList = detail.onus.filter((u) => {
      const st = String(u?.status || '').toUpperCase();
      if (!st.includes('ACTIVE')) return false;
      if (this.voalleCache && u?.serial) {
        const vc = this.voalleCache.lookupForOnu
          ? this.voalleCache.lookupForOnu(u.serial, u.alias)
          : this.voalleCache.lookupBySerial(u.serial);
        if (vc?.contractStatusNorm === 'cancelled') return false;
      }
      return typeof u?.powerLevelDbm === 'number' && u.powerLevelDbm < cutoff;
    });
    const key = `rx-crit:${olt.id}:${iface}`;
    if (criticalList.length >= 3) {
      const worst = Math.min(...criticalList.map((u) => u.powerLevelDbm));
      this._emit({
        key,
        kind: 'optical_critical',
        severity: 'warn',
        oltId: olt.id,
        oltName: olt.name,
        oltHost: olt.host,
        iface,
        title: `Atenuação crítica em ${iface} (${olt.name})`,
        detail: `${criticalList.length} ONUs abaixo de ${cutoff} dBm (pior sinal: ${worst.toFixed(1)} dBm).`,
        ts
      });
    } else if (criticalList.length === 0) {
      this._resolveByKey(key, ts);
    }
  }

  async _dispatchExternal(ev) {
    const r = this._rules();
    const vKey = this.getVaultKey ? this.getVaultKey() : null;
    const botTok = r.telegramBotToken ? this.decryptSecret(r.telegramBotToken, vKey) : '';
    const chatId = String(r.telegramChatId || '').trim();
    const webhookUrl = r.webhookUrl ? this.decryptSecret(r.webhookUrl, vKey) : '';

    const textMsg = `[ParksNM ${ev.severity.toUpperCase()}] ${ev.title}\n${ev.detail}`;
    if (botTok && chatId) {
      try {
        await fetch(`https://api.telegram.org/bot${encodeURIComponent(botTok)}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: textMsg })
        });
      } catch {}
    }
    if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app: 'ParksNM', alarm: ev, text: textMsg })
        });
      } catch {}
    }
  }

  async sendTestNotification() {
    const r = this._rules();
    const vKey = this.getVaultKey ? this.getVaultKey() : null;
    const botTok = r.telegramBotToken ? this.decryptSecret(r.telegramBotToken, vKey) : '';
    const chatId = String(r.telegramChatId || '').trim();
    const webhookUrl = r.webhookUrl ? this.decryptSecret(r.webhookUrl, vKey) : '';
    if (!((botTok && chatId) || (webhookUrl && /^https?:\/\//i.test(webhookUrl)))) {
      return { ok: false, message: 'Configure Bot Telegram ou Webhook antes de testar.' };
    }
    await this._dispatchExternal({
      id: 'test-alarm',
      severity: 'info',
      title: 'Teste de notificação ParksNM',
      detail: 'Canal de alarmes validado com sucesso.',
      createdAt: new Date().toISOString()
    });
    return { ok: true, message: 'Notificação de teste enviada.' };
  }

  listMuted() {
    const r = this._rules();
    const now = Date.now();
    const out = [];
    if (r.mutedUntil && Date.parse(r.mutedUntil) > now) {
      out.push({ targetKey: 'global', until: r.mutedUntil });
    }
    for (const [k, until] of Object.entries(r.mutedOlts || {})) {
      if (until && Date.parse(until) > now) {
        out.push({ targetKey: k.startsWith('olt:') ? k : `olt:${k}`, until });
      }
    }
    return out;
  }

  muteTarget(targetKey, minutes = 60) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const alarms = { ...(cfg.alarms || {}), mutedOlts: { ...((cfg.alarms && cfg.alarms.mutedOlts) || {}) } };
    const cleanKey = String(targetKey || '').trim();
    const mins = Number(minutes);
    const until = Number.isFinite(mins) && mins > 0 ? new Date(Date.now() + mins * 60 * 1000).toISOString() : null;
    if (cleanKey === 'global' || cleanKey === '*') {
      alarms.mutedUntil = until;
    } else if (cleanKey) {
      const oltKey = cleanKey.startsWith('olt:') ? cleanKey.slice(4) : cleanKey;
      if (until) alarms.mutedOlts[oltKey] = until;
      else delete alarms.mutedOlts[oltKey];
    }
    if (this.saveConfig) {
      this.saveConfig({ ...cfg, alarms });
    }
    return { ok: true, targetKey: cleanKey, until, muted: this.listMuted() };
  }

  listAlarms({ activeOnly = false, severity = '', kind = '', oltId = '', limit = 200 } = {}) {
    let list = this.events;
    if (activeOnly === true || activeOnly === 'true') list = list.filter((e) => !e.resolvedAt);
    if (severity) list = list.filter((e) => String(e.severity || '').toLowerCase() === String(severity).toLowerCase());
    if (kind) list = list.filter((e) => String(e.kind || '').toLowerCase() === String(kind).toLowerCase());
    if (oltId) list = list.filter((e) => String(e.oltId || '') === String(oltId));
    return list.slice(0, Math.max(1, Math.min(1000, Number(limit) || 200)));
  }

  exportCsv(filters = {}) {
    const items = this.listAlarms({ ...filters, limit: 1000 });
    const headers = [
      'DataHora_Abertura_ISO',
      'DataHora_Resolucao_ISO',
      'Severidade',
      'Tipo',
      'OLT',
      'IP_OLT',
      'Porta_PON',
      'Titulo',
      'Detalhe',
      'Silenciado'
    ];
    const rows = items.map((a) => [
      a.createdAt,
      a.resolvedAt || '',
      a.severity,
      a.kind,
      a.oltName,
      a.oltHost,
      a.iface,
      a.title,
      a.detail,
      a.muted ? 'SIM' : 'NAO'
    ]);
    return buildCsvString(headers, rows, { includeBom: true });
  }
}

module.exports = { AlarmManager };
