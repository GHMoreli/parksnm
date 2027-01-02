import type { OnuDiagnosticData, VoalleCacheRecord } from '../types';

export interface OnuFieldReportInput {
  data: OnuDiagnosticData;
  oltName: string;
  iface: string;
  serialFallback: string;
  matchedScriptLabel?: string | null;
  voalle?: VoalleCacheRecord | null;
  formatDurationPt: (sec: number) => string;
}

function parseCounterNum(val: string | undefined): number | null {
  if (!val) return null;
  const n = Number(String(val).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function translateStatusPt(raw?: string): string {
  const s = String(raw || '').trim();
  if (/INACTIVE/i.test(s)) return 'Offline (Sem comunicação com a OLT)';
  if (/INVALID/i.test(s)) return 'Cadastro pendente / Inválida na OLT';
  if (/^ACTIVE/i.test(s)) return 'Online (Ativa e provisionada)';
  return s || 'Desconhecido';
}

function translateDeactivationPt(reason?: string, hint?: string): string {
  const r = String(reason || '').trim();
  if (!r || /^none$/i.test(r)) return 'Nenhuma queda recente registrada';
  if (/dying\s*gasp/i.test(r)) return 'Dying Gasp (falta de energia elétrica / fonte desligada no cliente)';
  if (/los/i.test(r)) return 'LOS Óptico (perda total de luz — fibra rompida, dobrada ou conector desconectado)';
  if (/lofi|loam|signal|sf/i.test(r)) return `${r} (sinal óptico muito fraco ou intermitente)`;
  if (/admin|disable|shut/i.test(r)) return `${r} (desativada manualmente/OLT)`;
  return hint ? `${r} (${hint})` : r;
}

function interpretOpticalPt(rx: number | null, rssi: number | null, deltaDb: number | null, status: string): {
  rxLabel: string;
  rssiLabel: string;
  summary: string;
  action: string;
} {
  const isInactive = /INACTIVE/i.test(status);
  const isInvalid = /INVALID/i.test(status);

  const rxLabel =
    rx === null
      ? 'Sem leitura (equipamento offline ou sem sinal)'
      : rx > -8
      ? `${rx.toFixed(2)} dBm (SATURADO — sinal forte demais, risco de dano/erro)`
      : rx >= -24
      ? `${rx.toFixed(2)} dBm (EXCELENTE)`
      : rx >= -26
      ? `${rx.toFixed(2)} dBm (BOM)`
      : rx >= -28
      ? `${rx.toFixed(2)} dBm (ATENÇÃO — sinal fraco, próximo do limite)`
      : `${rx.toFixed(2)} dBm (CRÍTICO — muita atenuação/perda na fibra)`;

  const rssiLabel =
    rssi === null
      ? 'Sem leitura na OLT'
      : rssi >= -26
      ? `${rssi.toFixed(2)} dBm (Retorno bom na OLT)`
      : rssi >= -30
      ? `${rssi.toFixed(2)} dBm (Retorno aceitável)`
      : `${rssi.toFixed(2)} dBm (Retorno CRÍTICO na OLT — perda no sentido cliente -> OLT)`;

  let summary = '';
  let action = '';

  if (isInvalid) {
    summary = 'ONU aparece na PON porém com status INVALID (conflito de cadastro ou não provisionada corretamente).';
    action = 'Verificar se o serial está em outra PON/OLT ou na Blacklist; se necessário, remover o cadastro antigo e reprovisionar.';
  } else if (isInactive) {
    summary = 'Equipamento está OFFLINE (sem luz ou desligado na casa do cliente).';
    action =
      'Confirmar com o cliente se a ONU/fonte está ligada na tomada. Se ligada e com LED LOS piscando/vermelho, verificar conector, CTO, emenda ou cabo drop até o cliente.';
  } else if (rx !== null && rx > -8) {
    summary = 'Sinal chegando forte demais na ONU (> -8 dBm), podendo travar ou gerar perda de pacotes.';
    action = 'Conferir o splitter/atenuação da rede na CTO e ajustar para manter sinal entre -15 e -24 dBm.';
  } else if (rx !== null && rx < -28) {
    summary = `Sinal óptico CRÍTICO (${rx.toFixed(2)} dBm). Risco alto de quedas, lentidão e perda de pacotes.`;
    action = 'Refazer conector rápido / fusão no cliente e na CTO, verificar dobra no cabo drop e confirmar potência da porta na caixa (meta <= -24 dBm).';
  } else if (deltaDb !== null && deltaDb >= 4.0) {
    summary = `Assimetria óptica detectada (diferença de ${deltaDb.toFixed(2)} dB entre ida e volta). Geralmente indica conector sujo, mal encaixado ou fibra dobrada.`;
    action = 'Limpar ferrolho dos conectores APC (cliente e CTO), verificar curvatura do cordão e medir potência na CTO.';
  } else if (rx !== null && rx < -26) {
    summary = `Sinal óptico no limite (${rx.toFixed(2)} dBm — Atenção). Funciona, mas sem margem se a fibra atenuar.`;
    action = 'Se houver reclamação de instabilidade, revisar conectorização no cliente e na CTO.';
  } else {
    summary = 'Link óptico operando dentro dos parâmetros normais.';
    action = 'Sem falha óptica evidente na OLT/ONU. Se cliente sem internet, verificar roteador Wi-Fi, cabo de rede ou autenticação PPPoE.';
  }

  return { rxLabel, rssiLabel, summary, action };
}

/**
 * Gera boletim traduzido em português claro e "mastigado" para colar direto na Ordem de Serviço (OS)
 * ou enviar ao técnico de campo.
 */
export function formatOnuDiagnosticForField({
  data,
  oltName,
  iface,
  serialFallback,
  voalle,
  formatDurationPt
}: OnuFieldReportInput): string {
  const s = data.summary;
  const info = data.info;
  const cfg = data.config;
  const perf = data.performance;
  const tracker = data.tracker;
  const ponContext = data.ponContext;
  const health = data.health;
  const activeInc = (data as any).activeIncident || null;
  const dropHist = Array.isArray((data as any).dropHistory) ? ((data as any).dropHistory as any[]) : [];

  const rx = s?.powerLevelDbm ?? null;
  const rssi = s?.rssiDbm ?? null;
  const deltaDb = health?.opticalDeltaDb ?? (rx !== null && rssi !== null ? Math.round(Math.abs(rx - rssi) * 100) / 100 : null);
  const opt = interpretOpticalPt(rx, rssi, deltaDb, s?.status || '');

  const lanList = s?.lanPorts || [];
  const lanUp = lanList.filter((p) => /up|link/i.test(p.linkState || ''));
  const lanPt =
    lanList.length > 0
      ? lanUp.length > 0
        ? lanList
            .map((p) =>
              /up|link/i.test(p.linkState || '')
                ? `Porta ${p.port}: CONECTADA${p.speedMbps ? ` (${p.speedMbps}M)` : ''}`
                : `Porta ${p.port}: desconectada`
            )
            .join(' | ')
        : `Nenhuma porta de rede conectada (${lanList.map((p) => `LAN${p.port} sem cabo`).join(', ')})`
      : 'Não informado';

  const findCounter = (re: RegExp) => {
    const hit = (perf?.counters || []).find((c) => re.test(c.name || ''));
    return hit ? parseCounterNum(hit.value) : null;
  };
  const bip8 = findCounter(/^bip8\s+errors$/i) ?? 0;
  const fecUncorr = findCounter(/^fec\s+codewords\s+uncorrected$/i) ?? 0;
  const hasPhyErrors = bip8 > 10 || fecUncorr > 0;

  let finalAction = opt.action;
  if (!/INACTIVE|INVALID/i.test(s?.status || '') && lanList.length > 0 && lanUp.length === 0) {
    finalAction += ' | ATENÇÃO: nenhuma porta LAN com link — conferir cabo de rede entre ONU e roteador do cliente.';
  }
  if (hasPhyErrors) {
    finalAction += ` | Erros físicos detectados na fibra (BIP8=${bip8}, FEC não corrigidos=${fecUncorr}) — verificar sujeira nos conectores ou micro-dobras.`;
  }

  const ponPt = activeInc
    ? `ALERTA COLETIVO: ${activeInc.title}`
    : ponContext
    ? ponContext.possibleMassOutage
      ? `Atenção: há ${ponContext.recentDropsSamePon} quedas recentes na mesma porta (${ponContext.activeOnus}/${ponContext.totalOnus} ONUs online).`
      : `Porta normal (${ponContext.activeOnus} de ${ponContext.totalOnus} ONUs ativas) — problema isolado apenas neste cliente.`
    : 'Não avaliado';

  const collectedStr = data.collectedAt
    ? new Date(data.collectedAt).toLocaleString('pt-BR')
    : s?.lastUpdate || '--';

  const vlansCfg = cfg?.vlanProfiles
    ? Object.entries(cfg.vlanProfiles)
        .map(([p, v]) => `UNI${p}:${v}`)
        .join(', ')
    : '--';

  const lines: string[] = [
    `📋 DIAGNÓSTICO PARA ORDEM DE SERVIÇO — ${oltName} (${iface})`,
    `Data/Hora da Leitura: ${collectedStr}`,
    `Cliente: ${voalle?.clientName || s?.alias || '--'} (${s?.alias || '--'}) | Serial: ${s?.serial || serialFallback}`,
    ...(voalle
      ? [
          `Cadastro Voalle: Contrato #${voalle.contractId || '--'} (${voalle.contractStatusLabel || voalle.contractStatus || 'Ativo'}) • CTO: ${voalle.cto || '--'}${voalle.neighborhood ? ` (${voalle.neighborhood})` : ''}${
            voalle.lastTicketProtocol || (voalle.openTicketsCount ?? 0) > 0
              ? ` • Chamado: ${voalle.lastTicketProtocol || `${voalle.openTicketsCount} aberto(s)`}`
              : ''
          }`
        ]
      : []),
    `Equipamento: ${s?.model || '--'} (FW: ${s?.firmwareVersion || '--'}) | Distância: ${
      s?.distanceM !== null && s?.distanceM !== undefined ? `${s.distanceM} metros` : '--'
    }`,
    `Situação Atual: ${translateStatusPt(s?.status)}${
      tracker?.statusDurationSec !== null && tracker?.statusDurationSec !== undefined
        ? ` há ${formatDurationPt(tracker.statusDurationSec)}`
        : ''
    }`,
    `Motivo da Última Queda: ${translateDeactivationPt(info?.deactivationReason, health?.deactivationHint || undefined)}`,
    `Sinal na Casa (RX): ${opt.rxLabel}`,
    `Sinal na OLT (RSSI): ${opt.rssiLabel}${deltaDb !== null ? ` | Diferença ida/volta: ${deltaDb} dB` : ''}`,
    `Cabo/Roteador (LAN): ${lanPt}`,
    `Situação da Porta PON: ${ponPt}`,
    `Configuração na OLT: Modo=${cfg?.flowProfile || '--'} | VLAN=${vlansCfg} | MACs=${data.macs.length}`,
    '',
    `🔎 RESUMO MASTIGADO: ${opt.summary}`,
    `🛠️ O QUE FAZER EM CAMPO: ${finalAction}`
  ];

  if (dropHist.length > 0) {
    lines.push(
      '',
      '📉 Últimas quedas registradas no servidor:',
      ...dropHist.slice(0, 3).map(
        (d) =>
          `• ${new Date(d.droppedAt).toLocaleString('pt-BR')} — ${translateDeactivationPt(d.deactivationReason || d.rootCause)}${
            d.recoveredAt ? ` (voltou em ${formatDurationPt(d.durationSec || 0)})` : ' (ainda offline)'
          }${d.prevRxDbm != null ? ` | Sinal antes: ${d.prevRxDbm} dBm` : ''}`
      )
    );
  }

  return lines.join('\n');
}

/**
 * Gera relatório técnico completo N2 para análise avançada / escalonamento NOC.
 */
export function formatOnuDiagnosticTechnical({
  data,
  oltName,
  iface,
  serialFallback,
  matchedScriptLabel,
  voalle,
  formatDurationPt
}: OnuFieldReportInput): string {
  const s = data.summary;
  const info = data.info;
  const cfg = data.config;
  const perf = data.performance;
  const tracker = data.tracker;
  const ponContext = data.ponContext;
  const health = data.health;
  const activeInc = (data as any).activeIncident || null;
  const dropHist = Array.isArray((data as any).dropHistory) ? ((data as any).dropHistory as any[]) : [];

  const vlansCfg = cfg?.vlanProfiles
    ? Object.entries(cfg.vlanProfiles)
        .map(([p, v]) => `UNI${p}:${v}`)
        .join(', ')
    : '--';
  const lanStr =
    s?.lanPorts && s.lanPorts.length > 0
      ? s.lanPorts.map((p) => `LAN${p.port}: ${p.linkState}`).join(' | ')
      : 'N/A';
  const macStr =
    data.macs && data.macs.length > 0
      ? data.macs.map((m) => `${m.mac} (VLAN ${m.vlan})`).join(', ')
      : 'Nenhum';
  const ipFull = s?.iphost ? `${s.iphost}${s.iphostCidr ? `/${s.iphostCidr}` : ''}` : '--';
  const findingsStr = (health?.findings || [])
    .filter((f) => f.severity !== 'ok')
    .map((f) => `- [${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`)
    .join('\n');
  const collectedStr = data.collectedAt
    ? new Date(data.collectedAt).toLocaleString('pt-BR')
    : s?.lastUpdate || '--';
  const findCounter = (re: RegExp) => {
    const hit = (perf?.counters || []).find((c) => re.test(c.name || ''));
    return hit ? parseCounterNum(hit.value) ?? hit.value : null;
  };
  const bip8Val = findCounter(/^bip8\s+errors$/i);
  const fecUncorrVal = findCounter(/^fec\s+codewords\s+uncorrected$/i);
  const crcPloamVal = findCounter(/^rx\s+ploams\s+with\s+crc\s+error$/i);
  const crcOmciVal = findCounter(/^rx\s+omci\s+packets\s+with\s+crc\s+error$/i);
  const crcTotal =
    (typeof crcPloamVal === 'number' ? crcPloamVal : 0) + (typeof crcOmciVal === 'number' ? crcOmciVal : 0);
  const phyStr =
    (perf?.counters || []).length > 0
      ? `BIP8=${bip8Val ?? 0} | FEC não corr.=${fecUncorrVal ?? 0} | CRC(PLOAM+OMCI)=${crcTotal}`
      : null;

  const lines = [
    `=== Diagnóstico Técnico ONU — ${oltName} (${iface}) ===`,
    `Coletado em: ${collectedStr}`,
    `Cliente/Alias: ${voalle?.clientName || '--'} (${s?.alias || '--'}) | Serial: ${s?.serial || serialFallback}`,
    ...(voalle
      ? [
          `Voalle ERP: Contrato=#${voalle.contractId || '--'} | Status=${voalle.contractStatusLabel || voalle.contractStatus || '--'} | CTO=${voalle.cto || '--'} | Chamados=${voalle.openTicketsCount ?? 0}${
            voalle.lastTicketProtocol ? ` (${voalle.lastTicketProtocol})` : ''
          }`
        ]
      : []),
    `Modelo: ${s?.model || '--'} | FW: ${s?.firmwareVersion || '--'}`,
    `Status: ${s?.status || '--'}${
      tracker?.statusDurationSec !== null && tracker?.statusDurationSec !== undefined
        ? ` (há ${formatDurationPt(tracker.statusDurationSec)})`
        : ''
    }`,
    `Motivo Última Queda: ${info?.deactivationReason || 'None'}${
      health?.deactivationHint ? ` (${health.deactivationHint})` : ''
    }`,
    `Sinal RX (ONU): ${s?.powerLevelDbm ?? '--'} dBm | RSSI (OLT): ${s?.rssiDbm ?? '--'} dBm${
      health?.opticalDeltaDb !== null && health?.opticalDeltaDb !== undefined
        ? ` | Assimetria Δ: ${health.opticalDeltaDb} dB`
        : ''
    } | Distância: ${s?.distanceM ?? '--'} m`,
    phyStr ? `Erros GPON: ${phyStr}` : null,
    ponContext
      ? `Contexto PON (${ponContext.iface}): ${ponContext.activeOnus}/${ponContext.totalOnus} ativas | SFP TX: ${
          ponContext.sfpTxPowerDbm ?? '--'
        } dBm | ${
          activeInc
            ? `INCIDENTE MASSIVO: ${activeInc.title}`
            : ponContext.possibleMassOutage
            ? 'Possível evento coletivo na PON'
            : 'Evento individual (PON estável)'
        }`
      : null,
    `Portas LAN: ${lanStr}`,
    `Perfis OLT: Flow=${cfg?.flowProfile || '--'} | VLAN=${vlansCfg || '--'} | IPHOST=${ipFull}${
      matchedScriptLabel ? ` | Perfil=${matchedScriptLabel}` : ''
    }`,
    `MACs Aprendidos (${data.macs.length}): ${macStr}`,
    `Saúde Geral: ${health ? `${health.score}/100 (${health.level.toUpperCase()}) — ${health.headline}` : '--'}`
  ].filter(Boolean) as string[];

  if (dropHist.length > 0) {
    lines.push(
      'Histórico Recente de Quedas:\n' +
        dropHist
          .slice(0, 3)
          .map(
            (d) =>
              `- ${new Date(d.droppedAt).toLocaleString('pt-BR')} | ${d.deactivationReason || d.rootCause || 'queda'}${
                d.recoveredAt ? ` (retornou em ${d.durationSec || 0}s)` : ' (offline)'
              }${d.prevRxDbm != null ? ` | RX anterior: ${d.prevRxDbm} dBm` : ''}`
          )
          .join('\n')
    );
  }
  const factsLines = (
    Array.isArray(data.verifiedFacts) && data.verifiedFacts.length > 0
      ? data.verifiedFacts
      : [
          { key: 'status', label: 'Status Operacional', value: s?.status || 'N/D', unit: '', source: 'olt_ssh_cli', collectedAt: data.collectedAt || '' },
          { key: 'rx', label: 'Sinal RX (ONU)', value: s?.powerLevelDbm ?? null, unit: 'dBm', source: 'olt_ssh_cli', collectedAt: data.collectedAt || '' },
          { key: 'rssi', label: 'RSSI (OLT)', value: s?.rssiDbm ?? null, unit: 'dBm', source: 'olt_ssh_cli', collectedAt: data.collectedAt || '' },
          { key: 'reason', label: 'Último Motivo de Queda', value: info?.deactivationReason || 'None', unit: '', source: 'olt_ssh_cli', collectedAt: data.collectedAt || '' }
        ]
  ).map((ft) => `- ${ft.label}: ${ft.value !== null && ft.value !== undefined && ft.value !== '' ? `${ft.value}${ft.unit ? ` ${ft.unit}` : ''}` : '--'} [${ft.source}]`);

  lines.push('--- FATOS VERIFICADOS (Leitura OLT) ---\n' + factsLines.join('\n'));

  const hypItems = Array.isArray(data.diagnosticHypotheses) && data.diagnosticHypotheses.length > 0
    ? data.diagnosticHypotheses.map((h) => `- [${String(h.severity).toUpperCase()}${typeof h.confidencePct === 'number' ? ` ${h.confidencePct}%` : ''}] ${h.hypothesis}: ${h.detail}${h.recommendedAction ? ` -> ${h.recommendedAction}` : ''}`)
    : findingsStr
    ? [findingsStr]
    : [];
  if (hypItems.length > 0) {
    lines.push('--- HIPÓTESES DIAGNÓSTICAS (Análise Assistida) ---\n' + hypItems.join('\n'));
  }
  return lines.join('\n');
}
