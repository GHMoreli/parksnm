import type { ProvisionPreset } from './types';

export type ModelFamilyId =
  | 'parks100'
  | 'parks101'
  | 'parks102'
  | 'parks1100'
  | 'parks2101'
  | 'fiberhome'
  | 'huawei_router'
  | 'huawei_bridge'
  | 'generic';

export interface DetectedModelFamily {
  family: ModelFamilyId;
  label: string;
  vendor: 'Parks' | 'Fiberhome' | 'Huawei' | 'Genérico';
  isRouterCapable: boolean;
}

export type ScriptCompatLevel = 'recommended' | 'compatible' | 'generic' | 'incompatible';

export interface ScriptCompatibility {
  level: ScriptCompatLevel;
  badge: string;
  reason: string;
}

export interface VoalleScriptMeta {
  id: string;
  voalleId: number;
  label: string;
  target: 'olt' | 'onu';
  category: 'olt-provision' | 'olt-mgmt' | 'olt-diag' | 'onu-router' | 'onu-voip';
  modeTag?: string;
  summaryHint: string;
  compatibleModels: string[];
  primaryFamilies: ModelFamilyId[];
  compatibleFamilies?: ModelFamilyId[];
  generic?: boolean;
  strictModel?: boolean;
  requiresMgmtIp?: boolean;
  defaultMask?: string;
  defaultGw?: string;
}

export const COMMON_MODEL_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Não sei / Mostrar todos' },
  { value: 'Fiberlink100', label: 'Parks Fiberlink 100 (Bridge 1G)' },
  { value: 'FiberLink101', label: 'Parks Fiberlink 101 / V1.0 / Rev2' },
  { value: 'Fiberlink102', label: 'Parks Fiberlink 102 (Bridge _30_novo)' },
  { value: 'Fiberlink 1100 (RGW)', label: 'Parks Fiberlink 1100 (RGW / SFU)' },
  { value: 'Fiberlink 2101 (RGW)', label: 'Parks Fiberlink 2101 (RGW + VoIP)' },
  { value: 'AN5506-01-A', label: 'Fiberhome (AN5506 / HG6145 / HG6143)' },
  { value: 'EG8145X6-10', label: 'Huawei Router — Linha EG (EG8041X6-10 / EG8041X7 / EG8145X6-10)' },
  { value: 'HG8010H', label: 'Huawei Bridge — Linha HG / SFU (HG8010H / HG8310M / EG8010H Bridge)' },
  { value: 'Generico', label: 'Outro modelo (ZTE / VSOL / MONU / Geral)' }
];

