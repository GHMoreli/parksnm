const crypto = require('crypto');
const { getSqliteStore } = require('./sqliteStore');

const _LOG_FACT_CACHE = [0];
function logFactorial(n) {
  const num = Math.max(0, Math.floor(Number(n) || 0));
  while (_LOG_FACT_CACHE.length <= num) {
    const idx = _LOG_FACT_CACHE.length;
    _LOG_FACT_CACHE.push(_LOG_FACT_CACHE[idx - 1] + Math.log(idx));
  }
  return _LOG_FACT_CACHE[num];
}

function logComb(n, k) {
  if (k < 0 || k > n) return -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * Exact upper-tail Binomial p-value: P(X >= k | N=n, p=p0) in log space.
 */
function binomialUpperTailPValue(k, n, p0 = 0.008) {
  const nn = Math.max(0, Math.floor(Number(n) || 0));
  const kk = Math.max(0, Math.floor(Number(k) || 0));
  if (kk <= 0) return 1;
  if (nn <= 0 || kk > nn) return 1;
  const p = Math.min(0.999999, Math.max(1e-6, Number(p0) || 0.008));
  const lnP = Math.log(p);
  const lnQ = Math.log(1 - p);
  let sum = 0;
  for (let i = kk; i <= nn; i += 1) {
    const lp = logComb(nn, i) + i * lnP + (nn - i) * lnQ;
    if (lp > -745) sum += Math.exp(lp);
  }
  return Math.min(1, Math.max(0, sum));
}

/**
 * Continuity-corrected Binomial Z-score.
 */
function binomialZScore(k, n, p0 = 0.008) {
  const nn = Math.max(1, Number(n) || 1);
  const kk = Math.max(0, Number(k) || 0);
  const p = Math.min(0.999999, Math.max(1e-6, Number(p0) || 0.008));
  const variance = nn * p * (1 - p);
  if (variance <= 0) return 0;
  return (kk - 0.5 - nn * p) / Math.sqrt(variance);
}

function computeStdDevSec(msList = []) {
  const arr = (msList || []).filter((x) => typeof x === 'number' && !Number.isNaN(x));
  if (arr.length <= 1) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((acc, val) => acc + Math.pow((val - mean) / 1000, 2), 0) / arr.length;
  return Number(Math.sqrt(Math.max(0, variance)).toFixed(2));
}

/**
 * Fail-closed mathematical certainty gate for massive PON outages.
 * Returns { certain: true } ONLY when ALL strict concurrency & statistical criteria hold.
 */
function evaluateMassiveCertainty({
  k,
  n,
  p0 = 0.008,
  spreadSec = 0,
  stdDevSec = 0,
  maxWindowSec = 180
} = {}) {
  const kk = Math.max(0, Math.floor(Number(k) || 0));
  const nn = Math.max(0, Math.floor(Number(n) || 0));
  const pBase = Math.min(0.25, Math.max(0.004, Number(p0) || 0.008));
  const spSec = Math.max(0, Number(spreadSec) || 0);
  const sdSec = Math.max(0, Number(stdDevSec) || 0);
  const dropRatio = nn > 0 ? kk / nn : 0;

  if (kk < 5 || nn < 5 || kk > nn) {
    return {
      certain: false,
      reason: 'min_count_or_baseline',
      k: kk,
      n: nn,
      dropRatio: Number(dropRatio.toFixed(4)),
      p0: pBase,
      pValue: 1,
      zScore: 0,
      confidencePct: 0,
      spreadSec: spSec,
      stdDevSec: sdSec,
      isTotalCut: false
    };
  }

  const pValue = binomialUpperTailPValue(kk, nn, pBase);
  const zScore = Number(binomialZScore(kk, nn, pBase).toFixed(2));
  const isTotalCut = dropRatio >= 0.75;
  const hasProportionalImpact = isTotalCut || (dropRatio >= 0.25 && kk >= 5) || kk >= 10;
  const isConcurrent = spSec <= maxWindowSec && sdSec <= 60;
  const isStatisticallyExtreme = pValue < 1e-5 && zScore >= 4.5;
  const certain = Boolean(hasProportionalImpact && isConcurrent && isStatisticallyExtreme);
  const confidencePct = certain ? Number((Math.min(99.99, Math.max(95, (1 - pValue) * 100))).toFixed(2)) : 0;

  return {
    certain,
    reason: certain ? 'confirmed_concurrent_mass' : 'uncertain_rejected',
    k: kk,
    n: nn,
    dropRatio: Number(dropRatio.toFixed(4)),
    p0: Number(pBase.toFixed(4)),
    pValue,
    zScore,
    confidencePct,
    spreadSec: Number(spSec.toFixed(1)),
    stdDevSec: sdSec,
    isTotalCut
  };
}

function classifyDeactivationCause(reason) {
  const txt = String(reason || '').trim();
  if (!txt) return 'unknown';
  if (/dying[\s_-]*gasp|\bdg\b|power|energ/i.test(txt)) return 'power_outage';
  if (/los|loam|lofi|lopc|sfi|sd|lcdg|alarm|fiber|fibra/i.test(txt)) return 'optical_los';
  return 'unknown';
}

class OutageCorrelator {
  constructor({
    dataDir,
    getOlts = () => [],
    getConfig = () => ({}),
    onIncident = null,
    onuTracker = null,
    voalleCache = null,
    maintenanceScheduler = null,
    alarmManager = null,
    recheckRounds = 3,
    recheckIntervalMs = 20000
  } = {}) {
    this.dataDir = dataDir;
    this.getOlts = getOlts;
    this.getConfig = getConfig;
    this.onIncident = typeof onIncident === 'function' ? onIncident : null;
    this.onuTracker = onuTracker || null;
    this.voalleCache = voalleCache || null;
    this.maintenanceScheduler = maintenanceScheduler || null;
    this.alarmManager = alarmManager || null;
    this.recheckRounds = Math.max(1, Math.min(10, Number(recheckRounds) || 3));
    this.recheckIntervalMs = recheckIntervalMs !== undefined ? Math.max(0, Number(recheckIntervalMs)) : 20000;
    this._sqlite = getSqliteStore(dataDir);
    this.incidents = [];
    this.dropEvents = [];
    this.oltDownSet = new Set();
    this._sampleCooldown = new Map();
    this._lastPonAct = new Map();
    this._lastPonTot = new Map();
    this._pendingCandidates = new Map();
    this._dismissedScopes = new Map();
    this._recheckTimer = null;
    this._load();
  }

  stopRecheckLoop() {
    if (this._recheckTimer) {
      clearInterval(this._recheckTimer);
      this._recheckTimer = null;
    }
  }

  _lookupVoalleForOnu(serial = '', alias = '') {
    if (!this.voalleCache || !serial) return null;
    if (typeof this.voalleCache.lookupForOnu === 'function') {
      return this.voalleCache.lookupForOnu(serial, alias);
    }
    return this.voalleCache.lookupBySerial?.(serial) || null;
  }

  _buildLiveActiveSerialLocations(states = {}) {
    const map = new Map();
    for (const [oltId, st] of Object.entries(states || {})) {
      for (const [iface, det] of Object.entries(st?.ponDetails || {})) {
        for (const u of det?.onus || []) {
          const ser = String(u?.serial || '').trim().toLowerCase();
          if (!ser) continue;
          const stUp = String(u?.status || '').toUpperCase();
          if (stUp.includes('ACTIVE') && !stUp.includes('INACTIVE') && !stUp.includes('INVALID')) {
            if (!map.has(ser)) map.set(ser, new Set());
            map.get(ser).add(`${oltId}:${iface}`);
          }
        }
      }
    }
    return map;
  }

  _isDuplicateActiveElsewhere(serial, oltId, iface, liveActiveMap = null) {
    const ser = String(serial || '').trim().toLowerCase();
    if (!ser) return false;
    const here = `${oltId}:${iface}`;
    if (liveActiveMap && liveActiveMap.has(ser)) {
      for (const loc of liveActiveMap.get(ser)) {
        if (loc !== here) return true;
      }
    }
    if (this._sqlite?.available && typeof this._sqlite.getOnuInventoryBySerial === 'function') {
      const inv = this._sqlite.getOnuInventoryBySerial(ser);
      if (inv && String(inv.status || '').toUpperCase() === 'ACTIVE' && inv.oltId && `${inv.oltId}:${inv.gponIface}` !== here) {
        return true;
      }
    }
    return false;
  }

  setDependencies({ onuTracker, voalleCache, maintenanceScheduler, alarmManager } = {}) {
    if (onuTracker !== undefined) this.onuTracker = onuTracker;
    if (voalleCache !== undefined) this.voalleCache = voalleCache;
    if (maintenanceScheduler !== undefined) this.maintenanceScheduler = maintenanceScheduler;
    if (alarmManager !== undefined) this.alarmManager = alarmManager;
  }

  _enrichAffectedClients(serials = [], oltId = '', iface = '') {
    const out = [];
    const seen = new Set();
    for (const s of serials || []) {
      const clean = String(s || '').trim();
      const sLow = clean.toLowerCase();
      if (!sLow || seen.has(sLow)) continue;
      seen.add(sLow);
      const onuRec = this.onuTracker?.onus?.[sLow] || null;
      const vc = this._lookupVoalleForOnu(clean, onuRec?.alias || '');
      const openDrop = this.dropEvents.find((d) => d.serial?.toLowerCase() === sLow && !d.recoveredAt) || null;
      out.push({
        serial: clean,
        alias: onuRec?.alias || openDrop?.alias || '',
        clientName: vc?.clientName || '',
        contractId: vc?.contractId || '',
        cto: vc?.cto || openDrop?.cto || '',
        erpStatus: vc?.erpStatus || '',
        contractStatusNorm: vc?.contractStatusNorm || 'unknown',
        openTicketsCount: Number(vc?.openTicketsCount || 0),
        lastTicketProtocol: vc?.lastTicketProtocol || '',
        iface: iface || onuRec?.iface || openDrop?.iface || '',
        oltId: oltId || onuRec?.oltId || openDrop?.oltId || '',
        droppedAt: openDrop?.droppedAt || null,
        deactivationReason: openDrop?.deactivationReason || ''
      });
      if (out.length >= 40) break;
    }
    return out;
  }

  _load() {
    try {
      if (this._sqlite?.available) {
        this.incidents = this._sqlite.listOutageIncidents();
        this.dropEvents = this._sqlite.listOnuDropEvents();
        this._sqlite.pruneDropEvents(30);
        // Regra inviolável: nenhum incidente nasce confirmado automaticamente sem ação humana
        for (const inc of this.incidents) {
          if (inc && inc.manuallyConfirmed !== true && inc.tier !== 'possible') {
            inc.tier = 'possible';
            inc.manuallyConfirmed = false;
            if (inc.severity === 'critical' && !inc.resolvedAt) inc.severity = 'warn';
            this._sqlite.upsertOutageIncident(inc);
          }
        }
        // Auto-resolve legacy/uncertain active PON incidents lacking strict mathematical proof
        const nowIso = new Date().toISOString();
        for (const inc of this.incidents) {
          if (
            inc &&
            !inc.resolvedAt &&
            (inc.kind === 'pon_fiber_cut' || inc.kind === 'pon_partial_cut' || inc.kind === 'power_outage_dying_gasp' || inc.kind === 'possible_mass_pon' || inc.kind === 'possible_mass_cto') &&
            inc.manuallyConfirmed !== true &&
            inc.tier !== 'possible' &&
            inc.evidence?.mathProof?.certain !== true
          ) {
            inc.resolvedAt = nowIso;
            inc.updatedAt = nowIso;
            inc.resolutionNote = 'Encerrado na calibração matemática estrita (sem prova estatística de simultaneidade)';
            this._sqlite.upsertOutageIncident(inc);
          }
        }
      }
    } catch {
      this.incidents = [];
      this.dropEvents = [];
    }
  }

  _saveIncident(inc) {
    if (!inc) return;
    const idx = this.incidents.findIndex((i) => i.id === inc.id);
    if (idx >= 0) this.incidents[idx] = inc;
    else {
      this.incidents.unshift(inc);
      if (this.incidents.length > 600) this.incidents.length = 600;
    }
    this._sqlite?.upsertOutageIncident(inc);
  }

  _saveDropEvent(ev) {
    if (!ev) return;
    const idx = this.dropEvents.findIndex((d) => d.id === ev.id);
    if (idx >= 0) this.dropEvents[idx] = ev;
    else {
      this.dropEvents.unshift(ev);
      if (this.dropEvents.length > 1500) this.dropEvents.length = 1500;
    }
    this._sqlite?.upsertOnuDropEvent(ev);
  }

  _findActiveByScope(scopeKey) {
    return this.incidents.find((i) => i.scopeKey === scopeKey && !i.resolvedAt) || null;
  }

  _resolveScope(scopeKey, ts = new Date().toISOString(), resolutionNote = '') {
    const active = this._findActiveByScope(scopeKey);
    if (!active) return null;
    active.resolvedAt = ts;
    active.updatedAt = ts;
    if (resolutionNote) active.resolutionNote = resolutionNote;
    this._saveIncident(active);
    this.alarmManager?.syncFromOutageIncident?.(active);
    this.onIncident?.({ type: 'resolved', incident: active });
    return active;
  }

  setOnConfirmedDrop(fn) {
    this._onConfirmedDrop = typeof fn === 'function' ? fn : null;
  }

  _evaluateHistoricalAutoConfirm({ olt, iface, serials = [], activeNowOnPon = 0, totalOnus = 0, spreadSec = 0, math = null, dg = 0, olos = 0, roundsConfirmed = 0, excludedDupActive = 0, simultaneousActiveCount = 0 } = {}) {
    const maturity = this._sqlite?.getHistoryMaturityDays?.(olt?.id, iface) || { spanDays: 0, earliestAt: null, samplesCount: 0 };
    const spanDays = Number(maturity.spanDays || 0);
    const sampledTotal = Number(dg || 0) + Number(olos || 0);
    const isTotalPonCut = Boolean(serials.length >= 4 && activeNowOnPon === 0 && totalOnus > 0 && serials.length / totalOnus >= 0.6);
    const canAutoConfirm =
      this.autoConfirmByHistory !== false &&
      spanDays >= 7 &&
      roundsConfirmed >= 3 &&
      !this.oltDownSet.has(olt?.id) &&
      excludedDupActive === 0 &&
      spreadSec <= 300 &&
      ((simultaneousActiveCount >= 5 && Boolean(math?.certain)) || isTotalPonCut) &&
      (sampledTotal >= 2 || (isTotalPonCut && Number(math?.zScore || 0) >= 5.0));

    return {
      canAutoConfirm,
      historySpanDays: spanDays,
      sampledTotal,
      isTotalPonCut,
      sampledCause: sampledTotal >= 2 ? (dg >= Math.ceil(sampledTotal * 0.5) ? 'power_outage_dying_gasp' : 'optical_los') : isTotalPonCut ? 'pon_fiber_cut' : 'pending'
    };
  }

  _upsertActiveIncident(scopeKey, payload, ts = new Date().toISOString()) {
    const existing = this._findActiveByScope(scopeKey);
    const {
      tier: _ignoredTier,
      manuallyConfirmed: _ignoredManual,
      autoConfirmEligible,
      autoConfirmEvidence,
      ...safePayload
    } = payload || {};
    const allowAuto = autoConfirmEligible === true;
    if (existing) {
      const isManual = existing.manuallyConfirmed === true;
      const isAuto = !isManual && (existing.autoConfirmed === true || allowAuto);
      const isConfirmed = isManual || isAuto;
      const nextAffected = Number(safePayload.affectedCount ?? existing.affectedCount ?? 0);
      const peakAffectedCount = Math.max(Number(existing.peakAffectedCount || existing.affectedCount || 0), nextAffected);
      const stillOfflineCount = Math.max(0, Number(safePayload.stillOfflineCount ?? nextAffected));
      const recoveredCount = Math.max(0, peakAffectedCount - stillOfflineCount);
      const merged = {
        ...existing,
        ...safePayload,
        peakAffectedCount,
        stillOfflineCount,
        recoveredCount,
        tier: isConfirmed ? 'confirmed' : 'possible',
        manuallyConfirmed: isManual,
        autoConfirmed: isAuto,
        confirmSource: isManual ? 'manual' : isAuto ? 'auto_historical' : 'pending',
        ...(autoConfirmEvidence ? { autoConfirmEvidence } : {}),
        severity: isConfirmed ? (safePayload.severity || existing.severity || 'critical') : 'warn',
        evidence: {
          ...(existing.evidence || {}),
          ...(safePayload.evidence || {}),
          ...(autoConfirmEvidence ? { autoConfirmEvidence } : {})
        },
        affectedSerials: Array.from(
          new Set([...(existing.affectedSerials || []), ...(safePayload.affectedSerials || [])])
        ).slice(0, 500),
        updatedAt: ts
      };
      this._saveIncident(merged);
      this.alarmManager?.syncFromOutageIncident?.(merged);
      this.onIncident?.({ type: 'updated', incident: merged });
      return merged;
    }
    const baseAffected = Number(safePayload?.affectedCount || (safePayload?.affectedSerials || []).length || 0);
    const created = {
      id: `inc-${crypto.randomBytes(6).toString('hex')}`,
      scopeKey,
      startedAt: ts,
      updatedAt: ts,
      resolvedAt: null,
      affectedSerials: [],
      causeConfidence: 0.7,
      ...safePayload,
      peakAffectedCount: Math.max(baseAffected, Number(safePayload?.peakAffectedCount || 0)),
      stillOfflineCount: Number(safePayload?.stillOfflineCount ?? baseAffected),
      recoveredCount: 0,
      tier: allowAuto ? 'confirmed' : 'possible',
      manuallyConfirmed: false,
      autoConfirmed: allowAuto,
      confirmSource: allowAuto ? 'auto_historical' : 'pending',
      ...(autoConfirmEvidence ? { autoConfirmEvidence } : {}),
      severity: allowAuto ? 'critical' : 'warn'
    };
    this._saveIncident(created);
    this.alarmManager?.syncFromOutageIncident?.(created);
    this.onIncident?.({ type: 'created', incident: created });
    return created;
  }

  _isVoalleExcluded(vc) {
    if (!vc) return false;
    const norm = String(vc.contractStatusNorm || '').toLowerCase();
    const raw = String(vc.contractStatus || vc.erpStatus || '').toLowerCase();
    return (
      norm === 'cancelled' ||
      norm === 'blocked' ||
      norm === 'financial_block' ||
      /cancelad|cancell?ed|bloquead|blocked|suspens/.test(raw)
    );
  }

  _advanceCandidateRound(scopeKey, candData, ts = new Date().toISOString()) {
    const {
      nowMs = Date.now(),
      olt,
      iface = '',
      serials = [],
      activeNowOnPon = 0,
      stepDrop = 0,
      kind = 'possible_mass_pon',
      cto = '',
      title = '',
      detail = '',
      causeConfidence = 0.7,
      totalOnus = 0,
      dropRatio = 0,
      evidence = {},
      hasExistingActive = false,
      severity = 'warn'
    } = candData || {};

    const cleanSerials = Array.from(new Set((serials || []).map((s) => String(s || '').trim()).filter(Boolean)));
    const curSet = new Set(cleanSerials.map((s) => s.toLowerCase()));
    const dis = this._dismissedScopes.get(scopeKey);
    if (dis && dis.untilMs > nowMs && !hasExistingActive) {
      const newlyDropped = cleanSerials.filter((s) => !dis.serials.has(s.toLowerCase()));
      if (newlyDropped.length < 2) {
        this._pendingCandidates.delete(scopeKey);
        return null;
      }
      this._dismissedScopes.delete(scopeKey);
    }

    if (hasExistingActive) {
      this._pendingCandidates.delete(scopeKey);
      return this._upsertActiveIncident(
        scopeKey,
        {
          kind,
          severity,
          oltId: olt.id,
          oltName: olt.name,
          oltHost: olt.host,
          iface,
          cto,
          title,
          detail,
          affectedCount: cleanSerials.length || stepDrop,
          totalOnus,
          dropRatio,
          causeConfidence,
          affectedSerials: cleanSerials,
          evidence
        },
        ts
      );
    }

    let cand = this._pendingCandidates.get(scopeKey);
    if (!cand) {
      cand = {
        scopeKey,
        oltId: olt.id,
        oltName: olt.name,
        iface,
        cto,
        kind,
        firstSeenMs: nowMs,
        lastRoundMs: nowMs,
        _lastProbeTriggeredMs: 0,
        rounds: 1,
        serials: cleanSerials,
        stepDrop,
        prevActAfterDrop: activeNowOnPon
      };
      this._pendingCandidates.set(scopeKey, cand);
      if (this.recheckRounds > 1) {
        return null;
      }
    } else {
      if (nowMs - cand.lastRoundMs < this.recheckIntervalMs) {
        return null;
      }
      // Rechecagem: valida persistência das mesmas ONUs ou mesma queda sem recuperação
      if (cand.serials.length > 0 && curSet.size > 0) {
        const persisting = cand.serials.filter((s) => curSet.has(s.toLowerCase()));
        if (persisting.length < 2 && cleanSerials.length < 3) {
          this._pendingCandidates.delete(scopeKey);
          return null;
        }
        cand.serials = Array.from(new Set([...persisting, ...cleanSerials]));
      } else if (cand.stepDrop >= 5 && activeNowOnPon > cand.prevActAfterDrop + 2) {
        this._pendingCandidates.delete(scopeKey);
        return null;
      }
      cand.rounds += 1;
      cand.lastRoundMs = nowMs;
      cand.kind = kind;
      cand.cto = cto || cand.cto;
      cand.stepDrop = Math.max(cand.stepDrop || 0, stepDrop || 0);
    }

    if (cand.rounds < this.recheckRounds) {
      return null;
    }

    const roundSpanSec = Math.max(0, Math.round((nowMs - cand.firstSeenMs) / 1000));
    const finalSerials = cand.serials.length ? cand.serials : cleanSerials;
    this._pendingCandidates.delete(scopeKey);
    const autoEval = this._evaluateHistoricalAutoConfirm({
      olt,
      iface,
      serials: finalSerials,
      activeNowOnPon,
      totalOnus,
      spreadSec: Number(evidence?.mathProof?.spreadSec ?? roundSpanSec),
      math: evidence?.mathProof || null,
      dg: Number(evidence?.dyingGaspCount || 0),
      olos: Number(evidence?.opticalLosCount || 0),
      roundsConfirmed: cand.rounds,
      excludedDupActive: Number(evidence?.excludedNoiseSummary?.duplicateActive || 0),
      simultaneousActiveCount: Number(evidence?.simultaneousActiveCount ?? finalSerials.length)
    });
    return this._upsertActiveIncident(
      scopeKey,
      {
        kind,
        severity: autoEval.canAutoConfirm ? 'critical' : 'warn',
        oltId: olt.id,
        oltName: olt.name,
        oltHost: olt.host,
        iface,
        cto,
        title: autoEval.canAutoConfirm ? title.replace(/^Possível\s+/i, 'Massiva Confirmada — ') : title,
        detail: autoEval.canAutoConfirm
          ? `${detail} [Auto-confirmada: histórico ${autoEval.historySpanDays}d • ${cand.rounds} rodadas]`
          : `${detail} [Validado em ${cand.rounds} rodadas / ${roundSpanSec}s — aguardando confirmação manual (histórico ${autoEval.historySpanDays}d)]`,
        affectedCount: finalSerials.length || stepDrop,
        totalOnus,
        dropRatio,
        causeConfidence,
        affectedSerials: finalSerials,
        autoConfirmEligible: autoEval.canAutoConfirm,
        ...(autoEval.canAutoConfirm ? {
          autoConfirmEvidence: {
            historySpanDays: autoEval.historySpanDays,
            roundsConfirmed: cand.rounds,
            zScore: Number(evidence?.mathProof?.zScore || 0),
            dropRatio,
            sampledCause: autoEval.sampledCause,
            isTotalPonCut: autoEval.isTotalPonCut
          }
        } : {}),
        evidence: {
          ...evidence,
          recheckRounds: cand.rounds,
          recheckSpanSec: roundSpanSec,
          historySpanDays: autoEval.historySpanDays,
          requiresManualConfirmation: !autoEval.canAutoConfirm
        }
      },
      ts
    );
  }

  startRecheckLoop(onRecheckPon) {
    if (this._recheckTimer) clearInterval(this._recheckTimer);
    if (typeof onRecheckPon !== 'function') return;
    this._recheckTimer = setInterval(() => {
      const now = Date.now();
      const gap = Math.max(5000, this.recheckIntervalMs || 20000);
      for (const [key, cand] of this._pendingCandidates.entries()) {
        if (this.oltDownSet.has(cand.oltId)) {
          this._pendingCandidates.delete(key);
          continue;
        }
        if (now - cand.lastRoundMs >= gap && now - (cand._lastProbeTriggeredMs || 0) >= Math.max(5000, gap - 2000)) {
          cand._lastProbeTriggeredMs = now;
          Promise.resolve(onRecheckPon(cand.oltId, cand.iface, cand)).catch(() => {});
        }
      }
    }, 10000);
    if (typeof this._recheckTimer.unref === 'function') this._recheckTimer.unref();
  }

  confirmIncident(incidentId, { actorUser = 'operador', note = '' } = {}) {
    const cleanId = String(incidentId || '').trim();
    const inc = (this.incidents || []).find((i) => i && i.id === cleanId);
    if (!inc) return null;
    const nowIso = new Date().toISOString();
    inc.manuallyConfirmed = true;
    inc.tier = 'confirmed';
    inc.severity = 'critical';
    inc.confirmedBy = String(actorUser || 'operador').trim();
    inc.confirmedAt = nowIso;
    if (note) inc.confirmNote = String(note).trim().slice(0, 300);
    inc.updatedAt = nowIso;
    this._saveIncident(inc);
    this.alarmManager?.syncFromOutageIncident?.(inc);
    this.onIncident?.({ type: 'confirmed', incident: inc });
    return inc;
  }

  dismissIncident(incidentId, { actorUser = 'operador', reason = '' } = {}) {
    const cleanId = String(incidentId || '').trim();
    const inc = (this.incidents || []).find((i) => i && i.id === cleanId);
    if (!inc) return null;
    const nowIso = new Date().toISOString();
    inc.dismissedBy = String(actorUser || 'operador').trim();
    inc.dismissedAt = nowIso;
    if (reason) inc.dismissReason = String(reason).trim().slice(0, 300);
    inc.resolvedAt = nowIso;
    inc.updatedAt = nowIso;
    inc.resolutionNote = `Descartado manualmente por ${inc.dismissedBy}${reason ? `: ${reason}` : ''}`;
    if (inc.scopeKey) {
      this._pendingCandidates.delete(inc.scopeKey);
      this._dismissedScopes.set(inc.scopeKey, {
        untilMs: Date.now() + 30 * 60 * 1000,
        serials: new Set((inc.affectedSerials || []).map((s) => String(s || '').toLowerCase()))
      });
    }
    this._saveIncident(inc);
    this.alarmManager?.syncFromOutageIncident?.(inc);
    this.onIncident?.({ type: 'dismissed', incident: inc });
    return inc;
  }

  evaluateOltTransition(olt, isUp, ts = new Date().toISOString()) {
    if (!olt) return null;
    const scopeKey = `olt:${olt.id}`;
    const group = String(olt.originGroup || 'Rede Unificada').trim();
    const groupScope = `group:${group.toLowerCase()}`;

    if (!isUp) {
      this.oltDownSet.add(olt.id);
      const inc = this._upsertActiveIncident(
        scopeKey,
        {
          kind: 'olt_unreachable',
          severity: 'warn',
          oltId: olt.id,
          oltName: olt.name,
          oltHost: olt.host,
          originGroup: group,
          title: `OLT ${olt.name} inacessível`,
          detail: `Sem resposta ICMP/TCP em ${olt.host}:${olt.port || 22}. Eventuais quedas de PON filhas ficam consolidadas neste evento.`,
          affectedCount: 1,
          totalOnus: 0,
          dropRatio: 1,
          causeConfidence: 0.96,
          evidence: {
            dyingGaspCount: 0,
            opticalLosCount: 0,
            snmpChanged: false,
            sshConfirmed: true
          }
        },
        ts
      );

      // Correlaciona múltiplas OLTs do mesmo grupo/POP caindo simultaneamente
      const olts = this.getOlts();
      const groupOlts = olts.filter((o) => String(o.originGroup || 'Rede Unificada').trim().toLowerCase() === group.toLowerCase());
      const downInGroup = groupOlts.filter((o) => this.oltDownSet.has(o.id));
      if (downInGroup.length >= 2) {
        this._upsertActiveIncident(
          groupScope,
          {
            kind: 'olt_group_outage',
            severity: 'warn',
            oltId: downInGroup[0].id,
            oltName: `${group} (${downInGroup.length}/${groupOlts.length} OLTs)`,
            originGroup: group,
            title: `Falha regional em ${group}: ${downInGroup.length} OLTs offline`,
            detail: `OLTs simultaneamente fora do ar: ${downInGroup.map((o) => o.name).join(', ')}. Provável falha de energia do POP ou enlace de uplink.`,
            affectedCount: downInGroup.length,
            totalOnus: groupOlts.length,
            dropRatio: Number((downInGroup.length / Math.max(1, groupOlts.length)).toFixed(2)),
            causeConfidence: 0.94,
            evidence: {
              dyingGaspCount: 0,
              opticalLosCount: 0,
              snmpChanged: false,
              sshConfirmed: true,
              downOltIds: downInGroup.map((o) => o.id)
            }
          },
          ts
        );
      }
      return inc;
    }

    this.oltDownSet.delete(olt.id);
    this._resolveScope(scopeKey, ts, `OLT ${olt.name} respondeu novamente`);
    const olts = this.getOlts();
    const stillDown = olts.filter(
      (o) =>
        String(o.originGroup || 'Rede Unificada').trim().toLowerCase() === group.toLowerCase() &&
        this.oltDownSet.has(o.id)
    );
    if (stillDown.length < 2) {
      this._resolveScope(groupScope, ts, `OLTs do grupo ${group} normalizadas`);
    }
    return null;
  }

  evaluatePonSummary(olt, ponSummaryList, baselines = {}, ts = new Date().toISOString(), { source = 'ssh', states = {}, requestSample = null } = {}) {
    if (!olt || !Array.isArray(ponSummaryList)) return [];
    // Coerência: se a própria OLT está unreachable, com erro SSH parcial ou proteção de sobrecarga, não cria falsos alarmes PON
    if (this.oltDownSet.has(olt.id)) return [];
    const oltState = states?.[olt.id];
    if (oltState && (oltState.sshError || oltState.overload?.state === 'protected')) return [];

    const nowMs = Date.parse(ts) || Date.now();
    const touched = [];

    for (const p of ponSummaryList) {
      if (!p?.iface) continue;
      const scopeKey = `pon:${olt.id}:${p.iface}`;
      const totNow = Number(p.tot || 0);
      const prevTot = this._lastPonTot.get(scopeKey);
      if (prevTot && prevTot.tot >= 10 && totNow < prevTot.tot * 0.7) {
        // Guard contra truncamento de tabela SSH/SNMP na OLT
        continue;
      }
      if (totNow > 0) this._lastPonTot.set(scopeKey, { tot: totNow, tsMs: nowMs });
      const act = Number(p.act || 0);
      const prevSnap = this._lastPonAct.get(scopeKey);
      this._lastPonAct.set(scopeKey, { act, tsMs: nowMs });

      const realtime = this.evaluateRealtimeTransitions({
        olt,
        iface: p.iface,
        ponRow: p,
        states,
        ts,
        requestSample
      });
      if (realtime.length > 0) {
        touched.push(...realtime);
        continue;
      }

      // Queda instantânea brusca entre dois polls consecutivos recentes (<= 5 min) mesmo antes do detalhe SSH das ONUs
      const activeInc = this._findActiveByScope(scopeKey);
      const isFreshPoll = prevSnap && nowMs - prevSnap.tsMs <= 300000;
      const stepDrop = isFreshPoll ? Math.max(0, prevSnap.act - act) : 0;
      const math = isFreshPoll && prevSnap.act >= 5 && stepDrop >= 5
        ? evaluateMassiveCertainty({
            k: stepDrop,
            n: Math.max(prevSnap.act, act + stepDrop),
            p0: 0.008,
            spreadSec: Math.round((nowMs - prevSnap.tsMs) / 1000),
            stdDevSec: 0,
            maxWindowSec: 300
          })
        : { certain: false };

      if (math.certain && !this.maintenanceScheduler?.isScopeMuted?.(olt.id, p.iface) && !this._sqlite?.isOutageSuppressedByManualNote?.({ oltId: olt.id, iface: p.iface })) {
        const isTotalOutage = act === 0 && stepDrop >= 5;
        const inc = this._advanceCandidateRound(
          scopeKey,
          {
            nowMs,
            olt,
            iface: p.iface,
            stepDrop,
            activeNowOnPon: act,
            hasExistingActive: Boolean(activeInc),
            kind: isTotalOutage ? 'possible_mass_pon' : 'pon_partial_cut',
            severity: 'warn',
            title: `${isTotalOutage ? 'Possível rompimento / queda total na PON' : 'Possível queda em massa na PON'} ${p.iface} (${olt.name})`,
            detail: `${stepDrop} ONUs caíram entre leituras consecutivas (${act}/${prevSnap.act} ativas agora • Z=${math.zScore}σ • p=${math.pValue.toExponential(1)}).`,
            totalOnus: prevSnap.act,
            dropRatio: Number((stepDrop / Math.max(1, prevSnap.act)).toFixed(2)),
            causeConfidence: Number((math.confidencePct / 100).toFixed(4)),
            evidence: {
              dyingGaspCount: 0,
              opticalLosCount: 0,
              snmpChanged: source === 'snmp',
              sshConfirmed: source === 'ssh',
              mathProof: math
            }
          },
          ts
        );
        if (inc) {
          touched.push(inc);
          if (typeof requestSample === 'function') {
            const lastSample = this._sampleCooldown.get(scopeKey) || 0;
            if (Date.now() - lastSample > 180000) {
              this._sampleCooldown.set(scopeKey, Date.now());
              Promise.resolve(requestSample(olt, p.iface, inc)).catch(() => {});
            }
          }
        }
      } else if (activeInc && !this._hasOpenBurstDrops(olt.id, p.iface)) {
        if (this.maintenanceScheduler?.isScopeMuted?.(olt.id, p.iface)) {
          const resolved = this._resolveScope(scopeKey, ts, `Silenciado pela janela de manutenção (${p.iface})`);
          if (resolved) touched.push(resolved);
        } else if (activeInc.manuallyConfirmed === true && Array.isArray(activeInc.affectedSerials) && activeInc.affectedSerials.length > 0) {
          const detOnus = states?.[olt.id]?.ponDetails?.[p.iface]?.onus || [];
          const activeOnPon = new Set(
            detOnus
              .filter((u) => /^ACTIVE/i.test(String(u.status || '')) && !/INACTIVE|INVALID/i.test(String(u.status || '')))
              .map((u) => String(u.serial || '').toLowerCase())
          );
          const stillOff = detOnus.length > 0
            ? activeInc.affectedSerials.filter((s) => !activeOnPon.has(String(s || '').toLowerCase())).length
            : Number(activeInc.stillOfflineCount ?? activeInc.affectedCount ?? 0);
          if (stillOff === 0 && detOnus.length > 0) {
            const resolved = this._resolveScope(scopeKey, ts, `Todas as ONUs da massiva confirmada retornaram em ${p.iface}`);
            if (resolved) touched.push(resolved);
          } else {
            const peak = Math.max(Number(activeInc.peakAffectedCount || activeInc.affectedCount || 0), activeInc.affectedSerials.length);
            activeInc.peakAffectedCount = peak;
            activeInc.stillOfflineCount = stillOff;
            activeInc.recoveredCount = Math.max(0, peak - stillOff);
            activeInc.updatedAt = ts;
            this._saveIncident(activeInc);
          }
        } else if (act > 0 && activeInc.manuallyConfirmed !== true) {
          const resolved = this._resolveScope(
            scopeKey,
            ts,
            `PON ${p.iface} normalizada (${act} ONUs ativas)`
          );
          if (resolved) touched.push(resolved);
        }
      }
    }
    return touched;
  }

  _hasOpenBurstDrops(oltId, iface) {
    return (this.dropEvents || []).some(
      (d) => d && d.oltId === oltId && d.iface === iface && !d.recoveredAt && d.eligibleForMass !== false && !d.inMaintenance
    );
  }

  evaluateRealtimeTransitions({ olt, iface = '', ponRow = null, states = {}, ts = new Date().toISOString(), requestSample = null } = {}) {
    if (!olt) return [];
    if (this.oltDownSet.has(olt.id)) return [];
    const oltState = states?.[olt.id];
    if (oltState && (oltState.sshError || oltState.overload?.state === 'protected')) return [];
    const nowMs = Date.parse(ts) || Date.now();
    const MAX_BURST_MS = 300 * 1000; // 5 minutos estritos
    const liveActiveMap = this._buildLiveActiveSerialLocations(states);
    const targetIfaces = iface
      ? [iface]
      : Array.from(
          new Set([
            ...((states?.[olt.id]?.summary?.ponSummary || []).map((p) => p.iface).filter(Boolean)),
            ...Object.keys(states?.[olt.id]?.ponDetails || {})
          ])
        );
    const touched = [];

    for (const pIface of targetIfaces) {
      const scopeKey = `pon:${olt.id}:${pIface}`;
      if (this.maintenanceScheduler?.isScopeMuted?.(olt.id, pIface) || this._sqlite?.isOutageSuppressedByManualNote?.({ oltId: olt.id, iface: pIface })) {
        const res = this._resolveScope(scopeKey, ts, `Suprimido por manutenção/regra manual em ${pIface}`);
        if (res) touched.push(res);
        continue;
      }

      const excludedNoise = { duplicateActive: 0, chronic: 0, voalleExcluded: 0, manualNote: 0, staleInactive: 0, insufficientHistory: 0 };
      const ponMaturity = this._sqlite?.getHistoryMaturityDays?.(olt.id, pIface) || { spanDays: 0 };
      const openEligible = (this.dropEvents || []).filter((d) => {
        if (!d || d.oltId !== olt.id || d.iface !== pIface || d.recoveredAt) return false;
        if (d.eligibleForMass === false || d.inMaintenance) {
          excludedNoise.staleInactive++;
          return false;
        }
        if (this._isDuplicateActiveElsewhere(d.serial, olt.id, pIface, liveActiveMap)) {
          excludedNoise.duplicateActive++;
          return false;
        }
        if (this._sqlite?.isChronicInactiveOnu?.(d.serial)) {
          excludedNoise.chronic++;
          return false;
        }
        const vc = this._lookupVoalleForOnu(d.serial, d.alias);
        if (this._isVoalleExcluded(vc)) {
          excludedNoise.voalleExcluded++;
          return false;
        }
        if (this._sqlite?.isOutageSuppressedByManualNote?.({ oltId: olt.id, iface: pIface, serial: d.serial, cto: vc?.cto || d.cto })) {
          excludedNoise.manualNote++;
          return false;
        }
        if (!d.wasRecentlyActive && ponMaturity.spanDays < 7) {
          excludedNoise.insufficientHistory++;
          return false;
        }
        if (this.onuTracker && !d.wasRecentlyActive && !this.onuTracker.isOnuEligibleForOutage(d.serial, nowMs, this.voalleCache)) {
          excludedNoise.staleInactive++;
          return false;
        }
        return true;
      });

      const activeInc = this._findActiveByScope(scopeKey);
      const activeSet = new Set((activeInc?.affectedSerials || []).map((s) => String(s).toLowerCase()));
      const burstDrops = openEligible.filter((d) => {
        const tMs = Date.parse(d.droppedAt || '');
        if (!Number.isNaN(tMs) && nowMs - tMs <= MAX_BURST_MS) return true;
        if (activeInc && activeSet.has(String(d.serial || '').toLowerCase())) return true;
        return false;
      });

      const pSummary = ponRow && ponRow.iface === pIface
        ? ponRow
        : states?.[olt.id]?.summary?.ponSummary?.find((p) => p.iface === pIface);
      const detOnus = states?.[olt.id]?.ponDetails?.[pIface]?.onus || [];
      const activeNowOnPon = pSummary
        ? Number(pSummary.act || 0)
        : detOnus.filter((u) => /^ACTIVE/i.test(String(u.status || '')) && !/INACTIVE|INVALID/i.test(String(u.status || ''))).length;

      // Agrupar também por CTO Voalle
      const byCto = new Map();
      for (const d of burstDrops) {
        const vc = this._lookupVoalleForOnu(d.serial, d.alias);
        const cto = String(vc?.cto || d.cto || '').trim();
        if (cto) {
          if (!byCto.has(cto)) byCto.set(cto, []);
          byCto.get(cto).push(d);
        }
      }
      let topCto = '';
      let topCtoList = [];
      for (const [ctoName, cList] of byCto.entries()) {
        if (cList.length > topCtoList.length) {
          topCto = ctoName;
          topCtoList = cList;
        }
      }

      const uniqueSerials = Array.from(new Set(burstDrops.map((d) => String(d.serial || '')).filter(Boolean)));
      const k = uniqueSerials.length;
      const tsList = burstDrops.map((d) => Date.parse(d.droppedAt || '')).filter((m) => !Number.isNaN(m));
      const spreadSec = tsList.length >= 2 ? Math.max(0, Math.round((Math.max(...tsList) - Math.min(...tsList)) / 1000)) : 0;
      const stdDevSec = computeStdDevSec(tsList);
      const activePoolN = Math.max(k, activeNowOnPon + k);

      const math = k >= 5 && spreadSec <= 300
        ? evaluateMassiveCertainty({ k, n: activePoolN, p0: 0.008, spreadSec, stdDevSec, maxWindowSec: 300 })
        : { certain: false, pValue: 1, zScore: 0, confidencePct: 0, dropRatio: activePoolN > 0 ? k / activePoolN : 0, isTotalCut: false };

      const ctoAllDown = topCto && topCtoList.length >= 4 && (() => {
        const ctoMembers = this.voalleCache?.listByCto?.(topCto) || [];
        if (ctoMembers.length >= 4) {
          const downSer = new Set(topCtoList.map((x) => x.serial.toLowerCase()));
          const activeMembers = ctoMembers.filter((m) => m.contractStatusNorm !== 'cancelled');
          return activeMembers.length >= 4 && activeMembers.every((m) => !m.serial || downSer.has(m.serial.toLowerCase()));
        }
        return false;
      })();

      const isTotalPonCut = k >= 4 && activeNowOnPon === 0 && spreadSec <= 300;
      const isConfirmed = Boolean((k >= 5 && math.certain) || isTotalPonCut || ctoAllDown);

      // Checa degradação óptica coletiva apenas em ONUs atualmente ACTIVE
      const degradedActive = detOnus.filter((u) => {
        const st = String(u.status || '').toUpperCase();
        if (!st.includes('ACTIVE')) return false;
        if (u.serial && this._sqlite?.isChronicInactiveOnu?.(u.serial)) return false;
        const vc = u.serial ? this._lookupVoalleForOnu(u.serial, u.alias) : null;
        if (this._isVoalleExcluded(vc)) return false;
        return typeof u.powerLevelDbm === 'number' && u.powerLevelDbm < -27.5;
      });

      const hasCandidate = isConfirmed ||
        (k >= 3 && spreadSec <= 300) ||
        topCtoList.length >= 3 ||
        degradedActive.length >= 4;

      if (hasCandidate) {
        const isAttenOnly = !isConfirmed && k < 3 && degradedActive.length >= 4;
        const serialsOut = isAttenOnly ? degradedActive.map((u) => u.serial) : uniqueSerials;
        const dg = burstDrops.filter((x) => classifyDeactivationCause(x.deactivationReason) === 'power_outage').length;
        const olos = burstDrops.filter((x) => classifyDeactivationCause(x.deactivationReason) === 'optical_los').length;
        const sampledTotal = dg + olos;
        const ctoLabel = isConfirmed ? (topCto || '') : (topCtoList.length >= 3 ? topCto : '');
        let kind = isAttenOnly ? 'possible_collective_attenuation' : ctoLabel ? 'possible_mass_cto' : 'possible_mass_pon';
        if (isConfirmed) {
          kind = isTotalPonCut || math.isTotalCut ? 'pon_fiber_cut' : ctoAllDown ? 'cto_outage' : 'pon_partial_cut';
          if (sampledTotal >= 2 && dg >= Math.ceil(sampledTotal * 0.5)) kind = 'power_outage_dying_gasp';
        }
        const title = isAttenOnly
          ? `Possível atenuação coletiva na ${pIface} (${olt.name})`
          : ctoLabel
          ? `Possível massiva na CTO ${ctoLabel} (${olt.name} ${pIface})`
          : `Possível massiva na PON ${pIface} (${olt.name})`;
        const detail = isAttenOnly
          ? `${degradedActive.length} ONUs ativas entraram juntas abaixo de -27.5 dBm.`
          : `${serialsOut.length} ONUs recém-ativas fora em ${spreadSec}s (${activeNowOnPon}/${activePoolN} ativas${ctoLabel ? ` • CTO ${ctoLabel}` : ''}${math.certain ? ` • Z=${math.zScore}σ` : ''}).`;

        const inc = this._advanceCandidateRound(
          scopeKey,
          {
            nowMs,
            olt,
            iface: pIface,
            serials: serialsOut,
            activeNowOnPon,
            hasExistingActive: Boolean(activeInc),
            kind,
            severity: 'warn',
            cto: ctoLabel,
            title,
            detail,
            totalOnus: isAttenOnly ? detOnus.length : activePoolN,
            dropRatio: Number((serialsOut.length / Math.max(1, isAttenOnly ? detOnus.length : activePoolN)).toFixed(2)),
            causeConfidence: math.certain ? Number((math.confidencePct / 100).toFixed(4)) : 0.72,
            evidence: {
              dyingGaspCount: dg,
              opticalLosCount: olos,
              sshConfirmed: true,
              possibleTrigger: kind,
              mathProof: math,
              excludedNoiseSummary: excludedNoise
            }
          },
          ts
        );
        if (inc) {
          touched.push(inc);
          if (isConfirmed && typeof requestSample === 'function') {
            const lastSample = this._sampleCooldown.get(scopeKey) || 0;
            if (Date.now() - lastSample > 180000) {
              this._sampleCooldown.set(scopeKey, Date.now());
              Promise.resolve(requestSample(olt, pIface, inc)).catch(() => {});
            }
          }
        }
      } else {
        this._pendingCandidates.delete(scopeKey);
        if (activeInc) {
          const resolved = this._resolveScope(
            scopeKey,
            ts,
            `PON ${pIface} normalizada (${activeNowOnPon} ativas)`
          );
          if (resolved) touched.push(resolved);
        }
      }
    }
    return touched;
  }

  enrichSampledCause(oltId, iface, sampleRes, ts = new Date().toISOString()) {
    if (!oltId || !iface || !sampleRes?.ok) return null;
    const scopeKey = `pon:${oltId}:${iface}`;
    const active = this._findActiveByScope(scopeKey);
    const dg = Number(sampleRes.dyingGaspCount || 0);
    const olos = Number(sampleRes.opticalAlarmCount || 0);
    const total = dg + olos;

    // Atualiza eventos individuais recentes dessa PON/seriais
    const bySerial = sampleRes.causesBySerial || {};
    for (const [serial, reason] of Object.entries(bySerial)) {
      const sLow = String(serial || '').toLowerCase();
      for (const d of this.dropEvents) {
        if (d.serial.toLowerCase() === sLow && !d.recoveredAt) {
          d.deactivationReason = reason;
          d.rootCause = classifyDeactivationCause(reason) === 'power_outage'
            ? 'power_outage'
            : active?.kind === 'pon_fiber_cut' || active?.kind === 'pon_partial_cut'
            ? 'pon_cut'
            : 'individual_los';
          if (active) d.incidentId = active.id;
          this._sqlite?.upsertOnuDropEvent(d);
        }
      }
    }

    if (!active || total === 0) return active;
    let kind = active.kind;
    let title = active.title;
    let causeConfidence = active.causeConfidence || 0.8;
    if (dg >= Math.ceil(total * 0.5)) {
      kind = 'power_outage_dying_gasp';
      title = `Queda elétrica confirmada (Dying Gasp) em ${iface} (${active.oltName})`;
      causeConfidence = 0.94;
    } else if (olos > dg) {
      kind = active.dropRatio >= 0.9 || active.affectedCount === active.totalOnus ? 'pon_fiber_cut' : 'pon_partial_cut';
      title = `${kind === 'pon_fiber_cut' ? 'Rompimento de fibra' : 'Queda em CTO/splitter'} confirmado em ${iface} (${active.oltName})`;
      causeConfidence = 0.92;
    }
    return this._upsertActiveIncident(
      scopeKey,
      {
        kind,
        title,
        detail: `${active.detail} Amostragem: ${sampleRes.summaryCause}.`,
        causeConfidence,
        evidence: {
          ...(active.evidence || {}),
          dyingGaspCount: dg,
          opticalLosCount: olos,
          sshConfirmed: true
        }
      },
      ts
    );
  }

  recordOnuDrop({ serial, alias = '', oltId, oltName, oltHost = '', iface = '', slot = null, port = null, onuId = null, droppedAt, prevRxDbm = null, distanceKm = null, deactivationReason = '', wasRecentlyActive = false }) {
    const cleanSerial = String(serial || '').trim();
    if (!cleanSerial) return null;
    const sLow = cleanSerial.toLowerCase();
    const ts = droppedAt || new Date().toISOString();
    const nowMs = Date.parse(ts) || Date.now();

    const activePon = iface ? this._findActiveByScope(`pon:${oltId}:${iface}`) : null;
    const activeOlt = this._findActiveByScope(`olt:${oltId}`);
    const parentInc = activeOlt || activePon || null;

    const vc = this._lookupVoalleForOnu(cleanSerial, alias);
    const inMaintenance = Boolean(this.maintenanceScheduler?.isScopeMuted?.(oltId, iface));
    let isDuplicateActive = this._isDuplicateActiveElsewhere(cleanSerial, oltId, iface);
    if (!isDuplicateActive && this._sqlite?.getOnuInventoryBySerial) {
      try {
        const inv = this._sqlite.getOnuInventoryBySerial(cleanSerial);
        if (
          inv &&
          String(inv.status || '').toUpperCase() === 'ACTIVE' &&
          inv.olt_id &&
          (inv.olt_id !== oltId || (iface && inv.gpon_iface && inv.gpon_iface.toLowerCase() !== iface.toLowerCase()))
        ) {
          isDuplicateActive = true;
        }
      } catch {}
    }
    if (isDuplicateActive) {
      return null;
    }
    let eligibleForMass =
      !this._isVoalleExcluded(vc) &&
      !this._sqlite?.isChronicInactiveOnu?.(cleanSerial) &&
      !this._sqlite?.isOutageSuppressedByManualNote?.({ oltId, iface, serial: cleanSerial, cto: vc?.cto || '' });
    if (eligibleForMass && !wasRecentlyActive && this.onuTracker && typeof this.onuTracker.isOnuEligibleForOutage === 'function') {
      eligibleForMass = this.onuTracker.isOnuEligibleForOutage(cleanSerial, nowMs, this.voalleCache);
    }

    let rootCause = classifyDeactivationCause(deactivationReason);
    if (activeOlt) rootCause = 'olt_down';
    else if (activePon?.kind === 'power_outage_dying_gasp') rootCause = 'power_outage';
    else if (activePon && eligibleForMass) rootCause = 'pon_cut';
    else if (rootCause === 'unknown') rootCause = 'pending_cause';

    const open = this.dropEvents.find((d) => d.serial.toLowerCase() === sLow && !d.recoveredAt);
    if (open) {
      // NUNCA sobrescreve open.droppedAt original: evita falso positivo de ONU offline há meses parecer recente
      if (alias) open.alias = alias;
      if (prevRxDbm !== null && prevRxDbm !== undefined) open.prevRxDbm = prevRxDbm;
      if (deactivationReason) open.deactivationReason = deactivationReason;
      if (vc?.cto && !open.cto) open.cto = vc.cto;
      open.rootCause = rootCause;
      if (!eligibleForMass) open.eligibleForMass = false;
      if (inMaintenance) open.inMaintenance = true;
      if (parentInc && !open.incidentId && eligibleForMass && !inMaintenance) open.incidentId = parentInc.id;
      this._saveDropEvent(open);
      return open;
    }

    const ev = {
      id: `drp-${crypto.randomBytes(6).toString('hex')}`,
      serial: cleanSerial,
      alias: alias || '',
      cto: vc?.cto || '',
      oltId,
      oltName: oltName || '',
      oltHost: oltHost || '',
      iface: iface || '',
      slot,
      port,
      onuId,
      droppedAt: ts,
      recoveredAt: null,
      durationSec: null,
      prevRxDbm,
      distanceKm,
      deactivationReason: deactivationReason || null,
      rootCause,
      wasRecentlyActive: Boolean(wasRecentlyActive),
      eligibleForMass,
      inMaintenance,
      incidentId: parentInc && eligibleForMass && !inMaintenance ? parentInc.id : null
    };
    this._saveDropEvent(ev);
    if (!ev.deactivationReason && this._onConfirmedDrop) {
      try {
        this._onConfirmedDrop({ oltId, iface, serial: cleanSerial, dropId: ev.id });
      } catch {}
    }
    if (parentInc && eligibleForMass && !inMaintenance) {
      this._upsertActiveIncident(parentInc.scopeKey, { affectedSerials: [cleanSerial] }, ts);
    }
    return ev;
  }

  markOnuRecovered(serial, ts = new Date().toISOString()) {
    const sLow = String(serial || '').trim().toLowerCase();
    if (!sLow) return null;
    let updated = null;
    const toRemoveIds = new Set();
    for (const d of this.dropEvents) {
      if (d.serial.toLowerCase() === sLow && !d.recoveredAt) {
        const startMs = Date.parse(d.droppedAt || '');
        let endMs = Date.parse(ts);
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
          endMs = Math.max(Date.now(), startMs + 1000);
          ts = new Date(endMs).toISOString();
        }
        d.recoveredAt = ts;
        if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
          d.durationSec = Math.max(1, Math.round((endMs - startMs) / 1000));
        }
        const hasRealReason = Boolean(d.deactivationReason && !/^(none|unknown|null)$/i.test(String(d.deactivationReason).trim()));
        if (d.durationSec !== null && d.durationSec < 15 && !hasRealReason && !d.incidentId) {
          toRemoveIds.add(d.id);
          try {
            this._sqlite?.deleteOnuDropEvent?.(d.id);
          } catch {}
          continue;
        }
        this._saveDropEvent(d);
        updated = d;
      }
    }
    if (toRemoveIds.size > 0) {
      this.dropEvents = this.dropEvents.filter((d) => !toRemoveIds.has(d.id));
    }
    return updated;
  }

  setDropReason(serial, reason) {
    const sLow = String(serial || '').trim().toLowerCase();
    const clean = String(reason || '').trim();
    if (!sLow || !clean) return;
    for (const d of this.dropEvents) {
      if (d.serial.toLowerCase() === sLow && !d.recoveredAt) {
        d.deactivationReason = clean;
        if (!d.incidentId) {
          const cls = classifyDeactivationCause(clean);
          d.rootCause = cls === 'power_outage' ? 'dying_gasp' : cls === 'optical_los' ? 'individual_los' : /admin|disable/i.test(clean) ? 'admin_down' : 'unclassified_drop';
        }
        this._saveDropEvent(d);
      }
    }
  }

  listIncidents({ activeOnly = false, oltId = '', kind = '', severity = '', limit = 200 } = {}) {
    let list = this.incidents || [];
    if (activeOnly === true || activeOnly === 'true') list = list.filter((i) => !i.resolvedAt);
    if (oltId) list = list.filter((i) => i.oltId === oltId || (i.evidence?.downOltIds || []).includes(oltId));
    if (kind) list = list.filter((i) => String(i.kind || '').toLowerCase() === String(kind).toLowerCase());
    if (severity) list = list.filter((i) => String(i.severity || '').toLowerCase() === String(severity).toLowerCase());
    return list.slice(0, Math.max(1, Math.min(600, Number(limit) || 200)));
  }

  queryDropEvents({ serial = '', oltId = '', iface = '', cause = '', from = '', to = '', includeRecovered = true, limit = 500, offset = 0 } = {}) {
    if (this._sqlite?.available) {
      const sqlRes = this._sqlite.queryOnuDropEventsSql({ serial, oltId, iface, cause, from, to, includeRecovered, limit, offset });
      if (sqlRes) return sqlRes;
    }
    const sQ = String(serial || '').trim().toLowerCase();
    const fromMs = from ? Date.parse(from) : 0;
    const toNorm = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '').trim()) ? `${String(to).trim()}T23:59:59.999` : to;
    const toMs = toNorm ? Date.parse(toNorm) : 0;
    const filtered = (this.dropEvents || []).filter((d) => {
      if (!d) return false;
      if (!includeRecovered && d.recoveredAt) return false;
      if (sQ && !String(d.serial || '').toLowerCase().includes(sQ) && !String(d.alias || '').toLowerCase().includes(sQ)) return false;
      if (oltId && d.oltId !== oltId) return false;
      if (iface && d.iface !== iface) return false;
      if (cause && String(d.rootCause || '').toLowerCase() !== String(cause).toLowerCase()) return false;
      const t = d.droppedAt ? Date.parse(d.droppedAt) : 0;
      if (fromMs && !Number.isNaN(fromMs) && t < fromMs) return false;
      if (toMs && !Number.isNaN(toMs) && t > toMs) return false;
      return true;
    });
    const off = Math.max(0, Number(offset) || 0);
    const lim = Math.max(1, Math.min(50000, Number(limit) || 500));
    return {
      total: filtered.length,
      items: filtered.slice(off, off + lim)
    };
  }

  scanCurrentStates({ olts = [], states = {} } = {}, ts = new Date().toISOString()) {
    const touched = [];
    const nowMs = Date.parse(ts) || Date.now();
    for (const olt of olts || []) {
      const st = states?.[olt.id];
      if (!st) continue;
      const isUp = st.status !== 'offline';
      const evOlt = this.evaluateOltTransition(olt, isUp, ts);
      if (evOlt) touched.push(evOlt);
      if (!isUp) continue;
      if (st.sshError || st.overload?.state === 'protected') continue;

      // Encerra incidentes PON ativos que não têm confirmação estatística de queda simultânea nos últimos 180s
      // (Incidentes confirmados manualmente só fecham quando todas as ONUs retornam)
      const ponSummary = Array.isArray(st?.summary?.ponSummary) ? st.summary.ponSummary : [];
      for (const p of ponSummary) {
        if (!p?.iface) continue;
        const scopeKey = `pon:${olt.id}:${p.iface}`;
        const active = this._findActiveByScope(scopeKey);
        if (!active) continue;
        if (active.manuallyConfirmed === true) {
          const detOnus = st?.ponDetails?.[p.iface]?.onus || [];
          const aff = Array.isArray(active.affectedSerials) ? active.affectedSerials : [];
          if (detOnus.length > 0 && aff.length > 0) {
            const activeOnPon = new Set(
              detOnus
                .filter((u) => /^ACTIVE/i.test(String(u.status || '')) && !/INACTIVE|INVALID/i.test(String(u.status || '')))
                .map((u) => String(u.serial || '').toLowerCase())
            );
            const stillOff = aff.filter((s) => !activeOnPon.has(String(s || '').toLowerCase())).length;
            const peak = Math.max(Number(active.peakAffectedCount || active.affectedCount || 0), aff.length);
            active.peakAffectedCount = peak;
            active.stillOfflineCount = stillOff;
            active.recoveredCount = Math.max(0, peak - stillOff);
            if (stillOff === 0) {
              const res = this._resolveScope(scopeKey, ts, `Massiva confirmada normalizada em ${p.iface}`);
              if (res) touched.push(res);
            } else {
              active.updatedAt = ts;
              this._saveIncident(active);
            }
          }
          continue;
        }
        const recentOpenDrops = (this.dropEvents || []).filter((d) => {
          if (d.oltId !== olt.id || d.iface !== p.iface || d.recoveredAt) return false;
          const tMs = Date.parse(d.droppedAt || '');
          return !Number.isNaN(tMs) && nowMs - tMs <= 180000;
        });
        const timestamps = recentOpenDrops.map((d) => Date.parse(d.droppedAt || '')).filter((m) => !Number.isNaN(m));
        const spreadSec = timestamps.length >= 2 ? (Math.max(...timestamps) - Math.min(...timestamps)) / 1000 : 0;
        const stdDevSec = computeStdDevSec(timestamps);
        const tot = Math.max(recentOpenDrops.length, Number(p.tot || 0), Number(p.act || 0) + recentOpenDrops.length);
        const math = evaluateMassiveCertainty({
          k: recentOpenDrops.length,
          n: tot,
          p0: 0.008,
          spreadSec,
          stdDevSec
        });
        if (!math.certain && active.evidence?.mathProof?.certain !== true) {
          const res = this._resolveScope(scopeKey, ts, 'Encerrado na reanálise estrita: sem queda simultânea confirmada');
          if (res) touched.push(res);
        }
      }
    }
    return {
      scannedOlts: (olts || []).length,
      touchedCount: touched.length,
      activeIncidents: this.listIncidents({ activeOnly: true, limit: 200 }),
      scannedAt: ts
    };
  }

  getAnalytics({
    olts = [],
    states = {},
    windowHours = 24,
    oltId = '',
    iface = '',
    cause = '',
    search = '',
    from = '',
    to = '',
    activeOnly = false
  } = {}) {
    const nowMs = Date.now();
    const hoursNum = Math.max(1, Math.min(720, Number(windowHours) || 24));
    const fromMs = from ? Date.parse(from) : nowMs - hoursNum * 3600 * 1000;
    const toNorm = /^\d{4}-\d{2}-\d{2}$/.test(String(to || '').trim()) ? `${String(to).trim()}T23:59:59.999` : to;
    const toMs = toNorm ? Date.parse(toNorm) : nowMs + 60000;
    const cleanOlt = String(oltId || '').trim();
    const cleanIface = String(iface || '').trim();
    const cleanCause = String(cause || '').trim().toLowerCase();
    const cleanSearch = String(search || '').trim().toLowerCase();
    const onlyActive = activeOnly === true || activeOnly === 'true';

    const oltMap = new Map();
    for (const o of olts || []) {
      oltMap.set(o.id, o);
    }
    const getOltMeta = (id) => {
      const o = oltMap.get(id);
      return {
        name: o?.name || id || '',
        alias: o?.alias || o?.displayName || o?.name || id || '',
        originGroup: o?.originGroup || ''
      };
    };

    const matchesSearch = (hay) => !cleanSearch || String(hay || '').toLowerCase().includes(cleanSearch);

    // 1) Filtrar quedas individuais na janela (base SQLite / RAM do servidor — 100% isolada ParksNM)
    const filteredDrops = [];
    for (const d of this.dropEvents || []) {
      if (!d) continue;
      if (d.eligibleForMass === false) continue;
      if (cleanOlt && d.oltId !== cleanOlt) continue;
      if (cleanIface && d.iface !== cleanIface) continue;
      if (cleanCause && String(d.rootCause || '').toLowerCase() !== cleanCause) continue;
      if (onlyActive && d.recoveredAt) continue;
      const tMs = d.droppedAt ? Date.parse(d.droppedAt) : 0;
      if (!onlyActive && fromMs && !Number.isNaN(fromMs) && tMs && tMs < fromMs) continue;
      if (toMs && !Number.isNaN(toMs) && tMs && tMs > toMs) continue;

      const meta = getOltMeta(d.oltId);
      const vc = d.serial ? this._lookupVoalleForOnu(d.serial, d.alias) : null;
      if (vc?.contractStatusNorm === 'cancelled') continue;
      const hay = `${d.serial} ${d.alias} ${vc?.clientName || ''} ${vc?.cto || ''} ${meta.name} ${meta.alias} ${d.iface} ${d.deactivationReason || ''}`;
      if (!matchesSearch(hay)) continue;

      filteredDrops.push({
        ...d,
        oltName: d.oltName || meta.name,
        oltAlias: meta.alias,
        cto: vc?.cto || d.cto || '',
        clientName: vc?.clientName || '',
        pppoe: vc?.pppoe || '',
        contractId: vc?.contractId || '',
        erpStatus: vc?.erpStatus || '',
        lastTicketProtocol: vc?.lastTicketProtocol || ''
      });
    }

    // 2) Detecção temporal estrita de massivos no servidor (janela deslizante de 3 min = 180s por OLT+PON + Binomial + Z-score + σt)
    const byPon = new Map();
    for (const d of filteredDrops) {
      if (!d.oltId || !d.iface) continue;
      const key = `${d.oltId}|${d.iface}`;
      if (!byPon.has(key)) byPon.set(key, []);
      byPon.get(key).push(d);
    }

    const BUCKET_MS = 3 * 60 * 1000;
    const BURST_THRESHOLD = 5;
    const detectedBursts = [];

    for (const [key, list] of byPon.entries()) {
      const sorted = list
        .map((d) => ({ ...d, _ms: Date.parse(d.droppedAt || '') || 0 }))
        .filter((d) => d._ms > 0)
        .sort((a, b) => a._ms - b._ms);
      if (sorted.length < BURST_THRESHOLD) continue;

      const [bOltId, bIface] = key.split('|');
      const st = states?.[bOltId];
      const ponRow = st?.summary?.ponSummary?.find((p) => p.iface === bIface);
      const baselineN = Math.max(Number(ponRow?.tot || 0), Number(ponRow?.act || 0), 1);
      // Taxa basal empírica da PON na janela, limitada para evitar viés por rajada única
      const p0Est = Math.max(
        0.008,
        Math.min(0.035, sorted.length / Math.max(1, hoursNum * 20 * baselineN))
      );

      let left = 0;
      let lastPushEnd = -1;
      for (let right = 0; right < sorted.length; right += 1) {
        while (sorted[right]._ms - sorted[left]._ms > BUCKET_MS) left += 1;
        const win = sorted.slice(left, right + 1);
        const uniqueSerials = Array.from(new Set(win.map((x) => String(x.serial || '').toLowerCase()).filter(Boolean)));
        if (uniqueSerials.length < BURST_THRESHOLD) continue;

        const startMs = win[0]._ms;
        const endMs = win[win.length - 1]._ms;
        const spreadSec = Math.max(0, (endMs - startMs) / 1000);
        const stdDevSec = computeStdDevSec(win.map((x) => x._ms));
        const effectiveN = Math.max(uniqueSerials.length, Number(ponRow?.tot || 0), Number(ponRow?.act || 0) + uniqueSerials.length);
        const math = evaluateMassiveCertainty({
          k: uniqueSerials.length,
          n: effectiveN,
          p0: p0Est,
          spreadSec,
          stdDevSec,
          maxWindowSec: 180
        });

        // Regra estrita: SE não houver certeza matemática absoluta, rejeitar (zero falsos positivos)
        if (!math.certain) continue;

        const meta = getOltMeta(bOltId);
        const dg = win.filter((x) => classifyDeactivationCause(x.deactivationReason) === 'power_outage').length;
        const olos = win.filter((x) => classifyDeactivationCause(x.deactivationReason) === 'optical_los').length;
        const openCount = win.filter((x) => !x.recoveredAt).length;
        const classification =
          dg >= Math.ceil(win.length * 0.45) && dg >= 2
            ? 'power_outage_dying_gasp'
            : math.isTotalCut
            ? 'pon_fiber_cut'
            : 'pon_mass_burst';

        const burstObj = {
          id: `burst-${bOltId}-${bIface}-${Math.floor(startMs / BUCKET_MS)}`,
          oltId: bOltId,
          oltName: meta.name,
          oltAlias: meta.alias,
          iface: bIface,
          startedAt: new Date(startMs).toISOString(),
          endedAt: new Date(endMs).toISOString(),
          affectedCount: uniqueSerials.length,
          totalPonOnus: effectiveN,
          openNowCount: openCount,
          active: openCount >= BURST_THRESHOLD || (ponRow && Number(ponRow.tot || 0) >= BURST_THRESHOLD && Number(ponRow.act || 0) === 0 && openCount >= 3),
          dyingGaspCount: dg,
          opticalLosCount: olos,
          classification,
          confidencePct: math.confidencePct,
          mathProof: math,
          title:
            classification === 'power_outage_dying_gasp'
              ? `Rajada Elétrica Confirmada (Dying Gasp) na ${bIface} (${meta.alias})`
              : classification === 'pon_fiber_cut'
              ? `Rompimento Total Confirmado na ${bIface} (${meta.alias})`
              : `Queda Massiva Simultânea Confirmada na ${bIface} (${meta.alias})`,
          affectedOnus: win.slice(0, 30).map((x) => ({
            serial: x.serial,
            alias: x.alias,
            clientName: x.clientName,
            pppoe: x.pppoe,
            droppedAt: x.droppedAt,
            recoveredAt: x.recoveredAt,
            durationSec: x.durationSec,
            deactivationReason: x.deactivationReason
          }))
        };

        if (lastPushEnd >= startMs && detectedBursts.length > 0 && detectedBursts[detectedBursts.length - 1].oltId === bOltId && detectedBursts[detectedBursts.length - 1].iface === bIface) {
          const prev = detectedBursts[detectedBursts.length - 1];
          if (burstObj.affectedCount >= prev.affectedCount) {
            detectedBursts[detectedBursts.length - 1] = { ...burstObj, startedAt: prev.startedAt };
          }
        } else {
          detectedBursts.push(burstObj);
        }
        lastPushEnd = endMs;
      }
    }

    const filteredBursts = onlyActive ? detectedBursts.filter((b) => b.active) : detectedBursts;
    filteredBursts.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || b.startedAt.localeCompare(a.startedAt));

    // 3) Filtrar incidentes registrados e enriquecer
    const filteredIncidents = [];
    for (const inc of this.incidents || []) {
      if (!inc) continue;
      if (cleanOlt && inc.oltId !== cleanOlt && !(inc.evidence?.downOltIds || []).includes(cleanOlt)) continue;
      if (cleanIface && inc.iface !== cleanIface) continue;
      if (onlyActive && inc.resolvedAt) continue;
      const tMs = inc.startedAt ? Date.parse(inc.startedAt) : 0;
      if (!onlyActive && fromMs && !Number.isNaN(fromMs) && tMs && tMs < fromMs) continue;
      if (toMs && !Number.isNaN(toMs) && tMs && tMs > toMs) continue;
      const meta = getOltMeta(inc.oltId);
      const affectedClients = this._enrichAffectedClients(inc.affectedSerials || [], inc.oltId, inc.iface);
      const clientsHay = affectedClients.map((c) => `${c.clientName} ${c.contractId} ${c.cto}`).join(' ');
      const hay = `${inc.title || ''} ${inc.detail || ''} ${inc.cto || ''} ${meta.name} ${meta.alias} ${inc.iface || ''} ${(inc.affectedSerials || []).join(' ')} ${clientsHay}`;
      if (!matchesSearch(hay)) continue;
      const stMs = inc.startedAt ? Date.parse(inc.startedAt) : 0;
      const enMs = inc.resolvedAt ? Date.parse(inc.resolvedAt) : nowMs;
      const durationSec = stMs && enMs >= stMs ? Math.round((enMs - stMs) / 1000) : null;
      filteredIncidents.push({
        ...inc,
        tier: inc.manuallyConfirmed === true || inc.autoConfirmed === true ? 'confirmed' : 'possible',
        oltAlias: meta.alias,
        durationSec,
        affectedClients: affectedClients.slice(0, 20)
      });
    }

    // 4) Top PONs Instáveis & Top ONUs Reincidentes (Flapping)
    const ponAgg = new Map();
    const onuAgg = new Map();
    let dgWindow = 0;
    let olosWindow = 0;
    let recoveredDurSum = 0;
    let recoveredCount = 0;
    let activeOfflineNow = 0;

    for (const d of filteredDrops) {
      const c = classifyDeactivationCause(d.deactivationReason);
      if (c === 'power_outage') dgWindow += 1;
      else if (c === 'optical_los') olosWindow += 1;
      if (!d.recoveredAt) activeOfflineNow += 1;
      if (typeof d.durationSec === 'number' && d.durationSec > 0) {
        recoveredDurSum += d.durationSec;
        recoveredCount += 1;
      }

      if (d.oltId && d.iface) {
        const pk = `${d.oltId}|${d.iface}`;
        if (!ponAgg.has(pk)) {
          const st = states?.[d.oltId];
          const pRow = st?.summary?.ponSummary?.find((p) => p.iface === d.iface);
          ponAgg.set(pk, {
            oltId: d.oltId,
            oltName: d.oltName,
            oltAlias: d.oltAlias,
            iface: d.iface,
            totalDrops: 0,
            serials: new Set(),
            activeOfflineNow: 0,
            ponActNow: pRow?.act ?? null,
            ponTotNow: pRow?.tot ?? null,
            lastDropAt: d.droppedAt
          });
        }
        const pa = ponAgg.get(pk);
        pa.totalDrops += 1;
        if (d.serial) pa.serials.add(d.serial.toLowerCase());
        if (!d.recoveredAt) pa.activeOfflineNow += 1;
        if (d.droppedAt > pa.lastDropAt) pa.lastDropAt = d.droppedAt;
      }

      if (d.serial) {
        const sk = d.serial.toLowerCase();
        if (!onuAgg.has(sk)) {
          onuAgg.set(sk, {
            serial: d.serial,
            alias: d.alias || '',
            clientName: d.clientName || '',
            pppoe: d.pppoe || '',
            oltId: d.oltId || '',
            oltName: d.oltName || '',
            oltAlias: d.oltAlias || '',
            iface: d.iface || '',
            dropCount: 0,
            openNow: false,
            totalDowntimeSec: 0,
            lastDroppedAt: d.droppedAt,
            lastReason: d.deactivationReason || d.rootCause || '',
            prevRxDbm: d.prevRxDbm ?? null
          });
        }
        const oa = onuAgg.get(sk);
        oa.dropCount += 1;
        if (!d.recoveredAt) oa.openNow = true;
        if (typeof d.durationSec === 'number') oa.totalDowntimeSec += d.durationSec;
        if (d.droppedAt > oa.lastDroppedAt) {
          oa.lastDroppedAt = d.droppedAt;
          if (d.deactivationReason || d.rootCause) oa.lastReason = d.deactivationReason || d.rootCause;
        }
        if (!oa.alias && d.alias) oa.alias = d.alias;
        if (!oa.clientName && d.clientName) oa.clientName = d.clientName;
      }
    }

    const topUnstablePons = Array.from(ponAgg.values())
      .map((p) => ({
        oltId: p.oltId,
        oltName: p.oltName,
        oltAlias: p.oltAlias,
        iface: p.iface,
        totalDrops: p.totalDrops,
        uniqueOnus: p.serials.size,
        activeOfflineNow: p.activeOfflineNow,
        ponActNow: p.ponActNow,
        ponTotNow: p.ponTotNow,
        lastDropAt: p.lastDropAt
      }))
      .sort((a, b) => b.totalDrops - a.totalDrops || b.uniqueOnus - a.uniqueOnus)
      .slice(0, 10);

    const topFlappingOnus = Array.from(onuAgg.values())
      .sort((a, b) => b.dropCount - a.dropCount || (b.openNow ? 1 : 0) - (a.openNow ? 1 : 0))
      .slice(0, 15);

    const activeIncidentsList = filteredIncidents.filter((i) => !i.resolvedAt);
    const activeConfirmedCount = activeIncidentsList.filter((i) => i.tier !== 'possible').length;
    const activePossibleCount = activeIncidentsList.filter((i) => i.tier === 'possible').length;
    const activeIncidentsCount = activeConfirmedCount;
    const activeBurstsCount = filteredBursts.filter((b) => b.active).length;

    return {
      summary: {
        activeMassCount: Math.max(activeConfirmedCount, activeBurstsCount),
        activeConfirmedCount,
        activePossibleCount,
        activeIncidentsCount,
        activeBurstsCount,
        totalIncidentsWindow: filteredIncidents.length,
        totalBurstsWindow: filteredBursts.length,
        totalDropsWindow: filteredDrops.length,
        sqliteDropCount: (this.dropEvents || []).length,
        activeOfflineDropsNow: activeOfflineNow,
        dyingGaspCount: dgWindow,
        opticalLosCount: olosWindow,
        mttrSec: recoveredCount > 0 ? Math.round(recoveredDurSum / recoveredCount) : null,
        windowHours: hoursNum,
        serverUpdatedAt: new Date(nowMs).toISOString()
      },
      incidents: filteredIncidents.slice(0, 200),
      detectedBursts: filteredBursts.slice(0, 60),
      topUnstablePons,
      topFlappingOnus,
      dropEvents: filteredDrops.slice(0, 300)
    };
  }

  getRadar({ olts = [], maintenanceScheduler = null } = {}) {
    const oltMap = new Map();
    for (const o of olts || []) oltMap.set(o.id, o);
    const nowMs = Date.now();
    const active = (this.incidents || []).filter((i) => i && !i.resolvedAt);
    const confirmed = [];
    const possible = [];
    for (const inc of active) {
      const o = oltMap.get(inc.oltId);
      const stMs = inc.startedAt ? Date.parse(inc.startedAt) : 0;
      const tier = inc.manuallyConfirmed === true || inc.autoConfirmed === true ? 'confirmed' : 'possible';
      const enriched = {
        ...inc,
        tier,
        manuallyConfirmed: tier === 'confirmed',
        oltAlias: o?.alias || o?.displayName || inc.oltName || inc.oltId || '',
        durationSec: stMs && nowMs >= stMs ? Math.round((nowMs - stMs) / 1000) : 0,
        affectedClients: this._enrichAffectedClients(inc.affectedSerials || [], inc.oltId, inc.iface).slice(0, 18)
      };
      if (tier === 'possible') possible.push(enriched);
      else confirmed.push(enriched);
    }
    const verifying = Array.from(this._pendingCandidates.values()).map((c) => {
      const o = oltMap.get(c.oltId);
      return {
        scopeKey: c.scopeKey,
        oltId: c.oltId,
        oltName: c.oltName,
        oltAlias: o?.alias || o?.displayName || c.oltName || c.oltId,
        iface: c.iface,
        cto: c.cto || '',
        rounds: c.rounds,
        requiredRounds: this.recheckRounds,
        affectedCount: c.serials?.length || c.stepDrop || 0,
        firstSeenAt: new Date(c.firstSeenMs).toISOString(),
        lastRoundAt: new Date(c.lastRoundMs).toISOString()
      };
    });
    return {
      ok: true,
      confirmedCount: confirmed.length,
      possibleCount: possible.length,
      verifyingCount: verifying.length,
      incidents: [...confirmed, ...possible],
      confirmed,
      possible,
      verifying,
      mutedScopes: maintenanceScheduler?.listActiveMutedScopes?.() || [],
      updatedAt: new Date(nowMs).toISOString()
    };
  }
}

module.exports = {
  OutageCorrelator,
  classifyDeactivationCause,
  evaluateMassiveCertainty,
  binomialUpperTailPValue,
  binomialZScore
};
