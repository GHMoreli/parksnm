'use strict';

/**
 * ParksNM 3-Layer Anomaly Engine (OLT, Porta GPON, ONU).
 * Produces clear, human-readable ("claro e mastigado") diagnostics in PT-BR
 * with situation, probable cause, recommended action, and structured metrics.
 */

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtOltLabel(olt) {
  const name = String(olt?.name || olt?.id || '').trim();
  const alias = String(olt?.alias || olt?.displayName || '').trim();
  if (alias && alias.toLowerCase() !== name.toLowerCase()) return `${alias} (${name})`;
  return name;
}

function buildDropMaps(outageCorrelator, windowHours = 24) {
  const dropByOnu = new Map();
  const dropByPon = new Map();
  const events = Array.isArray(outageCorrelator?.dropEvents) ? outageCorrelator.dropEvents : [];
  const cutoffMs = Date.now() - Math.max(1, windowHours) * 3600 * 1000;

  for (const ev of events) {
    if (!ev) continue;
    const ms = ev.droppedAt ? Date.parse(ev.droppedAt) : 0;
    if (ms && ms < cutoffMs) continue;

    if (ev.oltId && ev.iface) {
      const pk = `${ev.oltId}|${ev.iface}`;
      const prevPon = dropByPon.get(pk) || { drops: 0, openDrops: 0, serials: new Set() };
      prevPon.drops += 1;
      if (!ev.recoveredAt) prevPon.openDrops += 1;
      if (ev.serial) prevPon.serials.add(String(ev.serial).toLowerCase());
      dropByPon.set(pk, prevPon);
    }
    if (ev.serial) {
      const sk = String(ev.serial).trim().toLowerCase();
      const prevOnu = dropByOnu.get(sk) || { drops: 0, lastReason: '', lastDroppedAt: null };
      prevOnu.drops += 1;
      if (!prevOnu.lastDroppedAt || (ev.droppedAt && ev.droppedAt > prevOnu.lastDroppedAt)) {
        prevOnu.lastDroppedAt = ev.droppedAt;
        prevOnu.lastReason = ev.deactivationReason || ev.rootCause || '';
      }
      dropByOnu.set(sk, prevOnu);
    }
  }
  return { dropByOnu, dropByPon };
}

function severityRank(sev) {
  if (sev === 'critical') return 0;
  if (sev === 'warn') return 1;
  return 2;
}

function scopeRank(scope) {
  if (scope === 'olt') return 0;
  if (scope === 'pon') return 1;
  return 2;
}