export const VOALLE_PROVISION_PRESETS: ProvisionPreset[] = [
  {
    id: 'voalle_70',
    voalleId: 70,
    label: 'Parks 100 - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink 100', 'Fiberlink 1100 (Bridge recomendado)', 'F601 / VSOL / MONU'],
    summaryHint: 'Bridge padrão VLAN 30 — recomendado para Parks 100 e Parks 1100 em Bridge (dispensa IP de gerência)'
  },
  {
    id: 'voalle_71',
    voalleId: 71,
    label: 'Parks 101 - Bridge',
    flowProfile: 'router_vlan30_onu_101',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['FiberLink101', 'FiberLink101V1.0', 'Fiberlink101(Rev2)'],
    summaryHint: 'Parks 101 em Bridge (router_vlan30_onu_101 + vlan _30 na UNI 1)'
  },
  {
    id: 'voalle_89',
    voalleId: 89,
    label: 'Parks 101 - Router OLT',
    flowProfile: 'router_vlan30_onu_101',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router',
    compatibleModels: ['FiberLink101', 'FiberLink101V1.0', 'Fiberlink101(Rev2)'],
    summaryHint: 'Parks 101 roteada pela OLT sem VLAN translation na UNI'
  },
  {
    id: 'voalle_92',
    voalleId: 92,
    label: 'Parks 102 - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30_novo',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink102'],
    summaryHint: 'Parks 102 em Bridge com VLAN translation _30_novo'
  },
  {
    id: 'voalle_72',
    voalleId: 72,
    label: 'Parks 1100 - Bridge OLT',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['Fiberlink 1100 (RGW)', 'Fiberlink 1100B (SFU)'],
    requiresMgmtIp: true,
    defaultMask: '20',
    defaultGw: '192.0.2.1',
    summaryHint: 'Bridge na OLT + IP de gerência /20 (use quando precisar acessar a 1100 via SSH para rodar #73)'
  },
  {
    id: 'voalle_87',
    voalleId: 87,
    label: 'Parks 1100 - Router OLT',
    flowProfile: 'router_vlan30',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    requiresMgmtIp: true,
    defaultMask: '20',
    defaultGw: '192.0.2.1',
    summaryHint: 'Router VLAN 30 + IP de gerência /20 para configurar PPPoE via SSH (#88)'
  },
  {
    id: 'voalle_118',
    voalleId: 118,
    label: 'Parks ONU FIBERHOME - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge',
    compatibleModels: ['AN5506-01-A', 'AN5506-02-B', 'AN5506-04-FA', 'HG6145*', 'HG6143D'],
    summaryHint: 'ONU Fiberhome em Bridge na OLT Parks (Bridge + _30)'
  },
  {
    id: 'voalle_110',
    voalleId: 110,
    label: 'Parks ONU HUAWEI - Bridge',
    flowProfile: 'Bridge',
    vlanProfile: '_30',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge Huawei',
    compatibleModels: ['HG8010H', 'HG8310M', 'EG8010H (Bridge)', 'Huawei em Bridge'],
    summaryHint: 'ONU Huawei em modo Bridge na OLT Parks (Bridge + VLAN _30 — recomendado para HG8010H / HG8310M / EG8010H)'
  },
  {
    id: 'voalle_119',
    voalleId: 119,
    label: 'Onu Huawei Telefonia - Bridge OLT',
    flowProfile: 'router_dados_voip',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router Huawei (EG)',
    compatibleModels: ['EG8041X6-10', 'EG8041X7-10', 'EG8145X6-10', 'EG8145V5', 'HG8145 / HG8245'],
    summaryHint: 'ONU Huawei Router (linha EG: EG8041X6-10, EG8041X7-10, EG8145X6-10) — flow router_dados_voip na OLT'
  },
  {
    id: 'voalle_100',
    voalleId: 100,
    label: 'ONU Geral Telefonia - Bridge OLT',
    flowProfile: 'bridge_dados_voip',
    vlanProfile: '_30_voip',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Bridge + VoIP',
    compatibleModels: ['Geral / Multi-marca (VoIP)'],
    summaryHint: 'Bridge Dados + VoIP multi-marca (bridge_dados_voip + _30_voip)'
  },
  {
    id: 'voalle_101',
    voalleId: 101,
    label: 'ONU Geral Telefonia - Router OLT',
    flowProfile: 'router_dados_voip',
    vlanProfile: '',
    uniPort: '1',
    ethernetProfile: 'auto-on',
    modeTag: 'Router + VoIP',
    compatibleModels: ['Huawei Router (Linha EG)', 'Fiberlink 2101 (RGW)', 'Geral / Multi-marca (Router + VoIP)'],
    summaryHint: 'Router Dados + VoIP (flow router_dados_voip — compatível com Huawei Router linha EG e Parks 2101)'
  }
];

const PROVISION_META_BY_ID: Record<
  string,
  {
    voalleId: number;
    primaryFamilies: ModelFamilyId[];
    compatibleFamilies?: ModelFamilyId[];
    generic?: boolean;
    strictModel?: boolean;
  }
