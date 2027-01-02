/**
 * Parks Fiberlink CLI Catalog, Risk Classifier & Contingency Restore Planner.
 * Used across RBAC enforcement (server/index.js), Poller (server/poller.js), and Console/Advanced Tools UI.
 */

const PERMANENT_BLOCKED_PATTERNS = [
  /^\s*reload\b/i,
  /\breload\b/i,
  /^\s*reboot\b/i,
  /^\s*reset\b/i,
  /^\s*erase\b/i,
  /\bwrite\s+erase\b/i,
  /^\s*format\b/i,
  /^\s*default\b/i
];

const GLOBAL_SHUTDOWN_RE = /^\s*shutdown\b/i;

const PARKS_CLI_CATALOG = [
  {
    id: 'diag_pon_summary',
    category: 'diagnostico',
    title: 'Resumo Geral GPON e Contadores',
    description: 'Lista todas as portas PON com contagem de ONUs ativas, inativas e totais (somente leitura).',
    riskLevel: 'safe',
    requiresInterface: false,
    requiresSerial: false,
    commands: ['show gpon onu summary']
  },
  {
    id: 'diag_unconfigured',
    category: 'diagnostico',
    title: 'ONUs Desprovisionadas (Aguardando Sinal)',
    description: 'Lista ONUs detectadas fisicamente na fibra ainda sem provisionamento.',
    riskLevel: 'safe',
    requiresInterface: false,
    requiresSerial: false,
    commands: ['show gpon onu unconfigured']
  },
  {
    id: 'diag_blacklist',
    category: 'diagnostico',
    title: 'Consultar Blacklist Global',
    description: 'Exibe todos os seriais bloqueados por SERIAL REMOVED ou DUPLICATED SERIAL.',
    riskLevel: 'safe',
    requiresInterface: false,
    requiresSerial: false,
    commands: ['show gpon blacklist']
  },
  {
    id: 'diag_sfp_health',
    category: 'diagnostico',
    title: 'Saúde Óptica de SFPs, CPU & Temperatura',
    description: 'Coleta temperatura, tensão, potência TX dos GBICs GPON e recursos de hardware da OLT.',
    riskLevel: 'safe',
    requiresInterface: false,
    requiresSerial: false,
    commands: ['show sfp', 'show cpu', 'show memory', 'show temperature', 'show fan']
  },
  {
    id: 'diag_onu_deep',
    category: 'diagnostico',
    title: 'Diagnóstico Profundo de ONU (Resumo + Info + Perf + Erros + MACs)',
    description: 'Executa leitura completa de saúde óptica, BIP8/FEC, eventos e VLAN/Flow da ONU informada.',
    riskLevel: 'safe',
    requiresInterface: true,
    requiresSerial: true,
    commands: [
      'show gpon onu {serial} summary',
      'show gpon onu {serial}',
      'show gpon onu {serial} information',
      'show gpon onu {serial} performance',
      'show gpon onu {serial} config-errors',
      'show interface {iface} onu mac'
    ]
  },
  {
    id: 'diag_profiles_vlans',
    category: 'diagnostico',
    title: 'Profiles GPON e VLANs da OLT',
    description: 'Consulta profiles flow, vlan-translation, ethernet, bandwidth e tabela de VLANs.',
    riskLevel: 'safe',
    requiresInterface: false,
    requiresSerial: false,
    commands: [
      'show gpon profile flow',
      'show gpon profile vlan-translation',
      'show gpon profile ethernet',
      'show gpon profile bandwidth',
      'show vlan'
    ]
  },
  {
    id: 'repair_onu_omci_refresh',
    category: 'reparo',
    title: 'Forçar Leitura / Refresh OMCI da ONU',
    description: 'Atualiza telemetria de status e sinal da ONU via OMCI sem reiniciar o equipamento.',
    riskLevel: 'moderate',
    requiresInterface: false,
    requiresSerial: true,
    commands: ['gpon onu {serial} update-status', 'show gpon onu {serial} summary']
  },
  {
    id: 'repair_onu_reset',
    category: 'reparo',
    title: 'Reiniciar ONU Remotamente (OMCI Reset)',
    description: 'Envia comando gpon onu reset pela fibra. Causa breve desconexão do cliente (~45-90s).',
    riskLevel: 'moderate',
    requiresInterface: false,
    requiresSerial: true,
    commands: ['gpon onu {serial} reset']
  },
  {
    id: 'repair_enable_single_onu',
    category: 'reparo',
    title: 'Reabilitar Serial na Blacklist (LOS Fixa Unitário)',
    description: 'Executa gpon enable-onu na interface PON informada para liberar o serial bloqueado.',
    riskLevel: 'moderate',
    requiresInterface: true,
    requiresSerial: true,
    commands: ['gpon enable-onu serial {serial} interface {iface}', 'show gpon blacklist']
  },
  {
    id: 'maint_save_startup',
    category: 'manutencao',
    title: 'Persistir Running-Config na Flash (copy running-config startup-config)',
    description: 'Grava todas as alterações pendentes na memória não-volátil da OLT. Recomendado backup prévio.',
    riskLevel: 'moderate',
    requiresInterface: false,
    requiresSerial: false,
    commands: ['copy running-config startup-config']
  },
  {
    id: 'repair_enable_all_pon',
    category: 'reparo',
    title: 'Limpar Toda Blacklist da Porta PON (enable-all-onus)',
    description: 'Reabilita TODOS os seriais bloqueados na PON informada. Necessário em firmwares v1.1.2/v6.1.2 e DUPLICATED SERIAL.',
    riskLevel: 'high',
    requiresInterface: true,
    requiresSerial: false,
    commands: ['gpon enable-all-onus {iface}', 'show gpon blacklist']
  },
  {
    id: 'repair_pon_bounce',
    category: 'reparo',
    title: 'Reset Controlado de Porta PON (shutdown / no shutdown)',
    description: 'Desliga e religa o laser da interface PON especificada. Derruba TODAS as ONUs conectadas nesta PON temporariamente!',
    riskLevel: 'high',
    requiresInterface: true,
    requiresSerial: false,
    allowPortBounce: true,
    commands: ['configure terminal', 'interface {iface}', 'shutdown', 'no shutdown', 'end']
  },
  {
    id: 'repair_remove_onu',
    category: 'reparo',
    title: 'Remover Provisionamento de ONU (no onu)',
    description: 'Remove a ONU da interface PON (aciona disable-serial conforme remove-action da OLT). Gera interrupção imediata se houver cliente ativo.',
    riskLevel: 'high',
    requiresInterface: true,
    requiresSerial: true,
    commands: ['configure terminal', 'interface {iface}', 'no onu {serial}', 'end']
  }
];

