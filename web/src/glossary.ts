export interface GlossaryEntry {
  label: string;
  short: string;
  detail?: string;
  normal?: string;
  attention?: string;
  action?: string;
  dynamic?: (value: unknown) => string | null;
}

const zeroIsOk = (v: unknown): string | null => {
  const num = Number(String(v ?? '').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(num)) return null;
  if (num === 0) return 'Valor atual = 0 (sem erros registrados).';
  return `Valor atual = ${num.toLocaleString('pt-BR')} (> 0 — recomenda-se acompanhar se continua subindo).`;
};

const dBmHint = (v: unknown): string | null => {
  const m = String(v ?? '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const val = parseFloat(m[0]);
  if (val > -7) return `Sinal muito alto (${val} dBm) — risco de saturação óptica.`;
  if (val < -28) return `Sinal crítico (${val} dBm < -28 dBm) — risco de queda ou erros BIP8.`;
  if (val < -25.5) return `Sinal em atenção (${val} dBm) — próximo do limite recomendado (-25.5 dBm).`;
  return `Sinal saudável (${val} dBm).`;
};

export const GLOSSARY: Record<string, GlossaryEntry> = {
  // ONU Performance Counters (show gpon onu <serial> performance)
  'bip8 errors': {
    label: 'Erros BIP-8 (Upstream)',
    short: 'Erros de paridade de bits detectados no fluxo óptico da ONU até a OLT.',
    detail: 'Mede quadros GPON corrompidos na transmissão upstream. Nota: a CLI Parks imprime dois contadores homônimos de BIP-8 na mesma tela.',
    normal: '0 ou estagnado',
    attention: '> 0 e subindo continuamente',
    action: 'Limpar conectores SC/APC, revisar curvatura de patch cord ou atenuação da fibra.',
    dynamic: zeroIsOk
  },
  'bip8 bytes': {
    label: 'Bytes Monitorados (BIP-8)',
    short: 'Total acumulado de bytes recebidos pelo enlace para cálculo de taxa de erro.',
    detail: 'Serve como denominador de tráfego total: compare erros BIP-8 dividido pelos bytes totais para saber a taxa real.',
    normal: 'Cresce continuamente com o tráfego'
  },
  'unreceived burst': {
    label: 'Rajadas Não Recebidas (Unreceived Burst)',
    short: 'Janelas TDMA reservadas para esta ONU que a OLT não recebeu no tempo esperado.',
    detail: 'Indica falha de sincronismo, atenuação extrema no upstream ou ONU reiniciando/desligando durante sua janela de transmissão.',
    normal: '0',
    attention: '> 0 (especialmente aumentando rápido)',
    action: 'Verificar nível RSSI na OLT, fonte da ONU ou possível ONU intrusa/rogue na mesma PON.',
    dynamic: zeroIsOk
  },
  'positive drift': {
    label: 'Desvio Positivo (Positive Drift)',
    short: 'Ajustes de atraso positivos aplicados pela OLT no ranging TDMA da ONU.',
    detail: 'O enlace ajusta o timing conforme variação térmica da fibra ou temperatura do laser; é esperado acumular ao longo de semanas.',
    normal: 'Crescimento lento ao longo dos dias',
    attention: 'Saltos bruscos ou acompanhado de Unreceived Burst'
  },
  'negative drift': {
    label: 'Desvio Negativo (Negative Drift)',
    short: 'Ajustes de atraso negativos aplicados pela OLT no ranging TDMA da ONU.',
    detail: 'Complementa o Positive Drift mantendo a janela óptica sincronizada mesmo com dilatação/contração térmica do cabo.',
    normal: 'Crescimento lento ao longo dos dias',
    attention: 'Oscilação rápida junto com erros BIP8 ou quedas'
  },
  'fec codewords': {
    label: 'FEC Codewords',
    short: 'Blocos totais de dados protegidos por Forward Error Correction recebidos.',
    detail: 'Contabiliza palavras de código FEC transmitidas quando o recurso FEC está ativo.',
    normal: '0 se Upstream FEC estiver DISABLED; cresce normalmente se ativo.'
  },
  'fec bytes corrected': {
    label: 'Bytes Corrigidos (FEC)',
    short: 'Bytes com erro óptico recuperados automaticamente pelo FEC sem perda de pacote.',
    detail: 'Mostra quando o FEC precisou reconstruir bits ruidosos por atenuação ou dispersão na fibra.',
    normal: '0 ou baixo em relação ao total',
    attention: 'Crescendo rápido com FEC ativo',
    action: 'Inspecionar sinal óptico (RX/RSSI) antes que supere a capacidade de correção.'
  },
  'fec codewords uncorrected': {
    label: 'Codewords FEC Não Corrigidos',
    short: 'Blocos corrompidos além do limite do FEC — gera perda real de pacotes.',
    detail: 'Indica ruído/atenuação severa no enlace que o algoritmo corretor não conseguiu recuperar.',
    normal: '0',
    attention: 'Qualquer valor > 0',
    action: 'Revisar potência óptica, limpeza de conector e fusões imediatamente.',
    dynamic: zeroIsOk
  },
  'rx ploams with crc error': {
    label: 'PLOAMs RX com Erro de CRC',
    short: 'Mensagens de controle físico GPON (PLOAM) recebidas com checksum inválido.',
    detail: 'Mensagens PLOAM controlam registro, chave e ranging; erros CRC apontam ruído severo no upstream.',
    normal: '0',
    attention: '> 0',
    action: 'Verificar sinal RSSI e qualidade das conexões ópticas.',
    dynamic: zeroIsOk
  },
  'rx ploams non idle': {
    label: 'PLOAMs RX Não-Idle',
    short: 'Mensagens de controle GPON válidas e úteis trocadas com a ONU.',
    detail: 'Contador operacional esperado de mensagens PLOAM ativas durante registro e manutenção do enlace.',
    normal: 'Cresce normalmente em operação (> 0)'
  },
  'rx omci packets with crc error': {
    label: 'Pacotes OMCI RX com Erro CRC',
    short: 'Pacotes de gerência OMCI da ONU recebidos com falha de integridade.',
    detail: 'Falhas no canal OMCI afetam leitura de portas, VLANs, status e provisionamento remoto da ONU.',
    normal: '0',
    attention: '> 0',
    action: 'Avaliar perda óptica no upstream e reiniciar a ONU caso persista sem atenuação.',
    dynamic: zeroIsOk
  },
  'ber reported': {
    label: 'BER Reportado (Bit Error Rate)',
    short: 'Leitura/taxa de BER reportada pela ONU à OLT no intervalo configurado.',
    detail: 'Em ONUs Parks Fiberlink, valores baixos isolados (ex.: 1–3) sem erros BIP8, CRC ou FEC não-corrigidos costumam ser apenas o nível base de leitura; só indica falha real quando acompanhado de BIP8/CRC crescendo.',
    normal: '0 a 3 sem BIP8/CRC crescendo',
    attention: '> 0 com BIP8 errors ou FEC não-corrigidos > 0'
  },
  'rdi errors': {
    label: 'Erros RDI (Remote Defect Indication)',
    short: 'Indicações remotas de defeito enviadas pela ONU ao detectar falha no sentido downstream.',
    detail: 'A ONU envia RDI para a OLT quando percebe quadros corrompidos ou perda momentânea vindos da porta PON.',
    normal: '0',
    attention: '> 0 e crescendo',
    action: 'Verificar atenuação downstream (Power Level na ONU) e estado da porta/splitter.',
    dynamic: zeroIsOk
  },

  // ONU Summary / Info / T-CONT / MACs
  'power level': {
    label: 'Power Level (RX na ONU)',
    short: 'Potência óptica downstream chegando na ONU (medida pelo transceptor da própria ONU).',
    detail: 'Faixas ParksNM: Excelente > -22 dBm | Boa -25,5 a -22 dBm | Atenção -28 a -25,5 dBm | Crítico < -28 ou > -7 dBm.',
    normal: '-25,5 dBm a -7,0 dBm',
    attention: '< -25,5 dBm (atenuação) ou > -7 dBm (saturação)',
    dynamic: dBmHint
  },
  rssi: {
    label: 'RSSI (RX na OLT)',
    short: 'Potência óptica upstream recebida na placa GPON da OLT vinda desta ONU.',
    detail: 'Diferenças maiores que 3–4 dB entre Power Level e RSSI costumam indicar conector sujo ou macrocurvatura assimétrica.',
    normal: '-26 dBm a -8 dBm',
    attention: '< -28 dBm ou discrepância alta em relação ao RX da ONU',
    dynamic: dBmHint
  },
  'distância fibra': {
    label: 'Distância Óptica Calculada',
    short: 'Estimativa física do comprimento de fibra entre OLT e ONU via tempo de ida e volta (ranging).',
    normal: 'Até ~20.000 m no GPON padrão (depende do optical budget).'
  },
  'última atualização': {
    label: 'Frescor da Última Leitura na OLT',
    short: 'Mostra há quanto tempo a OLT renovou internamente o resumo da ONU (NÃO é o uptime do cliente).',
    detail: 'Reportado pelo campo "Last Update" da CLI Parks; o tempo ativo observado no ParksNM é medido pelo rastreador histórico local.'
  },
  'ativa há': {
    label: 'Tempo Ativo Observado (Cliente)',
    short: 'Tempo contínuo no estado ACTIVE observado pelo ParksNM desde a primeira ou última transição detectada.',
    detail: 'Calculado localmente com base no histórico persistido em onu-history.json, já que a OLT Fiberlink não registra timestamp de subida da ONU.'
  },
  'upstream fec': {
    label: 'Upstream FEC',
    short: 'Indica se a correção de erro direta no sentido ONU → OLT está habilitada.'
  },
  iphost: {
    label: 'IPHOST (Gerência ONU)',
    short: 'IP de gerência L3 atribuído à interface IPHOST da ONU (para acesso TR-069/Web/SSH).'
  },
  'ranging time': {
    label: 'Ranging Time',
    short: 'Atraso de equalização em bits atribuído à ONU para alinhar sua janela TDMA com as demais ONUs da PON.'
  },
  'deactivation reason': {
    label: 'Motivo da Última Queda',
    short: 'Causa registrada pela OLT para a última desconexão física/OMCI da ONU (ex.: Dying Gasp = falta de energia, LOSi = rompimento).'
  },
  'alloc id': {
    label: 'T-CONT / Alloc ID',
    short: 'Container de alocação TDMA de banda upstream na GPON.',
    detail: 'Fixed = banda fixa reservada; Guaranteed = banda garantida; Maximum = teto dinâmico compartilhado.'
  },
  'gem / port id': {
    label: 'Port ID / GEM',
    short: 'Canal lógico de encapsulamento GPON (GEM Port) que transporta VLAN/tráfego entre ONU e OLT.'
  },
  'macs aprendidos': {
    label: 'MACs Aprendidos na ONU',
    short: 'Endereços MAC de roteadores/clientes atrás desta ONU vistos na tabela bridge da porta PON.'
  },

  // OLT / Rede / Interface / Sync
  'cpu 5s': {
    label: 'CPU da OLT (5 segundos)',
    short: 'Uso instantâneo da CPU da OLT nos últimos 5 segundos.',
    detail: 'ParksNM reduz o ritmo acima de 70% e ativa proteção automática (90s de pausa em background) se CPU ≥ 85% sustentada.',
    normal: '< 70%',
    attention: '≥ 70% (Atenção) | ≥ 85% sustentada (Sobrecarga protegida)'
  },
  'cpu 1m': {
    label: 'CPU da OLT (1 minuto)',
    short: 'Média de uso de CPU da OLT no último minuto.',
    normal: '< 70%',
    attention: '≥ 85% sustentada dispara proteção automática'
  },
  'cpu 5m': {
    label: 'CPU da OLT (5 minutos)',
    short: 'Tendência sustentada de carga de CPU da OLT nos últimos 5 minutos.',
    normal: '< 70%'
  },
  memória: {
    label: 'Memória RAM da OLT',
    short: 'Percentual e volume de RAM utilizada vs total disponível na controladora da OLT.',
    normal: '< 75%'
  },
  temperatura: {
    label: 'Temperatura da OLT / Placa',
    short: 'Leitura dos sensores térmicos internos do chassi/fonte/transceptor.',
    normal: '< 65 °C',
    attention: '≥ 70 °C — verificar ventiladores (FANs) e climatização do POP'
  },
  fan: {
    label: 'Ventoinhas (FAN)',
    short: 'Rotação (RPM) e estado operacional do módulo de ventilação da OLT.'
  },
  sfp: {
    label: 'Módulo Óptico SFP (OLT)',
    short: 'Telemetria do transceptor GPON/Uplink na OLT: potência TX emitida, RX agregada, temperatura, tensão (V) e corrente.'
  },
  'act / ina / tot': {
    label: 'ONUs Ativas / Inativas / Total',
    short: 'ACT = operacionais | INA/INV = desligadas/sem sinal ou inválidas | TOT = total provisionado na porta (máx. 128 por PON GPON).'
  },
  rxload: {
    label: 'Carga RX / TX da Interface',
    short: 'Percentual de ocupação instantânea de banda em relação à capacidade nominal da porta.'
  },
  txload: {
    label: 'Carga TX da Interface',
    short: 'Percentual de utilização no sentido de saída da interface.'
  },
  latência: {
    label: 'Latência ICMP (ms)',
    short: 'Tempo de resposta de ping até o IP de gerência da OLT.',
    normal: '< 100 ms',
    attention: '> 100 ms (ritmo reduzido) | > 180 ms (proteção automática)'
  },
  perda: {
    label: 'Perda de Pacotes ICMP (%)',
    short: 'Percentual de falhas nas últimas 10 sondagens de ping.',
    normal: '0%',
    attention: '> 20% dispara proteção contra sobrecarga/instabilidade'
  },
  disponibilidade: {
    label: 'Disponibilidade (%)',
    short: 'Percentual de sucesso nas sondagens ICMP desde a abertura da sessão atual.'
  },
  uptime: {
    label: 'Uptime da OLT',
    short: 'Tempo contínuo desde a última reinicialização física do equipamento.'
  },
  eta: {
    label: 'Tempo Restante Estimado (ETA)',
    short: 'Estimativa dinâmica calculada com média móvel exponencial do tempo real por OLT e por porta PON.'
  },
  sobrecarga: {
    label: 'Detector de Sobrecarga',
    short: 'Protege as OLTs contra congestionamento: reduz ritmo em CPU ≥ 70% / latência > 100 ms e pausa background por 90s se CPU ≥ 85% sustentada, latência > 180 ms, perda > 20% ou 2 erros consecutivos de VTY (recupera automaticamente após o cooldown).'
  },
  snmp: {
    label: 'Coleta Híbrida SNMP (UDP/161)',
    short: 'Lê CPU, memória, temperatura e alterações de estado das ONUs direto via UDP sem gastar sessões SSH/VTY; cai automaticamente para SSH se indisponível.'
  },
  repouso: {
    label: 'Repouso Automático por Inatividade',
    short: 'Após o tempo configurado sem interação, pausa consultas periódicas e encerra sessões SSH para poupar as OLTs; retoma em 1 clique sem pedir senha.'
  },
  'atualização automática': {
    label: 'Ciclo Periódico Inteligente',
    short: 'Mantém os dados em dia em segundo plano e pausa automaticamente sempre que você estiver interagindo ou provisionando.'
  },
  status: {
    label: 'Estado da ONU na OLT',
    short: 'ACTIVE = online e trafegando | INACTIVE = sem sinal / desligada | INVALID = serial incompatível ou erro de provisão.'
  },
  'flow profile': {
    label: 'Flow Profile',
    short: 'Define as regras de encapsulamento Bridge/Router, VLANs e mapeamento GEM aplicados à ONU.'
  },
  vlan: {
    label: 'VLAN Translation Profile',
    short: 'Regra de tradução/tagueamento de VLAN aplicada na(s) porta(s) Ethernet UNI da ONU.'
  },
  blacklist: {
    label: 'Blacklist GPON',
    short: 'Lista de seriais bloqueados na OLT (ex.: DUPLICATED SERIAL). Impede ativação normal até remover o conflito.'
  },
  'lan state': {
    label: 'Porta LAN / UNI da ONU',
    short: 'Estado físico da porta Ethernet entre a ONU e o roteador/equipamento do cliente.',
    detail: 'Mostra se há cabo conectado, a velocidade negociada (1 Gbps / 100 Mbps / 10 Mbps) e o duplex (Full vs Half).',
    normal: 'Enabled • Gigabit / 100BaseT Full Duplex',
    attention: 'Sem link (cabo desconectado/roteador desligado), Half Duplex ou 10 Mbps (cabo ruim)'
  },
  'assimetria óptica': {
    label: 'Assimetria Óptica (|RSSI - RX|)',
    short: 'Diferença absoluta entre o sinal RX medido na ONU (1490 nm) e o RSSI medido na OLT (1310 nm).',
    detail: 'Como 1310 nm sofre mais com macrocurvaturas e conectores sujos que 1490 nm, diferenças ≥ 4,5 dB costumam apontar dobra ou conector defeituoso antes mesmo do cliente cair.',
    normal: '< 4,5 dB',
    attention: '≥ 4,5 dB'
  },
  'tr-069': {
    label: 'Perfil TR-069',
    short: 'Perfil ACS/CWMP vinculado à ONU para provisionamento ou telemetria remota L3.'
  },
  'saúde da onu': {
    label: 'Índice de Saúde Automático',
    short: 'Correlação automática de estado, queda, sinal óptico RX/RSSI, assimetria, link LAN, erros BIP8/FEC/OMCI, Flow Profile e MACs aprendidos.'
  },
  'delta ao vivo': {
    label: 'Comparação ao Vivo (Delta)',
    short: 'Mede a variação exata dos contadores GPON e pacotes GEM entre a leitura anterior e uma nova coleta imediata na OLT.'
  }
};

const warnedUnknown = new Set<string>();

export function lookupTerm(name: string): GlossaryEntry {
  const raw = String(name || '').trim();
  const key = raw.toLowerCase().replace(/\s*\(\d+\)\s*$/, '').trim();
  if (GLOSSARY[key]) return GLOSSARY[key];

  // Fuzzy containment match
  for (const [k, entry] of Object.entries(GLOSSARY)) {
    if (key.includes(k) || k.includes(key)) {
      return entry;
    }
  }

  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV && raw && !warnedUnknown.has(key)) {
    warnedUnknown.add(key);
    console.warn(`[Glossary] Termo sem entrada específica: "${raw}"`);
  }

  return {
    label: raw || 'Métrica',
    short: 'Contador reportado pela OLT (sem descrição estendida cadastrada).'
  };
}