> = {
  voalle_70: {
    voalleId: 70,
    primaryFamilies: ['parks100', 'parks1100'],
    compatibleFamilies: ['generic', 'fiberhome', 'huawei_bridge', 'huawei_router', 'parks102']
  },
  voalle_71: {
    voalleId: 71,
    primaryFamilies: ['parks101'],
    compatibleFamilies: ['parks100']
  },
  voalle_89: {
    voalleId: 89,
    primaryFamilies: ['parks101'],
    compatibleFamilies: []
  },
  voalle_92: {
    voalleId: 92,
    primaryFamilies: ['parks102'],
    compatibleFamilies: ['parks100']
  },
  voalle_72: {
    voalleId: 72,
    primaryFamilies: ['parks1100'],
    compatibleFamilies: ['parks2101']
  },
  voalle_87: {
    voalleId: 87,
    primaryFamilies: ['parks1100'],
    compatibleFamilies: ['parks2101']
  },
  voalle_118: {
    voalleId: 118,
    primaryFamilies: ['fiberhome'],
    compatibleFamilies: ['generic']
  },
  voalle_110: {
    voalleId: 110,
    primaryFamilies: ['huawei_bridge', 'huawei_router'],
    compatibleFamilies: ['generic']
  },
  voalle_119: {
    voalleId: 119,
    primaryFamilies: ['huawei_router', 'huawei_bridge'],
    compatibleFamilies: ['fiberhome', 'generic']
  },
  voalle_100: {
    voalleId: 100,
    primaryFamilies: ['fiberhome', 'huawei_bridge'],
    compatibleFamilies: ['huawei_router', 'generic', 'parks2101', 'parks100', 'parks101', 'parks102', 'parks1100'],
    generic: true
  },
  voalle_101: {
    voalleId: 101,
    primaryFamilies: ['parks2101', 'huawei_router'],
    compatibleFamilies: ['huawei_bridge', 'generic', 'fiberhome', 'parks1100'],
    generic: true
  }
};

export interface OltMgmtScriptDef extends VoalleScriptMeta {
  actionType: 'mgmt-ip' | 'remove';
}

export const VOALLE_OLT_MGMT_SCRIPTS: OltMgmtScriptDef[] = [
  {
    id: 'voalle_102',
    voalleId: 102,
    label: 'ONU Geral - Adicionar IP Gerencia',
    target: 'olt',
    category: 'olt-mgmt',
    modeTag: 'Gerência L3',
    summaryHint: 'Define ou altera o IP de gerência IPHOST (/22 padrão) da ONU na OLT.',
    compatibleModels: ['Fiberlink 1100', 'Fiberlink 2101', 'Geral'],
    primaryFamilies: ['parks1100', 'parks2101'],
    compatibleFamilies: ['huawei_router', 'huawei_bridge', 'fiberhome', 'parks101', 'parks102', 'parks100', 'generic'],
    generic: true,
    defaultMask: '22',
    defaultGw: '192.0.2.1',
    actionType: 'mgmt-ip'
  },
  {
    id: 'voalle_74',
    voalleId: 74,
    label: 'Parks - Remover ONU',
    target: 'olt',
    category: 'olt-mgmt',
    modeTag: 'Remoção',
    summaryHint: 'Remove (desprovisiona) a ONU da interface GPON na OLT e salva startup-config.',
    compatibleModels: ['Todos os modelos'],
    primaryFamilies: [
      'parks100',
      'parks101',
      'parks102',
      'parks1100',
      'parks2101',
      'fiberhome',
      'huawei_router',
      'huawei_bridge',
      'generic'
    ],
    generic: true,
    actionType: 'remove'
  }
];

export const VOALLE_OLT_DIAG_SCRIPTS: VoalleScriptMeta[] = [
  {
    id: 'voalle_85',
    voalleId: 85,
    label: 'Parks - Busca não autorizadas',
    target: 'olt',
    category: 'olt-diag',
    summaryHint: 'Lista ONUs conectadas na fibra aguardando provisionamento.',
    compatibleModels: ['Todos os modelos'],
    primaryFamilies: ['generic'],
    generic: true
  },
  {
    id: 'voalle_75',
    voalleId: 75,
    label: 'Parks - Busca PON',
    target: 'olt',
    category: 'olt-diag',
    summaryHint: 'Consulta resumo óptico, LAN State, FW e IPHOST de uma ONU pelo serial.',
    compatibleModels: ['Todos os modelos'],
    primaryFamilies: ['generic'],
    generic: true
  },
  {
    id: 'voalle_86',
    voalleId: 86,
    label: 'Parks - Busca MAC',
    target: 'olt',
    category: 'olt-diag',
    summaryHint: 'Lê os MACs aprendidos na tabela GPON da PON e filtra pelo serial da ONU.',
    compatibleModels: ['Todos os modelos'],
    primaryFamilies: ['generic'],
    generic: true
  }
];

