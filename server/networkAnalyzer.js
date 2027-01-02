'use strict';

class NetworkAnalyzer {
  constructor({
    sqliteStore = null,
    onuTracker = null,
    outageCorrelator = null,
    voalleCache = null,
    getStatesMap = () => ({}),
    onFindingsUpdated = null
  } = {}) {
    this.sqlite = sqliteStore;
    this.onuTracker = onuTracker;
    this.outageCorrelator = outageCorrelator;
    this.voalleCache = voalleCache;
    this.getStatesMap = getStatesMap;
    this.onFindingsUpdated = typeof onFindingsUpdated === 'function' ? onFindingsUpdated : null;
    this._timer = null;
    this._maintTimer = null;
    this._lastRunAt = null;
    this._lastMaintAt = null;
    this._lastMaintResult = null;
    this._missingFindingCycles = new Map();
    this._lastCounts = {
      signalSamplesInserted: 0,
      chronicCount: 0,
      ponFlapsCount: 0,
      onuFlapsCount: 0,
      findingsOpen: 0,
      linksUpdated: 0
    };
  }

  _collectAutonomousFindings(states = {}, ponFlapRows = [], voalleStats = {}) {
    const findings = [];
    const serialLocations = new Map();
    const seenOpticalKeys = new Set();
    const voalleTotal = Number(voalleStats?.totalEntries || 0);
    const nowMs = Date.now();

    for (const [oltId, st] of Object.entries(states || {})) {
      const oltName = st?.summary?.oltName || oltId;
      for (const [iface, det] of Object.entries(st?.ponDetails || {})) {
        for (const u of det?.onus || []) {
          const ser = String(u?.serial || '').trim();
          if (!ser) continue;
          const sKey = ser.toLowerCase();
          const stUpper = String(u?.status || '').toUpperCase();
          const isActive = stUpper.includes('ACTIVE') && !stUpper.includes('INACTIVE') && !stUpper.includes('INVALID');

          if (!serialLocations.has(sKey)) serialLocations.set(sKey, []);
          serialLocations.get(sKey).push({
            oltId,
            oltName,
            iface,
            status: stUpper || 'UNKNOWN',
            alias: u.alias || ''
          });

          const rx = typeof u.powerLevelDbm === 'number' && Number.isFinite(u.powerLevelDbm) ? u.powerLevelDbm : null;
          const rssi = typeof u.rssiDbm === 'number' && Number.isFinite(u.rssiDbm) ? u.rssiDbm : null;
          if (isActive && ((rx !== null && rx <= -28.0) || (rssi !== null && rssi <= -30.0)) && !seenOpticalKeys.has(sKey)) {
            seenOpticalKeys.add(sKey);
            findings.push({
              findingKey: `opt_crit:${sKey}`,
              scopeType: 'onu',
              scopeKey: sKey,
              oltId,
              gponIface: iface,
              serialKey: sKey,
              category: 'optical_critical',
              severity: (rx !== null && rx <= -30.0) || (rssi !== null && rssi <= -32.0) ? 'critical' : 'warn',
              title: `Sinal óptico crítico em ${u.alias || ser} (${oltName} ${iface})`,
              facts: {
                serial: ser,
                alias: u.alias || '',
                rxDbm: rx,
                oltRssiDbm: rssi,
                collectedAt: det.collectedAt || null
              },
              hypothesis: {
                probableCause: rx !== null && rx <= -28.0 ? 'Atenuação severa no ramal/conector até a ONU' : 'Retorno upstream degradado (TX ONU ou splitter)',
                advisoryOnly: true
              }
            });
          }

          if (isActive && this.sqlite?.available) {
            const link = this.sqlite.getOnuVoalleLink(sKey);
            if (link && Number(link.confidenceScore || 0) >= 0.85) {
              const stNorm = String(link.contractStatusNorm || '').toLowerCase();
              if (stNorm === 'cancelled' || stNorm === 'suspended') {
                findings.push({
                  findingKey: `voalle_cancel_active:${sKey}`,
                  scopeType: 'onu',
                  scopeKey: sKey,
                  oltId,
                  gponIface: iface,
                  serialKey: sKey,
                  category: 'cancelled_contract_provisioned',
                  severity: 'warn',
                  title: `ONU ativa com contrato ${stNorm} no Voalle: ${link.clientName || u.alias || ser}`,
                  facts: {
                    serial: ser,
                    alias: u.alias || '',
                    contractId: link.contractId,
                    contractStatusNorm: stNorm,
                    erpStatusRaw: link.erpStatusRaw || '',
                    matchMethod: link.matchMethod,
                    confidenceScore: link.confidenceScore
                  },
                  hypothesis: {
                    probableCause: 'Contrato cancelado/suspenso no ERP mas ONU continua provisionada e ativa na OLT',
                    recommendedAction: 'Auditoria comercial/técnica humana (nunca desprovisionar automaticamente)',
                    advisoryOnly: true
                  }
                });
              }
            } else if (!link && voalleTotal >= 100) {
              const trackerRec = this.onuTracker?.onus?.[sKey];
              const ageMs = trackerRec?.firstSeenAt ? nowMs - (Date.parse(trackerRec.firstSeenAt) || nowMs) : 0;
              if (ageMs >= 24 * 3600 * 1000) {
                findings.push({
                  findingKey: `voalle_unlinked:${sKey}`,
                  scopeType: 'onu',
                  scopeKey: sKey,
                  oltId,
                  gponIface: iface,
                  serialKey: sKey,
                  category: 'active_onu_unlinked_voalle',
                  severity: 'info',
                  title: `ONU ativa sem vínculo no cache Voalle (${u.alias || ser})`,
                  facts: {
                    serial: ser,
                    alias: u.alias || '',
                    oltId,
                    iface,
                    voalleCacheSize: voalleTotal
                  },
                  hypothesis: {
                    probableCause: 'Serial/PPPoE divergente entre OLT e Voalle ou contrato não sincronizado',
                    advisoryOnly: true
                  }
                });
              }
            }
          }
        }

        // Fall back to onuIndex only when ponDetails wasn't loaded for that iface
        if (!det?.onus) continue;
      }

      const idxList = Array.isArray(st?.summary?.onuIndex) ? st.summary.onuIndex : [];
      for (const u of idxList) {
        const ser = String(u?.serial || '').trim();
        if (!ser) continue;
        const iface = String(u?.iface || '');
        if (st?.ponDetails?.[iface]?.onus?.length) continue;
        const sKey = ser.toLowerCase();
        if (!serialLocations.has(sKey)) serialLocations.set(sKey, []);
        serialLocations.get(sKey).push({
          oltId,
          oltName,
          iface,
          status: 'INDEX',
          alias: u.alias || ''
        });
      }
    }

    // Duplicate serials across OLTs/PONs
    for (const [sKey, locs] of serialLocations.entries()) {
      const uniqueLocs = [];
      const seenLoc = new Set();
      for (const l of locs) {
        const lk = `${l.oltId}:${l.iface}`;
        if (!seenLoc.has(lk)) {
          seenLoc.add(lk);
          uniqueLocs.push(l);
        }
      }
      if (uniqueLocs.length > 1) {
        const activeLocs = uniqueLocs.filter((l) => l.status.includes('ACTIVE') && !l.status.includes('INACTIVE'));
        const primary = activeLocs[0] || uniqueLocs[0];
        findings.push({
          findingKey: `dup_serial:${sKey}`,
          scopeType: 'onu',
          scopeKey: sKey,
          oltId: primary.oltId,
          gponIface: primary.iface,
          serialKey: sKey,
          category: 'duplicate_serial_across_olts',
          severity: activeLocs.length >= 1 ? 'warn' : 'info',
          title: `Serial duplicado em ${uniqueLocs.length} PONs (${sKey})`,
          facts: {
            serialKey: sKey,
            locations: uniqueLocs
          },
          hypothesis: {
            probableCause:
              activeLocs.length === 1
                ? `ONU ativa em ${primary.oltName} ${primary.iface} com registro fantasma antigo nas demais PONs`
                : 'Mesmo serial provisionado em múltiplos locais',
            advisoryOnly: true
          }
        });
      }
    }

    // Sudden optical drops (>= 3.0 dB vs 7d baseline)
    if (this.sqlite?.available) {
      const cmp = this.sqlite.getOpticalComparativeReport({ days: 7, minDeltaDb: 3.0, limit: 80 });
      for (const d of cmp.degradedOnus || []) {
        const sKey = String(d.serial || '').toLowerCase();
        if (!sKey || String(d.status || '').toUpperCase() !== 'ACTIVE') continue;
        findings.push({
          findingKey: `opt_drop:${sKey}`,
          scopeType: 'onu',
          scopeKey: sKey,
          oltId: d.oltId,
          gponIface: d.iface,
          serialKey: sKey,
          category: 'optical_sudden_drop',
          severity: d.lossDeltaDb >= 5.0 ? 'critical' : 'warn',
          title: `Queda abrupta de sinal (-${d.lossDeltaDb} dB) em ${d.alias || d.serial}`,
          facts: {
            serial: d.serial,
            currentRxDbm: d.currentRxDbm,
            avg7dRxDbm: d.avgRxDbm,
            lossDeltaDb: d.lossDeltaDb,
            samplesCount: d.samplesCount
          },
          hypothesis: {
            probableCause: 'Nova atenuação (curva/dobra na fibra, fusão úmida ou emenda degradada)',
            advisoryOnly: true
          }
        });
      }
    }

    // Rising physical GPON errors (BIP8 / FEC Uncorrected / CRC)
    if (this.sqlite?.listOnusWithErrors) {
      const errOnus = this.sqlite.listOnusWithErrors({ minDelta: 1, limit: 60 });
      for (const e of errOnus) {
        if (e.fecUncorrected > 0 || e.crcErrors >= 5 || e.lastErrorDelta >= 50) {
          findings.push({
            findingKey: `gpon_err:${e.serialKey}`,
            scopeType: 'onu',
            scopeKey: e.serialKey,
            oltId: e.oltId,
            gponIface: e.iface,
            serialKey: e.serialKey,
            category: 'gpon_phy_errors_rising',
            severity: e.fecUncorrected > 0 || e.crcErrors >= 10 ? 'critical' : 'warn',
            title: `Erros físicos GPON em ${e.alias || e.serial} (BIP8: ${e.bip8Errors}, FEC n/c: ${e.fecUncorrected}, CRC: ${e.crcErrors})`,
            facts: {
              serial: e.serial,
              alias: e.alias,
              bip8Errors: e.bip8Errors,
              fecUncorrected: e.fecUncorrected,
              crcErrors: e.crcErrors,
              lastErrorDelta: e.lastErrorDelta,
              checkedAt: e.lastDeepCheckAt
            },
            hypothesis: {
              probableCause: 'Conector sujo/microcurvatura no drop, splitter degradado ou transceptor com erro de modulação',
              advisoryOnly: true
            }
          });
        }
      }
    }

    // PON chronic flaps
    for (const p of ponFlapRows || []) {
      if (Number(p.drops1h || 0) >= 8 || Number(p.drops24h || 0) >= 25) {
        findings.push({
          findingKey: `pon_flap:${p.scopeKey}`,
          scopeType: 'pon',
          scopeKey: p.scopeKey,
          oltId: p.oltId,
          gponIface: p.iface,
          serialKey: '',
          category: 'pon_chronic_flap',
          severity: Number(p.drops1h || 0) >= 15 || Number(p.drops24h || 0) >= 40 ? 'critical' : 'warn',
          title: `PON instável com flaps recorrentes: ${p.iface} (${p.drops1h}/1h • ${p.drops24h}/24h)`,
          facts: {
            oltId: p.oltId,
            iface: p.iface,
            drops1h: p.drops1h,
            drops24h: p.drops24h,
            flappingOnusCount: p.flappingCount,
            topSerials: p.topSerials || []
          },
          hypothesis: {
            probableCause: 'SFP/GBIC com oscilação, ONU rogue transmitindo fora de janela ou cabo tronco intermitente',
            advisoryOnly: true
          }
        });
      }
    }

    return findings;
  }