function isReadOnlyCommand(cmdLine) {
  const s = String(cmdLine || '').trim();
  if (!s) return true;
  if (/^show\s+/i.test(s)) return true;
  if (/^terminal\s+length\s+\d+$/i.test(s)) return true;
  return false;
}

function classifyCommandsRisk(
  commands = [],
  { allowPortBounce = false, allowUnknownInBatch = false, batchMode = false } = {}
) {
  const cleanCmds = (Array.isArray(commands) ? commands : [commands])
    .map((c) => String(c || '').trim())
    .filter(Boolean);

  const blockedCommands = [];
  const unknownCommands = [];
  const highRiskReasons = [];
  const moderateReasons = [];
  let hasRestrictedSave = false;
  let hasHardBlocked = false;

  let inInterfaceContext = false;

  for (const cmd of cleanCmds) {
    if (PERMANENT_BLOCKED_PATTERNS.some((rx) => rx.test(cmd))) {
      blockedCommands.push(cmd);
      hasHardBlocked = true;
      continue;
    }

    if (/^conf(?:igure)?\s+t(?:erminal)?\b/i.test(cmd)) {
      continue;
    }
    if (/^interface\s+gpon\d+\/\d+\b/i.test(cmd)) {
      inInterfaceContext = true;
      continue;
    }
    if (/^(?:end|exit)\b/i.test(cmd)) {
      inInterfaceContext = false;
      continue;
    }

    if (GLOBAL_SHUTDOWN_RE.test(cmd)) {
      if (allowPortBounce && inInterfaceContext) {
        highRiskReasons.push(`Reset controlado de porta PON (${cmd}) desconecta todas as ONUs da PON.`);
      } else {
        blockedCommands.push(cmd);
        hasHardBlocked = true;
      }
      continue;
    }

    if (isReadOnlyCommand(cmd)) {
      continue;
    }

    if (/\bno\s+onu\b/i.test(cmd)) {
      highRiskReasons.push(`Remoção de ONU (${cmd}) derruba imediatamente o assinante nesta PON.`);
    } else if (/\bgpon\s+enable-all-onus\b/i.test(cmd)) {
      highRiskReasons.push(`Limpeza em massa de blacklist (${cmd}) reabilita todas ONUs bloqueadas na PON.`);
    } else if (/\bno\s+gpon\s+blacklist\b/i.test(cmd)) {
      highRiskReasons.push(`Remoção explícita da blacklist (${cmd}).`);
    } else if (/\bno\s+shutdown\b/i.test(cmd)) {
      highRiskReasons.push(`Reativação de interface (${cmd}).`);
    } else if (/\bgpon\s+onu\s+\S+\s+(?:reset|reboot)\b/i.test(cmd)) {
      moderateReasons.push(`Reinício remoto de ONU (${cmd}).`);
    } else if (/\bgpon\s+enable-onu\b/i.test(cmd)) {
      moderateReasons.push(`Reabilitação de ONU na blacklist (${cmd}).`);
    } else if (
      inInterfaceContext &&
      (/^onu\s+add\s+serial-number\s+[a-zA-Z0-9_-]+\b/i.test(cmd) ||
        /^onu\s+[a-zA-Z0-9_-]+\s+(?:alias|flow-profile|vlan-translation-profile|ethernet-profile|iphost|upstream-fec|tr069-profile)\b/i.test(cmd))
    ) {
      moderateReasons.push(`Provisionamento/ajuste homologado de ONU (${cmd}).`);
    } else if (/\bcopy\s+running-config\s+startup-config\b/i.test(cmd)) {
      hasRestrictedSave = true;
      moderateReasons.push('Gravação definitiva em startup-config (Flash).');
    } else {
      unknownCommands.push(cmd);
      moderateReasons.push(`Comando fora do catálogo homologado Parks (${cmd}).`);
      if (batchMode && !allowUnknownInBatch) {
        blockedCommands.push(cmd);
      }
    }
  }

  // Heuristic: >= 3 distinct ONU removals or >= 2 interface switches indicates mass impact -> high risk
  const noOnuCount = cleanCmds.filter((c) => /^\s*no\s+onu\b/i.test(c)).length;
  const ifaceCount = cleanCmds.filter((c) => /^\s*interface\s+gpon\d+\/\d+\b/i.test(c)).length;
  if (noOnuCount >= 2) {
    highRiskReasons.push(`Remoção em lote envolvendo ${noOnuCount} ONUs.`);
  }
  if (ifaceCount >= 2 && cleanCmds.some((c) => /\bonu\b/i.test(c))) {
    highRiskReasons.push(`Operação multi-PON/migração atingindo ${ifaceCount} interfaces.`);
  }

  let securityClass = 'consulta';
  if (hasHardBlocked) {
    securityClass = 'proibida';
  } else if (unknownCommands.length > 0) {
    securityClass = 'desconhecida';
  } else if (highRiskReasons.length > 0) {
    securityClass = 'critica';
  } else if (hasRestrictedSave) {
    securityClass = 'restrita';
  } else if (moderateReasons.length > 0) {
    securityClass = 'operacao_comum';
  }

  let riskLevel = 'safe';
  if (blockedCommands.length > 0) {
    riskLevel = 'blocked';
  } else if (highRiskReasons.length > 0) {
    riskLevel = 'high';
  } else if (moderateReasons.length > 0) {
    riskLevel = 'moderate';
  }

  const impactSummary =
    riskLevel === 'blocked'
      ? `Comando(s) bloqueado(s) por política de segurança da OLT (ou fora do catálogo homologado): ${blockedCommands.join(', ')}`
      : highRiskReasons.length > 0
      ? highRiskReasons.join(' ')
      : unknownCommands.length > 0
      ? `DESCONHECIDA: ${unknownCommands.length} comando(s) fora do catálogo homologado Parks (${unknownCommands.slice(0, 3).join(', ')}).`
      : moderateReasons.length > 0
      ? moderateReasons.join(' ')
      : 'Somente leitura / diagnóstico seguro sem alteração de configuração.';

  return {
    securityClass,
    riskLevel,
    blockedCommands,
    unknownCommands,
    highRiskReasons,
    moderateReasons,
    impactSummary,
    requiresConfirm: riskLevel === 'moderate' || riskLevel === 'high',
    requiresTypedConfirm: riskLevel === 'high',
    recommendAutoBackup: riskLevel === 'high' || cleanCmds.some((c) => /copy\s+running-config\s+startup-config/i.test(c))
  };
}