export type OnuScriptVars = {
  pppUser?: string;
  pppPass?: string;
  vlanId?: string;
  dmzIp?: string;
  natRuleName?: string;
  sipUser?: string;
  sipPass?: string;
  sipServer?: string;
  includeReload?: boolean;
  saveConfig?: boolean;
};

export interface OnuRouterScriptDef extends VoalleScriptMeta {
  requiredFields: ('pppUser' | 'pppPass' | 'vlanId' | 'dmzIp' | 'natRuleName' | 'sipUser' | 'sipPass' | 'sipServer' | 'reloadToggle')[];
  supportsOnuReload?: boolean;
  buildCommands: (vars: OnuScriptVars) => string[];
}

export const VOALLE_ONU_SCRIPTS: OnuRouterScriptDef[] = [
  {
    id: 'voalle_88',
    voalleId: 88,
    label: 'Parks 1100 - Router ONU',
    target: 'onu',
    category: 'onu-router',
    modeTag: 'PPPoE + NAT',
    summaryHint: 'Configura discagem PPPoE, NAT masquerade, DNS relay e VLAN via virtual-ethernet na Parks 1100.',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    primaryFamilies: ['parks1100'],
    strictModel: true,
    requiredFields: ['pppUser', 'pppPass', 'vlanId'],
    buildCommands: (v) => {
      const vlan = (v.vlanId || '30').trim() || '30';
      const user = (v.pppUser || '').trim() || 'cliente';
      const pass = (v.pppPass || '').trim() || 'changeme';
      return [
        'conf t',
        'ip dns relay',
        'ip nat-rule masquerade',
        'ip any any change-source-to interface-address',
        `interface virtual-ethernet0/0/0.${vlan}`,
        'no multicast',
        'pppoe 1',
        'no shutdown',
        'interface pppoe1',
        'ip address negotiated',
        'ip nat masquerade out',
        'no multicast',
        'ppp authentication pap',
        'ppp ipcp default-route',
        'ppp ipcp dns-request',
        `ppp username ${user}`,
        `ppp password ${pass}`,
        'no shutdown',
        'end',
        'copy r s'
      ];
    }
  },
  {
    id: 'voalle_73',
    voalleId: 73,
    label: 'Parks 1100 - Bridge ONU',
    target: 'onu',
    category: 'onu-router',
    modeTag: 'OpMode Bridge',
    summaryHint: 'Desativa DHCP local da Parks 1100, coloca em opmode bridge e grava na memória.',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    primaryFamilies: ['parks1100'],
    strictModel: true,
    supportsOnuReload: true,
    requiredFields: ['reloadToggle'],
    buildCommands: (v) => {
      const base = [
        'conf t',
        'no ip dhcp pool local',
        'opmode bridge',
        'end',
        'copy running-config startup-config'
      ];
      if (v.includeReload) {
        base.push('reload', 'y');
      }
      return base;
    }
  },
  {
    id: 'voalle_90',
    voalleId: 90,
    label: 'Parks 1100 - Adiciona DMZ ONU',
    target: 'onu',
    category: 'onu-router',
    modeTag: 'DMZ / NAT',
    summaryHint: 'Redireciona todo tráfego de entrada da interface pppoe1 para o IP interno (DMZ).',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    primaryFamilies: ['parks1100'],
    strictModel: true,
    requiredFields: ['dmzIp'],
    buildCommands: (v) => {
      const dmz = (v.dmzIp || '192.168.1.100').trim() || '192.168.1.100';
      return [
        'conf t',
        `nat-rule DMZ ip any any change-destination-to ${dmz}`,
        'interface pppoe1',
        'ip nat DMZ in',
        'end',
        'copy r s'
      ];
    }
  },
  {
    id: 'voalle_91',
    voalleId: 91,
    label: 'Parks 1100 - Remove DMZ ONU',
    target: 'onu',
    category: 'onu-router',
    modeTag: 'Remover DMZ',
    summaryHint: 'Remove redirecionamento NAT/DMZ da interface pppoe1 e exclui a regra DMZ/REDIR.',
    compatibleModels: ['Fiberlink 1100 (RGW)'],
    primaryFamilies: ['parks1100'],
    strictModel: true,
    requiredFields: ['natRuleName'],
    buildCommands: (v) => {
      const rule = (v.natRuleName || 'REDIR').trim() || 'REDIR';
      const cmds = [
        'conf t',
        'interface pppoe1',
        'no ip nat in',
        'exit',
        `no nat-rule ${rule}`,
        'exit'
      ];
      if (v.saveConfig !== false) {
        cmds.push('end', 'copy r s');
      }
      return cmds;
    }
  },
  {
    id: 'voalle_98',
    voalleId: 98,
    label: 'Parks 2101 - Router ONU - Rev1',
    target: 'onu',
    category: 'onu-router',
    modeTag: 'PPPoE + VLAN',
    summaryHint: 'Cria vlan database + interface vlanXX + discador PPPoE com NAT DMZ e masquerade na Parks 2101.',
    compatibleModels: ['Fiberlink 2101 (RGW)'],
    primaryFamilies: ['parks2101'],
    strictModel: true,
    requiredFields: ['pppUser', 'pppPass', 'vlanId'],
    buildCommands: (v) => {
      const vlan = (v.vlanId || '30').trim() || '30';
      const user = (v.pppUser || '').trim() || 'cliente';
      const pass = (v.pppPass || '').trim() || 'changeme';
      return [
        'conf t',
        'vlan database',
        `vlan ${vlan}`,
        'interface pppoe1',
        'ip nat DMZ in',
        'ip nat masquerade out',
        'ip address negotiated',
        'ppp authentication pap',
        'ppp ipcp default-route',
        'ppp ipcp dns-accept',
        `ppp password ${pass}`,
        `ppp username ${user}`,
        'no shutdown',
        `interface vlan${vlan}`,
        'pppoe 1',
        'no shutdown',
        'end',
        'copy r s'
      ];
    }
  },
  {
    id: 'voalle_99',
    voalleId: 99,
    label: 'Parks 2101 - SIP ONU - Rev1',
    target: 'onu',
    category: 'onu-voip',
    modeTag: 'VoIP SIP',
    summaryHint: 'Configura FXS voice-port 1, codec g711alaw, dial-peers e registro SIP Pulse na Parks 2101.',
    compatibleModels: ['Fiberlink 2101 (RGW)'],
    primaryFamilies: ['parks2101'],
    strictModel: true,
    requiredFields: ['sipUser', 'sipPass', 'sipServer'],
    buildCommands: (v) => {
      const sipUser = (v.sipUser || '').trim() || 'ramal';
      const sipPass = (v.sipPass || '').trim() || 'senha';
      const sipServer = (v.sipServer || '201.131.71.194').trim() || '201.131.71.194';
      return [
        'conf t',
        'voice-port 1',
        'caller-id enable',
        'no shutdown',
        'dial-peer voice 1 voip',
        'destination-pattern T',
        'dtmf-relay rtp-nte',
        'codec g711alaw',
        'timeouts ringing 60',
        'session protocol sipv2',
        'session target sip-server',
        'no shutdown',
        'dial-peer voice 2 pots',
        `authentication username ${sipUser} password ${sipPass}`,
        `destination user-id ${sipUser}`,
        `destination-pattern ${sipUser}`,
        'port 1',
        'timeouts ringing 60',
        'no shutdown',
        'sip-ua',
        `registrar ipv4:${sipServer} expires 3600`,
        `sip-server ipv4:${sipServer}`,
        'end',
        'copy r s'
      ];
    }
  }
];