  runPassNow({ nowIso = new Date().toISOString() } = {}) {
    if (!this.sqlite?.available) return { ok: false, reason: 'sqlite_unavailable' };
    const nowMs = Date.parse(nowIso) || Date.now();
    let signalSamplesInserted = 0;
    let oltSamplesInserted = 0;

    // 1) Amostragem óptica V2 + saúde histórica das OLTs (V3)
    const states = this.getStatesMap() || {};
    for (const [oltId, st] of Object.entries(states)) {
      if (!st) continue;
      const sum = st.summary || {};
      const oltName = sum.oltName || st.oltName || oltId;
      const online = Number(sum.totals?.active ?? sum.totals?.online ?? sum.onlineOnus ?? sum.activeOnus ?? 0);
      const offline = Number(sum.totals?.inactive ?? sum.offlineOnus ?? 0);
      const invalid = Number(sum.totals?.invalid ?? 0);
      const total = Number(sum.totals?.total ?? online + offline + invalid);
      const unconf = Array.isArray(sum.unconfiguredOnus) ? sum.unconfiguredOnus.length : 0;
      const cpu =
        typeof sum.cpu?.usagePct === 'number'
          ? sum.cpu.usagePct
          : typeof sum.resources?.cpuPct === 'number'
          ? sum.resources.cpuPct
          : typeof sum.cpuPct === 'number'
          ? sum.cpuPct
          : typeof sum.system?.cpuPct === 'number'
          ? sum.system.cpuPct
          : null;
      const ram =
        typeof sum.memory?.usedPct === 'number'
          ? sum.memory.usedPct
          : typeof sum.resources?.memUsedPct === 'number'
          ? sum.resources.memUsedPct
          : typeof sum.ramPct === 'number'
          ? sum.ramPct
          : null;
      const lat = typeof st.latencyMs === 'number' ? st.latencyMs : null;
      const ifStats = Array.isArray(sum.interfaces) ? sum.interfaces : [];
      let rxMbps = null;
      let txMbps = null;
      if (ifStats.length > 0) {
        let sumIn = 0;
        let sumOut = 0;
        for (const itf of ifStats) {
          if (/^(?:gpon|pon|xgpon)/i.test(String(itf.iface || ''))) {
            sumIn += Number(itf.inputRateKbps || 0);
            sumOut += Number(itf.outputRateKbps || 0);
          }
        }
        if (sumIn > 0 || sumOut > 0) {
          rxMbps = Number((sumIn / 1000).toFixed(2));
          txMbps = Number((sumOut / 1000).toFixed(2));
        }
      }
      if (
        this.sqlite.recordOltHealthSample?.({
          oltId,
          oltName,
          reachable: st.status !== 'offline',
          latencyMs: lat,
          cpuPct: cpu,
          ramPct: ram,
          totalOnus: total,
          onlineOnus: online,
          offlineOnus: offline,
          invalidOnus: invalid,
          unconfOnus: unconf,
          rxMbps,
          txMbps,
          sampledAt: nowIso
        })
      ) {
        oltSamplesInserted++;
      }
      // Registrar picos de recurso ou latência sustentada em olt_events (com dedup simples por chave)
      if (!this._oltSpikeState) this._oltSpikeState = new Map();
      const prevSpike = this._oltSpikeState.get(oltId) || { cpu: false, ram: false, lat: false };
      const cpuHigh = cpu !== null && cpu >= 85;
      const ramHigh = ram !== null && ram >= 85;
      const latHigh = lat !== null && lat >= 150;
      if (cpuHigh && !prevSpike.cpu) {
        this.sqlite.recordOltEvent?.({ oltId, oltName, eventType: 'cpu_spike', severity: 'warn', details: { cpuPct: cpu }, occurredAt: nowIso });
      }
      if (ramHigh && !prevSpike.ram) {
        this.sqlite.recordOltEvent?.({ oltId, oltName, eventType: 'ram_spike', severity: 'warn', details: { ramPct: ram }, occurredAt: nowIso });
      }
      if (latHigh && !prevSpike.lat) {
        this.sqlite.recordOltEvent?.({ oltId, oltName, eventType: 'latency_spike', severity: 'warn', details: { latencyMs: lat }, occurredAt: nowIso });
      }
      this._oltSpikeState.set(oltId, { cpu: cpuHigh, ram: ramHigh, lat: latHigh });

      if (!st.ponDetails) continue;
      const db = this.sqlite.db;
      const useTx = Boolean(db && typeof db.exec === 'function');
      if (useTx) {
        try {
          db.exec('BEGIN IMMEDIATE;');
        } catch {
          // ignore if transaction already active
        }
      }
      try {
        for (const [iface, det] of Object.entries(st.ponDetails)) {
          for (const u of det?.onus || []) {
            if (!u?.serial) continue;
            const rx = typeof u.powerLevelDbm === 'number' ? u.powerLevelDbm : null;
            const rssi = typeof u.rssiDbm === 'number' ? u.rssiDbm : null;
            const tx = typeof u.txDbm === 'number' ? u.txDbm : null;
            if (rx === null && rssi === null && tx === null) continue;
            if (
              this.sqlite.recordSignalSample({
                serial: u.serial,
                oltId,
                iface,
                rxDbm: rx,
                oltRssiDbm: rssi,
                txDbm: tx,
                status: u.status || '',
                sampledAt: det.collectedAt || nowIso
              })
            ) {
              signalSamplesInserted++;
            }
          }
        }
        if (useTx) {
          try {
            db.exec('COMMIT;');
          } catch {}
        }
      } catch (txErr) {
        if (useTx) {
          try {
            db.exec('ROLLBACK;');
          } catch {}
        }
        throw txErr;
      }
    }

    // 2) Classificação autônoma de inativas crônicas (>=7d offline ou >=2d nunca-ativa)
    const chronicRows = [];
    let chronicCount = 0;
    const onusMap = this.onuTracker?.onus || {};
    for (const rec of Object.values(onusMap)) {
      if (!rec?.serial) continue;
      const stUpper = String(rec.lastStatus || rec.status || '').toUpperCase();
      const isOff = stUpper === 'INACTIVE' || stUpper === 'INVALID';
      if (!isOff) {
        if (this.sqlite.isChronicInactiveOnu(rec.serial)) {
          chronicRows.push({
            serial: rec.serial,
            oltId: rec.oltId || '',
            iface: rec.iface || '',
            alias: rec.alias || '',
            lastActiveAt: rec.lastActiveAt || nowIso,
            daysOffline: 0,
            isChronic: false,
            updatedAt: nowIso
          });
        }
        continue;
      }
      const refIso = rec.lastActiveAt || rec.lastInactiveAt || rec.firstSeenAt || '';
      const refMs = refIso ? Date.parse(refIso) : 0;
      const daysOffline = refMs && nowMs > refMs ? Math.round(((nowMs - refMs) / 86400000) * 10) / 10 : 0;
      const neverActive = !rec.lastActiveAt;
      const isChronic = daysOffline >= 7 || (neverActive && daysOffline >= 2);
      if (isChronic) chronicCount++;
      if (isChronic || this.sqlite.isChronicInactiveOnu(rec.serial)) {
        chronicRows.push({
          serial: rec.serial,
          oltId: rec.oltId || '',
          iface: rec.iface || '',
          alias: rec.alias || '',
          firstInactiveAt: rec.lastInactiveAt || rec.firstSeenAt || null,
          lastActiveAt: rec.lastActiveAt || null,
          daysOffline,
          isChronic,
          updatedAt: nowIso
        });
      }
    }
    if (chronicRows.length > 0) {
      this.sqlite.upsertChronicInactiveBatch(chronicRows);
    }

    // 3) Consolidação SQL de flaps (1h / 24h / 7d) + limpeza automática de PONs zeradas
    const flapRes = this.sqlite.recomputeFlapsFromDrops(nowMs);

    // 4) Atualização incremental de vínculos ONU <-> Voalle (respeitando manual_override = 1)
    const linkRes = this.sqlite.recomputeOnuVoalleLinks({ refreshFts: false });

    // 5) Detecção e persistência de achados autônomos (somente leitura/diagnóstico)
    const voalleStats = this.voalleCache?.getStats ? this.voalleCache.getStats() : {};
    const detectedFindings = this._collectAutonomousFindings(states, flapRes.ponRows, voalleStats);
    const findingSync = this.sqlite.syncAnalysisFindingsCycle(detectedFindings, this._missingFindingCycles, 2);
    const activeFindings = this.sqlite.listAnalysisFindings({ state: 'active', limit: 200 });
    if (findingSync.upserted > 0 || findingSync.resolved > 0) {
      this.onFindingsUpdated?.({
        upserted: findingSync.upserted,
        resolved: findingSync.resolved,
        openCount: activeFindings.length
      });
    }

    this._lastRunAt = nowIso;
    this._lastCounts = {
      signalSamplesInserted,
      oltSamplesInserted,
      chronicCount,
      ponFlapsCount: flapRes.ponFlapsCount || 0,
      onuFlapsCount: flapRes.onuFlapsCount || 0,
      findingsOpen: activeFindings.length,
      linksUpdated: linkRes.linked || 0
    };
    return { ok: true, ...this._lastCounts, lastRunAt: this._lastRunAt };
  }