function extractBackupRestorePlan(backupText, { scope = 'iface', iface = '', serial = '' } = {}) {
  const cleanIface = String(iface || '').trim();
  const cleanSerial = String(serial || '').trim();
  if (!/^gpon\d+\/\d+$/i.test(cleanIface)) {
    return { ok: false, reason: 'Interface GPON inválida para restauração (ex: gpon1/1).' };
  }
  if (scope === 'onu' && !/^[a-zA-Z0-9_-]{4,24}$/.test(cleanSerial)) {
    return { ok: false, reason: 'Serial de ONU inválido para restauração pontual.' };
  }

  const lines = String(backupText || '').replace(/\r/g, '').split('\n');
  let insideTargetIface = false;
  let foundTargetIface = false;
  const collectedOnuLines = [];
  const serialsSet = new Set();

  for (const raw of lines) {
    const trimmed = raw.trim();
    const ifaceM = trimmed.match(/^interface\s+(\S+)$/i);
    if (ifaceM) {
      insideTargetIface = ifaceM[1].toLowerCase() === cleanIface.toLowerCase();
      if (insideTargetIface) foundTargetIface = true;
      continue;
    }
    if (!insideTargetIface) continue;
    if (trimmed === '!') {
      insideTargetIface = false;
      continue;
    }
    // Extract ONLY safe ONU provisioning lines (never interface shutdown/vlan/aaa/routing)
    const addM = trimmed.match(/^onu\s+add\s+serial-number\s+([a-zA-Z0-9_-]+)/i);
    const cfgM = trimmed.match(/^onu\s+([a-zA-Z0-9_-]+)\s+(alias|flow-profile|vlan-translation-profile|ethernet-profile|iphost|upstream-fec|tr069-profile)\b/i);
    if (addM) {
      const s = addM[1];
      if (scope !== 'onu' || s.toLowerCase() === cleanSerial.toLowerCase()) {
        collectedOnuLines.push(trimmed);
        serialsSet.add(s.toLowerCase());
      }
    } else if (cfgM) {
      const s = cfgM[1];
      if (scope !== 'onu' || s.toLowerCase() === cleanSerial.toLowerCase()) {
        collectedOnuLines.push(trimmed);
        serialsSet.add(s.toLowerCase());
      }
    }
  }

  if (!foundTargetIface) {
    return { ok: false, reason: `Interface ${cleanIface} não encontrada no arquivo de backup selecionado.` };
  }
  if (collectedOnuLines.length === 0) {
    return {
      ok: false,
      reason:
        scope === 'onu'
          ? `Nenhum bloco de configuração encontrado para ${cleanSerial} em ${cleanIface} neste backup.`
          : `Nenhuma ONU configurada encontrada em ${cleanIface} neste backup.`
    };
  }

  const commands = ['configure terminal', `interface ${cleanIface}`, ...collectedOnuLines, 'end'];
  const risk = classifyCommandsRisk(commands);

  return {
    ok: true,
    scope: scope === 'onu' ? 'onu' : 'iface',
    iface: cleanIface,
    serial: scope === 'onu' ? cleanSerial : '',
    onuCount: serialsSet.size,
    lineCount: collectedOnuLines.length,
    commands,
    riskLevel: 'high',
    requiresTypedConfirm: true,
    recommendAutoBackup: true,
    impactSummary:
      scope === 'onu'
        ? `Restaurará ${collectedOnuLines.length} linha(s) de configuração do serial ${cleanSerial} na interface ${cleanIface} a partir do backup selecionado.`
        : `Restaurará ${serialsSet.size} ONU(s) (${collectedOnuLines.length} comandos) na interface ${cleanIface} a partir do backup selecionado.`,
    blockedCommands: risk.blockedCommands
  };
}

module.exports = {
  PARKS_CLI_CATALOG,
  isReadOnlyCommand,
  classifyCommandsRisk,
  extractBackupRestorePlan
};