export function detectModelFamily(model?: string, serial?: string): DetectedModelFamily {
  const m = String(model || '').trim();
  const s = String(serial || '').trim().toLowerCase();

  if (/fiberlink\s*100\b/i.test(m)) {
    return { family: 'parks100', label: 'Parks Fiberlink 100', vendor: 'Parks', isRouterCapable: false };
  }
  if (/fiberlink\s*101/i.test(m)) {
    return { family: 'parks101', label: 'Parks Fiberlink 101', vendor: 'Parks', isRouterCapable: true };
  }
  if (/fiberlink\s*102/i.test(m)) {
    return { family: 'parks102', label: 'Parks Fiberlink 102', vendor: 'Parks', isRouterCapable: false };
  }
  if (/fiberlink\s*1100/i.test(m)) {
    const isSfu = /sfu|1100b/i.test(m);
    return {
      family: 'parks1100',
      label: isSfu ? 'Parks Fiberlink 1100B (SFU)' : 'Parks Fiberlink 1100 (RGW)',
      vendor: 'Parks',
      isRouterCapable: !isSfu
    };
  }
  if (/fiberlink\s*2101/i.test(m)) {
    return { family: 'parks2101', label: 'Parks Fiberlink 2101 (RGW)', vendor: 'Parks', isRouterCapable: true };
  }
  if (/an5506|hg6145|hg6143|fiberhome/i.test(m) || s.startsWith('fhtt')) {
    return {
      family: 'fiberhome',
      label: m ? `Fiberhome (${m})` : 'ONU Fiberhome (fhtt)',
      vendor: 'Fiberhome',
      isRouterCapable: /04-fa|6145|6143/i.test(m)
    };
  }
  if (/eg8010|hg8010|hg8310|eg8041|eg8145|hg8\d+|eg8\d+|huawei/i.test(m) || s.startsWith('hwtc')) {
    const isBridgeModel = /8010|8310|bridge/i.test(m) && !/8041|8145|8141|8245|8247/i.test(m);
    const isEgOrRouterModel =
      /eg804|eg814|eg824|hg814|hg824|router/i.test(m) || (/^eg/i.test(m) && !isBridgeModel);
    if (isBridgeModel) {
      return {
        family: 'huawei_bridge',
        label: m ? `Huawei Bridge (${m})` : 'ONU Huawei Bridge',
        vendor: 'Huawei',
        isRouterCapable: false
      };
    }
    return {
      family: 'huawei_router',
      label: isEgOrRouterModel
        ? `Huawei Router (${m})`
        : m
        ? `Huawei (${m})`
        : 'ONU Huawei (Router / Bridge)',
      vendor: 'Huawei',
      isRouterCapable: true
    };
  }
  return {
    family: 'generic',
    label: m && m !== '--' ? m : 'Modelo Genérico / Não especificado',
    vendor: s.startsWith('prks') ? 'Parks' : 'Genérico',
    isRouterCapable: false
  };
}