function analyzeNetworkAnomalies({
  olts = [],
  states = {},
  outageCorrelator = null,
  onuTracker = null,
  voalleCache = null,
  filters = {}
} = {}) {
  const { dropByOnu, dropByPon } = buildDropMaps(outageCorrelator, 24);
  const items = [];
  const legacyInactiveByOlt = new Map();
  const nowMs = Date.now();
  const LEGACY_INACTIVE_MS = 7 * 24 * 3600 * 1000;

  const serialLocMap = new Map();
  const aliasLocMap = new Map();

  for (const olt of olts || []) {
    const st = states?.[olt.id];
    if (!st) continue;
    const oltLabel = fmtOltLabel(olt);
    const sum = st.summary || null;

    // ------------------------------------------------------------------
    // LAYER 1: OLT HARDWARE, RESOURCE, OVERLOAD, LATENCY & UPLINK
    // ------------------------------------------------------------------
    if (st.status === 'offline') {
      items.push({
        id: `olt:offline:${olt.id}`,
        scope: 'olt',
        severity: 'critical',
        category: 'olt_offline',
        oltId: olt.id,
        oltName: oltLabel,
        title: `OLT ${oltLabel} offline ou inacessível`,
        whatHappened: `A OLT não está respondendo aos testes de conectividade (${st.sshPortOpen === false ? 'porta SSH inacessível' : 'sem resposta ICMP/SSH'}).`,
        probableCause: 'Queda de energia no POP, rompimento/queda do enlace de gerenciamento ou travamento de rede.',
        recommendedAction: 'Verificar imediatamente energia do POP, switch de acesso/transporte e rota IP até a OLT.',
        metrics: [
          { label: 'Host', value: `${olt.host}:${olt.port || 22}`, tone: 'critical' },
          { label: 'Status', value: 'OFFLINE', tone: 'critical' }
        ]
      });
    }

    if (st.overload?.state === 'protected') {
      items.push({
        id: `olt:overload:${olt.id}`,
        scope: 'olt',
        severity: 'critical',
        category: 'olt_overload',
        oltId: olt.id,
        oltName: oltLabel,
        title: `OLT em proteção contra sobrecarga`,
        whatHappened: `O servidor pausou coletas SSH pesadas temporariamente (${st.overload.reason || 'CPU/VTY saturado'}).`,
        probableCause: 'Muitas sessões SSH simultâneas na OLT ou pico de processamento na controladora.',
        recommendedAction: 'Evite rodar varreduras em massa nesta OLT por alguns minutos e feche terminais SSH ociosos.',
        metrics: [
          { label: 'Motivo', value: st.overload.reason || 'VTY/CPU alta', tone: 'critical' },
          { label: 'Coleta automática', value: 'Pausada (proteção)', tone: 'warn' }
        ]
      });
    }

    const cpuFive = toNum(sum?.cpu?.fiveSec);
    const cpuOne = toNum(sum?.cpu?.oneMin);
    const cpuVal = Math.max(cpuFive ?? -1, cpuOne ?? -1);
    if (cpuVal >= 65) {
      const crit = cpuVal >= 80;
      items.push({
        id: `olt:cpu:${olt.id}`,
        scope: 'olt',
        severity: crit ? 'critical' : 'warn',
        category: 'olt_cpu',
        oltId: olt.id,
        oltName: oltLabel,
        title: `CPU da OLT ${crit ? 'crítica' : 'elevada'} (${cpuVal.toFixed(1)}%)`,
        whatHappened: `O processador da controladora está operando em ${cpuVal.toFixed(1)}% (5s: ${cpuFive ?? '--'}%, 1m: ${cpuOne ?? '--'}%).`,
        probableCause: 'Tempestade de broadcasts/MAC flapping, ataque PPPoE/DHCP na rede ou enxurrada de ONUs tentando autenticar ao mesmo tempo.',
        recommendedAction: 'Abrir o Chassi/Status da OLT, checar portas com alto tráfego/flapping ou ONUs em loops e reduzir consultas SSH simultâneas.',
        metrics: [
          { label: 'CPU 5s', value: `${cpuFive ?? '--'}%`, tone: crit ? 'critical' : 'warn' },
          { label: 'CPU 1m', value: `${cpuOne ?? '--'}%`, tone: crit ? 'critical' : 'warn' }
        ]
      });
    }

    const ramPct = toNum(sum?.memory?.usedPct);
    if (ramPct !== null && ramPct >= 75) {
      const crit = ramPct >= 85;
      items.push({
        id: `olt:ram:${olt.id}`,
        scope: 'olt',
        severity: crit ? 'critical' : 'warn',
        category: 'olt_memory',
        oltId: olt.id,
        oltName: oltLabel,
        title: `Memória RAM da OLT ${crit ? 'crítica' : 'alta'} (${ramPct}%)`,
        whatHappened: `Uso de memória atingiu ${ramPct}%${sum?.memory?.usedMb ? ` (${sum.memory.usedMb}/${sum.memory.totalMb} MB)` : ''}.`,
        probableCause: 'Acúmulo de tabela MAC/ARP grande, sessões VTY presas ou longo uptime sem reinício programado.',
        recommendedAction: 'Acompanhar evolução da memória em Status & Desempenho e verificar sessões SSH ociosas na OLT.',
        metrics: [
          { label: 'RAM', value: `${ramPct}%`, tone: crit ? 'critical' : 'warn' },
          { label: 'Uptime', value: sum?.uptime || '--', tone: 'info' }
        ]
      });
    }

    const temps = Array.isArray(sum?.temperature) ? sum.temperature : [];
    let maxTemp = null;
    let maxTempUnit = '';
    for (const t of temps) {
      const tv = toNum(t?.celsius);
      if (tv !== null && (maxTemp === null || tv > maxTemp)) {
        maxTemp = tv;
        maxTempUnit = t?.unit || 'Sensor';
      }
    }
    if (maxTemp !== null && maxTemp >= 58) {
      const crit = maxTemp >= 65;
      items.push({
        id: `olt:temp:${olt.id}`,
        scope: 'olt',
        severity: crit ? 'critical' : 'warn',
        category: 'olt_temperature',
        oltId: olt.id,
        oltName: oltLabel,
        title: `Temperatura ${crit ? 'crítica' : 'elevada'} na OLT (${maxTemp.toFixed(1)}°C)`,
        whatHappened: `${maxTempUnit} registrou ${maxTemp.toFixed(1)}°C, acima da faixa confortável de operação (< 58°C).`,
        probableCause: 'Ar-condicionado do POP desligado/deficiente, filtro de poeira obstruído ou falha de ventilação no rack.',
        recommendedAction: 'Verificar climatização do POP, coolers da OLT e fluxo de ar do rack imediatamente para evitar desligamento térmico.',
        metrics: [
          { label: maxTempUnit, value: `${maxTemp.toFixed(1)}°C`, tone: crit ? 'critical' : 'warn' }
        ]
      });
    }

    const fanStatus = String(sum?.fans?.status || '').trim();
    const fanSpeeds = Array.isArray(sum?.fans?.speedsPct) ? sum.fans.speedsPct : [];
    const lowOrDeadFan = fanSpeeds.some((sp) => typeof sp === 'number' && sp <= 5);
    if ((fanStatus && !/ok|normal|present\s*\(ok\)/i.test(fanStatus)) || lowOrDeadFan) {
      items.push({
        id: `olt:fan:${olt.id}`,
        scope: 'olt',
        severity: 'critical',
        category: 'olt_fan',
        oltId: olt.id,
        oltName: oltLabel,
        title: `Alerta de Cooler / Ventilação na OLT`,
        whatHappened: `Estado dos coolers reportado como "${fanStatus || 'anormal'}"${fanSpeeds.length ? ` (${fanSpeeds.map((s, idx) => `F${idx + 1}:${s}%`).join(' ')})` : ''}.`,
        probableCause: 'Ventoinha travada por poeira, módulo de cooler desconectado ou defeito elétrico no conjunto de exaustão.',
        recommendedAction: 'Inspecionar fisicamente a bandeja de coolers da OLT no POP e programar limpeza/substituição.',
        metrics: [
          { label: 'Status Fan', value: fanStatus || 'Falha', tone: 'critical' }
        ]
      });
    }

    const latMs = toNum(st.latencyMs);
    if (st.status !== 'offline' && latMs !== null && latMs >= 30) {
      const crit = latMs >= 80;
      items.push({
        id: `olt:latency:${olt.id}`,
        scope: 'olt',
        severity: crit ? 'critical' : 'warn',
        category: 'olt_latency',
        oltId: olt.id,
        oltName: oltLabel,
        title: `Latência alta até a OLT (${latMs} ms)`,
        whatHappened: `O tempo de resposta ICMP entre o servidor e a OLT subiu para ${latMs} ms.`,
        probableCause: 'Congestionamento no enlace de transporte, perda de pacotes no backbone ou CPU da OLT ocupada.',
        recommendedAction: 'Testar Ping/Tracert contínuo na aba Ferramentas de Rede e checar uplinks da OLT.',
        metrics: [{ label: 'Ping', value: `${latMs} ms`, tone: crit ? 'critical' : 'warn' }]
      });
    }

    for (const iface of sum?.interfaces || []) {
      const isUplink = /^(?:10?giga-ethernet|giga-ethernet|ethernet)/i.test(String(iface.iface || ''));
      if (!isUplink) continue;
      const errCount = (iface.inputErrors || 0) + (iface.outputErrors || 0) + (iface.inputDropped || 0);
      if (errCount > 0) {
        items.push({
          id: `olt:uplink_err:${olt.id}:${iface.iface}`,
          scope: 'olt',
          severity: errCount >= 50 ? 'critical' : 'warn',
          category: 'olt_uplink',
          oltId: olt.id,
          oltName: oltLabel,
          iface: iface.iface,
          title: `Erros/Descartes no Uplink ${iface.iface}`,
          whatHappened: `A interface ${iface.iface} acumulou ${iface.inputErrors || 0} erros RX, ${iface.outputErrors || 0} erros TX e ${iface.inputDropped || 0} descartes.`,
          probableCause: 'SFP/GBIC de uplink degradado, cordão óptico sujo/dobrado, incompatibilidade de duplex ou micro-burst acima da capacidade.',
          recommendedAction: 'Abrir o Chassi, conferir potência/TX do SFP deste uplink e inspecionar cordão óptico até o switch.',
          metrics: [
            { label: 'Erros RX/TX', value: `${iface.inputErrors || 0}/${iface.outputErrors || 0}`, tone: 'critical' },
            { label: 'Drops', value: `${iface.inputDropped || 0}`, tone: 'warn' }
          ]
        });
      }
    }

    // ------------------------------------------------------------------
    // LAYER 2: PORTAS GPON (SFP, LOTAÇÃO, ATENUAÇÃO COLETIVA, FLAPPING)
    // ------------------------------------------------------------------
    const sfpMap = new Map();
    for (const sf of sum?.sfps || []) {
      if (sf?.iface) sfpMap.set(sf.iface, sf);
    }

    for (const pon of sum?.ponSummary || []) {
      const pIface = pon.iface;
      if (!pIface) continue;
      const det = st.ponDetails?.[pIface];
      const sf = sfpMap.get(pIface);
      const tot = Number(pon.tot || 0);
      const act = Number(pon.act || 0);
      const ina = Number(pon.ina || 0);
      const inv = Number(pon.inv || 0);

      // SFP temperature or TX abnormal
      if (sf) {
        const sTemp = toNum(sf.temperatureC);
        const sTx = toNum(sf.txPowerDbm);
        if (sTemp !== null && sTemp >= 65) {
          items.push({
            id: `pon:sfp_temp:${olt.id}:${pIface}`,
            scope: 'pon',
            severity: sTemp >= 72 ? 'critical' : 'warn',
            category: 'pon_sfp',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            title: `SFP da porta ${pIface} superaquecido (${sTemp.toFixed(1)}°C)`,
            whatHappened: `O módulo óptico GPON da ${pIface} está trabalhando a ${sTemp.toFixed(1)}°C${sTx !== null ? ` (TX ${sTx.toFixed(1)} dBm)` : ''}.`,
            probableCause: 'SFP GPON com desgaste interno, mau contato na gaiola ou temperatura alta do chassi.',
            recommendedAction: 'Monitorar se há quedas nessa PON e programar troca preventiva do GBIC/SFP GPON.',
            metrics: [
              { label: 'Temp SFP', value: `${sTemp.toFixed(1)}°C`, tone: sTemp >= 72 ? 'critical' : 'warn' },
              ...(sTx !== null ? [{ label: 'SFP TX', value: `${sTx.toFixed(2)} dBm`, tone: 'info' }] : [])
            ]
          });
        }
        if (sTx !== null && (sTx < 1.5 || sTx > 7.5)) {
          items.push({
            id: `pon:sfp_tx:${olt.id}:${pIface}`,
            scope: 'pon',
            severity: sTx < 0.5 ? 'critical' : 'warn',
            category: 'pon_sfp',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            title: `Potência TX do SFP fora do padrão na ${pIface} (${sTx.toFixed(2)} dBm)`,
            whatHappened: `O laser de saída (TX) do SFP da ${pIface} está emitindo ${sTx.toFixed(2)} dBm (ideal GPON: +1.5 a +7.0 dBm).`,
            probableCause: sTx < 1.5 ? 'Laser do SFP GPON enfraquecendo pelo tempo de uso.' : 'Potência acima do esperado para a classe do módulo.',
            recommendedAction: 'Verificar o nível médio de sinal das ONUs dessa porta e providenciar substituição do SFP se clientes estiverem com sinal baixo.',
            metrics: [
              { label: 'SFP TX', value: `${sTx.toFixed(2)} dBm`, tone: sTx < 0.5 ? 'critical' : 'warn' },
              { label: 'ONUs Ativas', value: `${act}/${tot}`, tone: 'info' }
            ]
          });
        }
      }

      // Capacity saturation
      if (tot >= 100) {
        const crit = tot >= 115;
        items.push({
          id: `pon:capacity:${olt.id}:${pIface}`,
          scope: 'pon',
          severity: crit ? 'critical' : 'warn',
          category: 'pon_capacity',
          oltId: olt.id,
          oltName: oltLabel,
          iface: pIface,
          title: `Porta ${pIface} próxima do limite GPON (${tot}/128 ONUs)`,
          whatHappened: `Existem ${tot} ONUs cadastradas na ${pIface} (${act} ativas, ${ina} inativas, ${inv} inválidas).`,
          probableCause: 'Alta concentração de clientes no mesmo ramo sem limpeza de ONUs antigas ou necessidade de desdobramento.',
          recommendedAction: inv + ina > 15 ? 'Limpar cadastros INVALID/INACTIVE antigos na porta ou migrar parte dos clientes para PON livre.' : 'Planejar divisão de splitter / alívio da porta antes de atingir 128 ONUs.',
          metrics: [
            { label: 'Ocupação', value: `${tot}/128`, tone: crit ? 'critical' : 'warn' },
            { label: 'INV+INA', value: `${inv + ina}`, tone: 'info' }
          ]
        });
      }

      // Collective optical attenuation on port
      const onusList = Array.isArray(det?.onus) ? det.onus : [];
      const measuredRx = onusList.map((u) => toNum(u.powerLevelDbm)).filter((v) => v !== null);
      if (measuredRx.length >= 4) {
        const weakList = measuredRx.filter((v) => v < -27.0);
        const critList = measuredRx.filter((v) => v < -28.0);
        const avgRx = measuredRx.reduce((a, b) => a + b, 0) / measuredRx.length;
        const weakRatio = weakList.length / measuredRx.length;
        if (weakRatio >= 0.25 || avgRx < -26.5) {
          const isCrit = avgRx < -27.5 || critList.length / measuredRx.length >= 0.2;
          items.push({
            id: `pon:attenuation:${olt.id}:${pIface}`,
            scope: 'pon',
            severity: isCrit ? 'critical' : 'warn',
            category: 'pon_optical',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            title: `Atenuação coletiva na porta ${pIface} (${weakList.length}/${measuredRx.length} ONUs abaixo de -27 dBm)`,
            whatHappened: `Média óptica da porta caiu para ${avgRx.toFixed(2)} dBm e ${Math.round(weakRatio * 100)}% das ONUs medidas estão com sinal fraco ou crítico.`,
            probableCause: 'Conector APC do cordão no DIO/OLT sujo, macro-dobra no tronco, fusão degradada na CEO ou SFP GPON perdendo potência.',
            recommendedAction: 'Limpar o conector da porta no chassi/DIO, testar troca do cordão óptico e verificar potência logo após o splitter primário.',
            metrics: [
              { label: 'Média RX', value: `${avgRx.toFixed(2)} dBm`, tone: isCrit ? 'critical' : 'warn' },
              { label: 'Fracas (<-27)', value: `${weakList.length}/${measuredRx.length}`, tone: 'warn' }
            ]
          });
        }
      }

      // High INVALID concentration
      if (inv >= 8 || (tot >= 10 && inv / tot >= 0.25)) {
        items.push({
          id: `pon:invalids:${olt.id}:${pIface}`,
          scope: 'pon',
          severity: inv >= 18 ? 'critical' : 'warn',
          category: 'pon_invalids',
          oltId: olt.id,
          oltName: oltLabel,
          iface: pIface,
          title: `Excesso de ONUs INVALID na porta ${pIface} (${inv} de ${tot})`,
          whatHappened: `${inv} ONUs da porta estão marcadas como INVALID (${Math.round((inv / Math.max(1, tot)) * 100)}% da porta).`,
          probableCause: 'Trocas de equipamento sem remover serial antigo, cadastros incompletos ou ONUs migradas de porta.',
          recommendedAction: 'Abrir a porta, clicar em "Marcar INVALIDs" e auditar/remover cadastros residuais após confirmar que não são clientes ativos em conflito.',
          metrics: [
            { label: 'INVALID', value: `${inv}`, tone: 'warn' },
            { label: 'Total PON', value: `${tot}`, tone: 'info' }
          ]
        });
      }

      // High INACTIVE ratio (not necessarily simultaneous massive burst, e.g. degraded branch or many disconnected clients)
      if (tot >= 10 && ina >= 8 && ina / tot >= 0.35) {
        items.push({
          id: `pon:inactive_ratio:${olt.id}:${pIface}`,
          scope: 'pon',
          severity: ina / tot >= 0.6 ? 'critical' : 'warn',
          category: 'pon_inactive',
          oltId: olt.id,
          oltName: oltLabel,
          iface: pIface,
          title: `Taxa alta de ONUs offline na ${pIface} (${ina}/${tot} INACTIVE)`,
          whatHappened: `${Math.round((ina / tot) * 100)}% das ONUs da porta ${pIface} estão offline no momento.`,
          probableCause: 'Caixa/ramal secundário atenuado ou rompido, falta de energia parcial no bairro ou cadastros cancelados acumulados.',
          recommendedAction: 'Abrir a porta e verificar pelo alias/região se as offline pertencem ao mesmo ramal ou CTO.',
          metrics: [
            { label: 'Offline', value: `${ina}/${tot}`, tone: ina / tot >= 0.6 ? 'critical' : 'warn' },
            { label: 'Ativas', value: `${act}`, tone: 'ok' }
          ]
        });
      }

      // 24h drop flapping on port
      const ponDrops = dropByPon.get(`${olt.id}|${pIface}`);
      if (ponDrops && ponDrops.drops >= 12) {
        items.push({
          id: `pon:flapping:${olt.id}:${pIface}`,
          scope: 'pon',
          severity: ponDrops.drops >= 25 ? 'critical' : 'warn',
          category: 'pon_flapping',
          oltId: olt.id,
          oltName: oltLabel,
          iface: pIface,
          title: `Instabilidade recorrente na ${pIface} (${ponDrops.drops} quedas em 24h)`,
          whatHappened: `Foram registradas ${ponDrops.drops} quedas em ${ponDrops.serials.size} ONU(s) distintas nesta porta nas últimas 24h.`,
          probableCause: 'Emenda aberta com infiltração, fibra balançando/atenuando com vento/calor, ou SFP GPON instável.',
          recommendedAction: 'Inspecionar histórico de quedas da porta no Centro Operacional para identificar horário padrão e ramal afetado.',
          metrics: [
            { label: 'Quedas 24h', value: `${ponDrops.drops}`, tone: ponDrops.drops >= 25 ? 'critical' : 'warn' },
            { label: 'ONUs afetadas', value: `${ponDrops.serials.size}`, tone: 'info' }
          ]
        });
      }

      // ------------------------------------------------------------------
      // LAYER 3: ONUs INDIVIDUAIS (RX, ASSIMETRIA, RSSI, FLAPPING, INVALID, INACTIVE)
      // ------------------------------------------------------------------
      for (const u of onusList) {
        const ser = String(u.serial || '').trim();
        const alias = String(u.alias || '').trim();
        const statusStr = String(u.status || '').trim();
        const rx = toNum(u.powerLevelDbm);
        const rssi = toNum(u.rssiDbm);
        const deltaDb = rx !== null && rssi !== null ? Math.round(Math.abs(rx - rssi) * 100) / 100 : null;
        const isIna = /INACTIVE/i.test(statusStr);
        const isInv = /INVALID/i.test(statusStr);
        const dropInfo = ser ? dropByOnu.get(ser.toLowerCase()) : null;

        // Collect maps for duplicate checks
        const locObj = { oltId: olt.id, oltName: oltLabel, iface: pIface, serial: ser, alias, status: statusStr };
        if (ser) {
          const sk = ser.toLowerCase();
          if (!serialLocMap.has(sk)) serialLocMap.set(sk, []);
          serialLocMap.get(sk).push(locObj);
        }
        const aKey = alias.toLowerCase();
        if (aKey && aKey !== '-' && aKey !== '--' && aKey.length >= 2) {
          if (!aliasLocMap.has(aKey)) aliasLocMap.set(aKey, []);
          aliasLocMap.get(aKey).push(locObj);
        }

        if (isInv) {
          items.push({
            id: `onu:inv:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: 'warn',
            category: 'onu_invalid',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `ONU em estado INVALID: ${alias || ser}`,
            whatHappened: `A ONU ${ser} está com status INVALID na porta ${pIface} (${rx !== null ? `RX ${rx.toFixed(2)} dBm` : 'sem sinal'}).`,
            probableCause: 'Conflito de cadastro (duplicada em outra PON/OLT), serial trocado sem limpar o antigo ou erro de provisionamento.',
            recommendedAction: 'Inspecionar a ONU e verificar se ela já sobe ativa em outra porta; caso contrário, limpar resíduo ou reprovisionar.',
            metrics: [
              { label: 'Status', value: 'INVALID', tone: 'warn' },
              { label: 'Flow', value: u.flowProfile || '--', tone: 'info' }
            ]
          });
          continue;
        }

        if (isIna) {
          const tracked = ser ? onuTracker?.onus?.[ser.toLowerCase()] : null;
          const vc = ser ? voalleCache?.lookupBySerial?.(ser) : null;
          const isCancelled = vc?.contractStatusNorm === 'cancelled';
          const lastActMs = tracked?.lastActiveAt ? Date.parse(tracked.lastActiveAt) : NaN;
          const isRecentDrop = Boolean(
            (dropInfo && dropInfo.drops > 0) ||
            (tracked?.statusSinceExact && !Number.isNaN(lastActMs) && nowMs - lastActMs <= LEGACY_INACTIVE_MS)
          );
          if (isCancelled || !isRecentDrop) {
            const cur = legacyInactiveByOlt.get(olt.id) || { oltId: olt.id, oltName: oltLabel, count: 0, cancelled: 0 };
            cur.count += 1;
            if (isCancelled) cur.cancelled += 1;
            legacyInactiveByOlt.set(olt.id, cur);
            continue;
          }
          items.push({
            id: `onu:ina:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: dropInfo && dropInfo.drops >= 3 ? 'critical' : 'warn',
            category: 'onu_offline',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            clientName: vc?.clientName || '',
            cto: vc?.cto || '',
            title: `ONU Offline Recente (INACTIVE): ${vc?.clientName || alias || ser}`,
            whatHappened: `Cliente esteve ativo recentemente e perdeu comunicação na ${pIface}${dropInfo?.lastReason ? ` • Motivo: ${dropInfo.lastReason}` : ''}.`,
            probableCause: /dying\s*gasp/i.test(dropInfo?.lastReason || '')
              ? 'Equipamento desligado da tomada / falta de energia na casa do cliente.'
              : 'Perda de luz óptica (cabo drop rompido, conector desconectado ou problema na CTO) ou ONU desligada.',
            recommendedAction: 'Inspecionar ONU para ver motivo exato (Dying Gasp vs LOS) e copiar diagnóstico mastigado para OS se precisar enviar técnico.',
            metrics: [
              { label: 'Status', value: 'INACTIVE', tone: 'critical' },
              ...(dropInfo ? [{ label: 'Quedas 24h', value: `${dropInfo.drops}x`, tone: 'warn' }] : []),
              ...(vc?.cto ? [{ label: 'CTO', value: vc.cto, tone: 'info' }] : [])
            ]
          });
          continue;
        }

        if (rx !== null && rx > -8) {
          items.push({
            id: `onu:saturated:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: 'critical',
            category: 'onu_optical_high',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `Sinal SATURADO (muito forte) em ${alias || ser} (${rx.toFixed(2)} dBm)`,
            whatHappened: `ONU recebendo ${rx.toFixed(2)} dBm (acima do limite seguro de -8 dBm).`,
            probableCause: 'Cliente ligado diretamente em porta sem splitagem adequada ou excesso de potência no trecho.',
            recommendedAction: 'Revisar nível de splitagem na CTO/atenuador para trazer o sinal para -15 a -24 dBm.',
            metrics: [
              { label: 'RX ONU', value: `${rx.toFixed(2)} dBm`, tone: 'critical' },
              ...(rssi !== null ? [{ label: 'RSSI OLT', value: `${rssi.toFixed(2)} dBm`, tone: 'info' }] : [])
            ]
          });
        } else if (rx !== null && rx < -28) {
          items.push({
            id: `onu:lowrx:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: rx < -30 ? 'critical' : 'warn',
            category: 'onu_optical_low',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `Sinal RX Crítico em ${alias || ser} (${rx.toFixed(2)} dBm)`,
            whatHappened: `Sinal de chegada na ONU está em ${rx.toFixed(2)} dBm (ideal até -25 dBm; limite crítico -28 dBm).`,
            probableCause: 'Conector rápido mal crimpado/sujo, dobra no cabo drop, emenda ruim ou perda excessiva na CTO.',
            recommendedAction: 'Abrir ONU, copiar diagnóstico para OS e enviar equipe para refazer conector/inspecionar CTO do cliente.',
            metrics: [
              { label: 'RX ONU', value: `${rx.toFixed(2)} dBm`, tone: 'critical' },
              ...(rssi !== null ? [{ label: 'RSSI OLT', value: `${rssi.toFixed(2)} dBm`, tone: rssi < -30 ? 'critical' : 'warn' }] : [])
            ]
          });
        }

        if (deltaDb !== null && deltaDb >= 4.0) {
          items.push({
            id: `onu:delta:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: deltaDb >= 6.0 ? 'critical' : 'warn',
            category: 'onu_asymmetry',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `Assimetria óptica (Δ ${deltaDb} dB) em ${alias || ser}`,
            whatHappened: `Diferença alta entre RX (${rx?.toFixed(2)} dBm) e RSSI (${rssi?.toFixed(2)} dBm) — um sentido está perdendo muito mais luz que o outro.`,
            probableCause: 'Sujeira no ferrolho do conector, conector APC encaixado errado ou micro-dobra no cordão do cliente.',
            recommendedAction: 'Limpar conectores ópticos na casa do cliente e na CTO; se persistir, trocar cordão/conector.',
            metrics: [
              { label: 'Delta', value: `${deltaDb} dB`, tone: deltaDb >= 6 ? 'critical' : 'warn' },
              { label: 'RX/RSSI', value: `${rx?.toFixed(1)}/${rssi?.toFixed(1)}`, tone: 'info' }
            ]
          });
        } else if (rssi !== null && rssi < -30) {
          items.push({
            id: `onu:lowrssi:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: rssi < -32 ? 'critical' : 'warn',
            category: 'onu_optical_low',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `Retorno RSSI crítico na OLT em ${alias || ser} (${rssi.toFixed(2)} dBm)`,
            whatHappened: `A OLT está ouvindo o sinal de retorno dessa ONU muito baixo (${rssi.toFixed(2)} dBm).`,
            probableCause: 'Conector ruim no retorno ou laser TX da ONU perdendo potência.',
            recommendedAction: 'Refazer conectorização do cliente; se sinal RX estiver ótimo e apenas RSSI ruim, testar substituição da ONU.',
            metrics: [
              { label: 'RSSI OLT', value: `${rssi.toFixed(2)} dBm`, tone: 'critical' },
              ...(rx !== null ? [{ label: 'RX ONU', value: `${rx.toFixed(2)} dBm`, tone: 'info' }] : [])
            ]
          });
        }

        if (dropInfo && dropInfo.drops >= 3) {
          items.push({
            id: `onu:flapping:${olt.id}:${pIface}:${ser}`,
            scope: 'onu',
            severity: dropInfo.drops >= 6 ? 'critical' : 'warn',
            category: 'onu_flapping',
            oltId: olt.id,
            oltName: oltLabel,
            iface: pIface,
            serial: ser,
            alias,
            title: `ONU oscilando (Flapping ${dropInfo.drops}x em 24h): ${alias || ser}`,
            whatHappened: `Mesmo online agora, esta ONU caiu e voltou ${dropInfo.drops} vezes nas últimas 24h (última: ${dropInfo.lastReason || 'queda'}).`,
            probableCause: 'Fonte elétrica da ONU falhando, cabo com mal contato em movimento/vento ou conector frouxo.',
            recommendedAction: 'Inspecionar histórico de quedas na ONU e verificar fonte/conector na casa do cliente.',
            metrics: [
              { label: 'Quedas 24h', value: `${dropInfo.drops}x`, tone: dropInfo.drops >= 6 ? 'critical' : 'warn' },
              ...(rx !== null ? [{ label: 'RX', value: `${rx.toFixed(2)} dBm`, tone: 'info' }] : [])
            ]
          });
        }
      }
    }

    // Blacklist items per OLT
    for (const b of sum?.blacklist || []) {
      const ser = String(b.serial || '').trim();
      if (!ser) continue;
      const slotStr = String(b.slot || '').trim();
      const bIface = slotStr.startsWith('gpon')
        ? `${slotStr}/${b.port}`
        : slotStr && b.port
        ? `gpon${slotStr}/${b.port}`
        : 'gpon';
      items.push({
        id: `onu:blacklist:${olt.id}:${bIface}:${ser}`,
        scope: 'onu',
        severity: 'warn',
        category: 'onu_blacklist',
        oltId: olt.id,
        oltName: oltLabel,
        iface: bIface,
        serial: ser,
        alias: '',
        title: `Serial em Blacklist na ${bIface}: ${ser}`,
        whatHappened: `A OLT bloqueou o serial ${ser} (${b.cause || 'Disable SN'}).`,
        probableCause: 'ONU travou em loopback/rogue ou foi bloqueada por duplicação/limpeza automática.',
        recommendedAction: 'Se for cliente legítimo sem subir, usar "Limpar Blacklist / Resolver LOS Fixa".',
        metrics: [{ label: 'Causa', value: b.cause || 'Blacklist', tone: 'warn' }]
      });
    }
  }

  // Cross-OLT / Cross-PON Duplicate Serials & Aliases
  for (const [, locs] of serialLocMap.entries()) {
    const distinct = new Set(locs.map((l) => `${l.oltId}:${l.iface}`));
    if (locs.length >= 2 && distinct.size >= 2) {
      const first = locs[0];
      items.push({
        id: `onu:dupserial:${first.serial}`,
        scope: 'onu',
        severity: 'critical',
        category: 'dup_serial',
        oltId: first.oltId,
        oltName: first.oltName,
        iface: first.iface,
        serial: first.serial,
        alias: locs.find((l) => l.alias)?.alias || '',
        title: `Serial duplicado em ${distinct.size} portas/OLTs: ${first.serial}`,
        whatHappened: `O mesmo serial está provisionado em: ${locs.map((l) => `${l.oltName} ${l.iface} (${l.status})`).join(' | ')}.`,
        probableCause: 'ONU foi realocada/migrada para outra CTO ou OLT sem excluir o cadastro antigo (gera LOS Fixa / INVALID).',
        recommendedAction: 'Inspecionar ONU para identificar em qual porta ela realmente está ativa/dando sinal e remover o cadastro antigo.',
        metrics: [{ label: 'Locais', value: `${distinct.size}`, tone: 'critical' }]
      });
    }
  }

  for (const [, locs] of aliasLocMap.entries()) {
    const distinct = new Set(locs.map((l) => `${l.oltId}:${l.iface}:${l.serial.toLowerCase()}`));
    if (distinct.size >= 2) {
      const first = locs[0];
      items.push({
        id: `onu:dupalias:${first.alias}`,
        scope: 'onu',
        severity: 'info',
        category: 'dup_alias',
        oltId: first.oltId,
        oltName: first.oltName,
        iface: first.iface,
        serial: first.serial,
        alias: first.alias,
        title: `Alias duplicado em ${distinct.size} ONUs: ${first.alias}`,
        whatHappened: `Mesmo identificador de cliente cadastrado em: ${locs.map((l) => `${l.oltName} ${l.iface} [${l.serial}]`).join(' | ')}.`,
        probableCause: 'Troca de equipamento onde a ONU antiga ainda não foi excluída ou duas ONUs no mesmo cadastro.',
        recommendedAction: 'Conferir qual serial está em uso real pelo cliente e limpar ou renomear o cadastro antigo.',
        metrics: [{ label: 'Cadastros', value: `${distinct.size}`, tone: 'info' }]
      });
    }
  }

  for (const leg of legacyInactiveByOlt.values()) {
    items.push({
      id: `olt:legacy_inactive:${leg.oltId}`,
      scope: 'olt',
      severity: 'info',
      category: 'legacy_inactive_cleanup',
      oltId: leg.oltId,
      oltName: leg.oltName,
      title: `Higiene cadastral: ${leg.count} ONU(s) inativas antigas ou canceladas`,
      whatHappened: `${leg.count} ONUs nesta OLT estão offline há mais de 7 dias${leg.cancelled ? ` (${leg.cancelled} canceladas no Voalle)` : ''} e foram excluídas dos alertas massivos.`,
      probableCause: 'Clientes desligados permanentemente, cancelamentos ou ONUs substituídas que ainda constam provisionadas.',
      recommendedAction: 'Usar limpeza/desduplicação em lote na janela do NOC quando desejar limpar cadastros antigos.',
      metrics: [
        { label: 'Antigas >7d', value: `${leg.count}`, tone: 'info' },
        ...(leg.cancelled ? [{ label: 'Canceladas', value: `${leg.cancelled}`, tone: 'info' }] : [])
      ]
    });
  }

  // Full summary before filtering
  const byScope = { olt: 0, pon: 0, onu: 0 };
  const bySeverity = { critical: 0, warn: 0, info: 0 };
  for (const it of items) {
    if (it.scope === 'olt') byScope.olt += 1;
    else if (it.scope === 'pon') byScope.pon += 1;
    else byScope.onu += 1;

    if (it.severity === 'critical') bySeverity.critical += 1;
    else if (it.severity === 'warn') bySeverity.warn += 1;
    else bySeverity.info += 1;
  }

  // Apply optional filters
  const cleanScope = String(filters?.scope || '').trim().toLowerCase();
  const cleanSev = String(filters?.severity || '').trim().toLowerCase();
  const cleanOlt = String(filters?.oltId || '').trim();
  const cleanQ = String(filters?.q || '').trim().toLowerCase();
  const limit = Math.max(50, Math.min(800, Number(filters?.limit) || 400));

  const filtered = items
    .filter((it) => {
      if (cleanScope && cleanScope !== 'all' && it.scope !== cleanScope) return false;
      if (cleanSev && cleanSev !== 'all' && it.severity !== cleanSev) return false;
      if (cleanOlt && cleanOlt !== 'ALL' && it.oltId !== cleanOlt) return false;
      if (cleanQ) {
        const hay = `${it.title} ${it.whatHappened} ${it.oltName} ${it.iface || ''} ${it.serial || ''} ${it.alias || ''} ${it.category}`.toLowerCase();
        if (!hay.includes(cleanQ)) return false;
      }
      return true;
    })
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || scopeRank(a.scope) - scopeRank(b.scope) || a.oltName.localeCompare(b.oltName));

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      total: items.length,
      filteredTotal: filtered.length,
      critical: bySeverity.critical,
      warn: bySeverity.warn,
      info: bySeverity.info,
      byScope
    },
    items: filtered.slice(0, limit)
  };
}

module.exports = {
  analyzeNetworkAnomalies
};