  runRetentionNow({ forceVacuum = false } = {}) {
    if (!this.sqlite?.available) return { ok: false };
    const now = new Date();
    const hour = now.getHours();
    const todayDate = now.toISOString().slice(0, 10);
    const lastMaintDate = this.sqlite.getMeta('last_daily_maint_date')?.value || '';
    const dueDaily = Boolean(forceVacuum || (hour === 3 && lastMaintDate !== todayDate) || !lastMaintDate);
    if (!dueDaily) {
      return { ok: true, skipped: true, lastMaintDate };
    }
    const res = this.sqlite.runPeriodicMaintenance({
      dropRetentionDays: 90,
      maxDropRows: 100000,
      signalRetentionDays: 90,
      oltHealthRetentionDays: 90,
      ponEventsRetentionDays: 90,
      findingsRetentionDays: 30,
      outageRetentionDays: 60,
      runVacuum: Boolean(forceVacuum || hour === 3)
    });
    if (res.ok) {
      this.sqlite.setMeta('last_daily_maint_date', todayDate);
    }
    this._lastMaintAt = new Date().toISOString();
    this._lastMaintResult = res;
    return res;
  }

  start() {
    this.stop();
    const initTimer = setTimeout(() => {
      try {
        this.runPassNow();
      } catch {}
    }, 30000);
    if (typeof initTimer.unref === 'function') initTimer.unref();

    this._timer = setInterval(() => {
      try {
        this.runPassNow();
      } catch {}
    }, 5 * 60 * 1000);
    if (typeof this._timer.unref === 'function') this._timer.unref();

    // Checkpoint PASSIVE leve a cada 15 min para evitar crescimento do WAL (67 MB) e pausas de event loop
    this._walCheckpointTimer = setInterval(() => {
      try {
        if (this.sqlite?.available && this.sqlite?.db) {
          this.sqlite.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
        }
      } catch {}
    }, 15 * 60 * 1000);
    if (typeof this._walCheckpointTimer.unref === 'function') this._walCheckpointTimer.unref();

    // Checa a cada 30 min para garantir execução na janela das 03:00 sem pular dias
    this._maintTimer = setInterval(() => {
      try {
        this.runRetentionNow();
      } catch {}
    }, 30 * 60 * 1000);
    if (typeof this._maintTimer.unref === 'function') this._maintTimer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._walCheckpointTimer) {
      clearInterval(this._walCheckpointTimer);
      this._walCheckpointTimer = null;
    }
    if (this._maintTimer) {
      clearInterval(this._maintTimer);
      this._maintTimer = null;
    }
  }

  getSummary() {
    const hs = this.sqlite?.getHealthSummary ? this.sqlite.getHealthSummary() : {};
    return {
      lastRunAt: this._lastRunAt,
      lastMaintAt: this._lastMaintAt,
      lastMaintResult: this._lastMaintResult,
      ...this._lastCounts,
      chronicInactiveTotal: Number(hs.chronicInactiveCount || 0),
      signalHistoryTotal: Number(hs.signalHistoryCount || 0),
      onuInventoryTotal: Number(hs.onuInventoryCount || 0),
      onuVoalleLinksTotal: Number(hs.onuVoalleLinksCount || 0),
      openFindingsTotal: Number(hs.openFindingsCount || 0),
      manualNotesTotal: Number(hs.manualNotesCount || 0),
      voalleCacheTotal: this.voalleCache?.getStats ? this.voalleCache.getStats().totalEntries : 0
    };
  }

  getFullReport({ oltId = '', limit = 100 } = {}) {
    const chronic = this.sqlite?.listChronicInactiveOnus ? this.sqlite.listChronicInactiveOnus(limit) : [];
    const flaps = this.sqlite?.listPonFlaps ? this.sqlite.listPonFlaps(limit) : [];
    const onuFlaps = this.sqlite?.listOnuFlaps ? this.sqlite.listOnuFlaps({ oltId, limit }) : [];
    const findings = this.sqlite?.listAnalysisFindings ? this.sqlite.listAnalysisFindings({ state: 'active', oltId, limit }) : [];
    return {
      ok: true,
      summary: this.getSummary(),
      chronicOnus: oltId ? chronic.filter((c) => c.oltId === oltId) : chronic,
      ponFlaps: oltId ? flaps.filter((f) => f.oltId === oltId) : flaps,
      onuFlaps,
      findings
    };
  }
}

module.exports = { NetworkAnalyzer };