export function getPresetCompatibility(
  preset: ProvisionPreset,
  model?: string,
  serial?: string
): ScriptCompatibility {
  const detected = detectModelFamily(model, serial);
  const meta = PROVISION_META_BY_ID[preset.id];
  if (!meta) {
    return {
      level: 'compatible',
      badge: 'Personalizado',
      reason: 'Preset personalizado salvo neste computador.'
    };
  }

  // Sem modelo conhecido: destaca apenas os mais comuns sem bloquear os outros
  const hasExplicitModel = Boolean((model && model !== '--' && model.trim()) || /^fhtt|^hwtc/i.test(serial || ''));
  if (!hasExplicitModel) {
    return {
      level: meta.generic ? 'compatible' : 'compatible',
      badge: preset.compatibleModels?.[0] || 'Modelo específico',
      reason: 'Selecione ou detecte o modelo da ONU para filtrar recomendações.'
    };
  }

  if (meta.primaryFamilies.includes(detected.family)) {
    return {
      level: 'recommended',
      badge: `Recomendado (${detected.label})`,
      reason: `Script oficial Voalle projetado especificamente para ${detected.label}.`
    };
  }

  if (meta.compatibleFamilies?.includes(detected.family)) {
    return {
      level: meta.generic ? 'generic' : 'compatible',
      badge: meta.generic ? 'Uso Geral' : 'Compatível',
      reason: `Compatível com ${detected.label}${preset.compatibleModels?.length ? ` (original para ${preset.compatibleModels[0]})` : ''}.`
    };
  }

  return {
    level: 'incompatible',
    badge: `Para ${preset.compatibleModels?.[0] || 'outro modelo'}`,
    reason: `Este script é específico para ${preset.compatibleModels?.join(', ') || 'outro modelo'}; a ONU atual é ${detected.label}.`
  };
}

export function getOnuScriptCompatibility(
  script: OnuRouterScriptDef | OltMgmtScriptDef,
  model?: string,
  serial?: string
): ScriptCompatibility {
  const detected = detectModelFamily(model, serial);
  const hasExplicitModel = Boolean(model && model !== '--' && model.trim());
  if (!hasExplicitModel) {
    if (script.generic) {
      return {
        level: 'compatible',
        badge: 'Compatível',
        reason: 'Aplicável de forma geral (confirme o IP de gerência).'
      };
    }
    return {
      level: 'compatible',
      badge: script.compatibleModels[0] || 'Específico',
      reason: `Requer ONU ${script.compatibleModels.join(' / ')} com acesso SSH ativo.`
    };
  }

  if (script.primaryFamilies.includes(detected.family)) {
    return {
      level: 'recommended',
      badge: `Compatível (${detected.label})`,
      reason: `Comando validado para ${detected.label}.`
    };
  }

  if (script.compatibleFamilies?.includes(detected.family) || script.generic) {
    return {
      level: 'compatible',
      badge: 'Compatível',
      reason: `Aplicável em ${detected.label}.`
    };
  }

  return {
    level: 'incompatible',
    badge: `Exclusivo ${script.compatibleModels[0]}`,
    reason: `${detected.label} não utiliza a sintaxe CLI deste script (${script.compatibleModels.join(' / ')}).`
  };
}

export function rankProvisionPresets(
  presets: ProvisionPreset[],
  model?: string,
  serial?: string
): { preset: ProvisionPreset; compat: ScriptCompatibility }[] {
  const detected = detectModelFamily(model, serial);
  const levelWeight: Record<ScriptCompatLevel, number> = {
    recommended: 0,
    compatible: 1,
    generic: 2,
    incompatible: 3
  };
  return presets
    .map((preset) => ({
      preset,
      compat: getPresetCompatibility(preset, model, serial)
    }))
    .sort((a, b) => {
      const diff = levelWeight[a.compat.level] - levelWeight[b.compat.level];
      if (diff !== 0) return diff;
      // Regra 1100: priorizar Parks 100 - Bridge (#70) antes de scripts com IP de gerência
      if (detected.family === 'parks1100') {
        if (a.preset.id === 'voalle_70' && b.preset.id !== 'voalle_70') return -1;
        if (b.preset.id === 'voalle_70' && a.preset.id !== 'voalle_70') return 1;
      }
      // Regra Huawei Router (linha EG: EG8041X6-10, EG8041X7-10, EG8145X6-10): priorizar Router (#119 e #101) antes de Bridge (#110)
      if (detected.family === 'huawei_router') {
        const hwRouterOrder: Record<string, number> = {
          voalle_119: 0,
          voalle_101: 1,
          voalle_110: 2,
          voalle_100: 3
        };
        const wa = hwRouterOrder[a.preset.id] ?? 10;
        const wb = hwRouterOrder[b.preset.id] ?? 10;
        if (wa !== wb) return wa - wb;
      }
      // Regra Huawei Bridge (HG8010H, HG8310M, EG8010H): priorizar Bridge (#110) antes de Router (#119 / #101)
      if (detected.family === 'huawei_bridge') {
        const hwBridgeOrder: Record<string, number> = {
          voalle_110: 0,
          voalle_119: 1,
          voalle_100: 2,
          voalle_101: 3
        };
        const wa = hwBridgeOrder[a.preset.id] ?? 10;
        const wb = hwBridgeOrder[b.preset.id] ?? 10;
        if (wa !== wb) return wa - wb;
      }
      // Preferir Bridge antes de Router quando houver empate nos demais modelos
      const aBridge = /bridge/i.test(a.preset.label) ? 0 : 1;
      const bBridge = /bridge/i.test(b.preset.label) ? 0 : 1;
      return aBridge - bBridge;
    });
}

export function extractCleanIpv4(raw?: string): string {
  const m = String(raw || '').match(/\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/);
  return m ? m[1] : '';
}

export function buildProvisionCommandsFromPreset(params: {
  iface: string;
  serial: string;
  alias?: string;
  preset: ProvisionPreset;
  isEdit?: boolean;
  mgmtIp?: string;
  mgmtMask?: string;
  mgmtGw?: string;
  saveConfig?: boolean;
}): string[] {
  const { iface, serial, alias, preset, isEdit = true, mgmtIp, mgmtMask, mgmtGw, saveConfig = true } = params;
  const cmds = ['conf t', `interface ${iface}`];
  if (!isEdit) cmds.push(`onu add serial-number ${serial}`);
  const cleanIp = extractCleanIpv4(mgmtIp);
  if (cleanIp) {
    const mask = /^\d{1,2}$/.test(String(mgmtMask || '').trim()) ? String(mgmtMask).trim() : preset.defaultMask || '20';
    const gw = extractCleanIpv4(mgmtGw) || preset.defaultGw || '192.0.2.1';
    cmds.push(`onu ${serial} ip address ${cleanIp}/${mask} gw ${gw}`);
  }
  if (preset.flowProfile) cmds.push(`onu ${serial} flow-profile ${preset.flowProfile}`);
  if (preset.vlanProfile) {
    cmds.push(`onu ${serial} vlan-translation-profile ${preset.vlanProfile} uni-port ${preset.uniPort || '1'}`);
  }
  if (preset.ethernetProfile) {
    cmds.push(`onu ${serial} ethernet-profile ${preset.ethernetProfile} uni-port ${preset.uniPort || '1'}`);
  }
  if (alias && alias.trim()) cmds.push(`onu ${serial} alias ${alias.trim()}`);
  cmds.push('end');
  if (saveConfig) cmds.push('copy running-config startup-config');
  return cmds;
}

export function pickBestBridgePresetForModel(
  presets: ProvisionPreset[],
  model?: string,
  serial?: string
): ProvisionPreset {
  const pool = presets.length > 0 ? presets : VOALLE_PROVISION_PRESETS;
  const detected = detectModelFamily(model, serial);
  const ranked = rankProvisionPresets(pool, model, serial);
  if (detected.family === 'huawei_router' || detected.family === 'parks2101') {
    const recTop = ranked.find((x) => x.compat.level === 'recommended');
    if (recTop) return recTop.preset;
  }
  const recBridge = ranked.find((x) => x.compat.level === 'recommended' && /bridge/i.test(x.preset.label));
  if (recBridge) return recBridge.preset;
  const recAny = ranked.find((x) => x.compat.level === 'recommended');
  if (recAny) return recAny.preset;
  return pool.find((p) => p.id === 'voalle_70') || pool[0];
}

export function buildOltMgmt102Commands(params: {
  iface: string;
  serial: string;
  mgmtIp: string;
  mgmtMask?: string;
  mgmtGw?: string;
  saveConfig?: boolean;
}): string[] {
  const mask = /^\d{1,2}$/.test(String(params.mgmtMask || '').trim()) ? String(params.mgmtMask).trim() : '22';
  const gw = /^\d+\.\d+\.\d+\.\d+$/.test(String(params.mgmtGw || '').trim())
    ? String(params.mgmtGw).trim()
    : '192.0.2.1';
  const cmds = [
    'conf t',
    `interface ${params.iface}`,
    `onu ${params.serial} ip address ${params.mgmtIp.trim()}/${mask} gw ${gw}`,
    'end'
  ];
  if (params.saveConfig !== false) {
    cmds.push('copy running-config startup-config');
  }
  return cmds;
}

export function matchConfiguredProfileToVoalleScript(
  config: { flowProfile?: string; vlanProfiles?: Record<string, string> } | undefined,
  model?: string,
  serial?: string
): ProvisionPreset | null {
  if (!config?.flowProfile) return null;
  const flow = config.flowProfile.trim();
  const firstVlan = Object.values(config.vlanProfiles || {})[0]?.trim() || '';
  const exactMatches = VOALLE_PROVISION_PRESETS.filter(
    (p) => p.flowProfile === flow && p.vlanProfile === firstVlan
  );
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) {
    const ranked = rankProvisionPresets(exactMatches, model, serial);
    return ranked[0].preset;
  }
  const flowOnly = VOALLE_PROVISION_PRESETS.filter((p) => p.flowProfile === flow);
  if (flowOnly.length > 0) {
    return rankProvisionPresets(flowOnly, model, serial)[0].preset;
  }
  return null;
}
