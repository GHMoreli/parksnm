/**
 * Parks Fiberlink CLI (Read-Only + Validated Provisioning) & Security Blocker
 * Validated against Fiberlink 40016 (System Version 1.1.2)
 */

const BLOCKED_COMMAND_PATTERNS = [
  /^\s*reload\b/i,
  /\breload\b/i,
  /^\s*reboot\b/i,
  /^\s*reset\b/i,
  /^\s*erase\b/i,
  /\bwrite\s+erase\b/i,
  /^\s*format\b/i,
  /^\s*default\b/i,
  /^\s*shutdown\b/i
];

function isBlockedCommand(cmdLine) {
  if (!cmdLine || typeof cmdLine !== 'string') return false;
  const clean = cmdLine.trim();
  if (!clean) return false;
  return BLOCKED_COMMAND_PATTERNS.some((rx) => rx.test(clean));
}

const PARKS_SUMMARY_COMMANDS = [
  'show inventory',
  'show version',
  'show uptime',
  'show cpu',
  'show memory',
  'show temperature',
  'show fan',
  'show sfp',
  'show gpon onu summary',
  'show gpon onu unconfigured',
  'show gpon profile flow',
  'show gpon profile vlan-translation',
  'show gpon profile bandwidth',
  'show gpon profile ethernet',
  'show vlan',
  'show gpon blacklist',
  'show interface',
  'show gpon onu'
];

// Comandos de dados que mudam raramente (perfis, VLANs, inventário): coletados só a cada ~6h.
const PARKS_PROFILE_COMMANDS = [
  'show inventory',
  'show version',
  'show gpon profile flow',
  'show gpon profile vlan-translation',
  'show gpon profile bandwidth',
  'show gpon profile ethernet',
  'show vlan',
  'show gpon blacklist'
];

// Resumo leve: apenas o que muda com frequência (CPU, SFPs, contadores PON, índice de ONUs, tráfego).
const PARKS_LIGHT_COMMANDS = PARKS_SUMMARY_COMMANDS.filter((c) => !PARKS_PROFILE_COMMANDS.includes(c));

// Coleta periódica sutil anti-sobrecarga (5 comandos rápidos, sem dumps extensos de onu/interface/sfp).
const PARKS_SUBTLE_COMMANDS = [
  'show cpu',
  'show memory',
  'show gpon onu summary',
  'show gpon onu unconfigured',
  'show gpon blacklist'
];

const PARKS_MACROS = [
  { label: 'Resumo GPON', cmd: 'show gpon onu summary\n' },
  { label: 'SFPs', cmd: 'show sfp\n' },
  { label: 'Interfaces', cmd: 'show interface\n' },
  { label: 'CPU / Mem', cmd: 'show cpu\nshow memory\n' },
  { label: 'Temp / Fan', cmd: 'show temperature\nshow fan\n' },
  { label: 'Uptime', cmd: 'show uptime\n' },
  { label: 'Flow Profiles', cmd: 'show gpon profile flow\n' },
  { label: 'VLANs', cmd: 'show vlan\n' },
  { label: 'Blacklist', cmd: 'show gpon blacklist\n' },
  { label: 'Não Prov.', cmd: 'show gpon onu unconfigured\n' }
];

function stripNoise(raw) {
  return String(raw || '')
    .replace(/\x1b\[[0-9;?<=>!]*[\x20-\x2f]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[=>()]|\x00/g, '')
    .replace(/\r/g, '')
    .replace(/[ \t]*--More--[ \t]*/gi, '');
}

function parseFlowProfiles(text) {
  const lines = stripNoise(text).split('\n');
  const profiles = [];
  let current = null;
  let lastNonTableLine = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^Index\s*\|\s*Type\s*\|/i.test(trimmed)) {
      if (lastNonTableLine) {
        current = { name: lastNonTableLine, rules: [] };
        profiles.push(current);
      }
      lastNonTableLine = null;
      continue;
    }

    if (/^[-\s+]+$/.test(trimmed)) continue;

    if (current && /^\d+\s*\|/.test(trimmed)) {
      const cols = trimmed.split('|').map((c) => c.trim());
      current.rules.push({
        index: parseInt(cols[0], 10) || 0,
        type: cols[1] || '',
        vlan: cols[2] || '',
        cos: cols[3] || '-',
        encryption: cols[4] || '',
        downstream: cols[5] || '0',
        bandwidthName: cols[6] || '',
        shared: cols[7] || '',
        pbmpPorts: cols[8] || ''
      });
      continue;
    }

    if (!trimmed.includes('|') && !/^%/.test(trimmed)) {
      lastNonTableLine = trimmed.replace(/:$/, '');
    }
  }

  return profiles;
}

function parseVlanProfiles(text) {
  const lines = stripNoise(text).split('\n');
  const profiles = [];
  let current = null;
  let lastHeader = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^Index\s*\|\s*Mode\s*\|/i.test(trimmed)) {
      if (lastHeader) {
        current = { name: lastHeader, rules: [] };
        profiles.push(current);
      }
      lastHeader = null;
      continue;
    }

    if (/^[-\s+]+$/.test(trimmed)) continue;

    if (current && /^\d+\s*\|/.test(trimmed)) {
      const cols = trimmed.split('|').map((c) => c.trim());
      current.rules.push({
        index: parseInt(cols[0], 10) || 0,
        mode: cols[1] || '',
        vlanX: cols[2] || '-',
        vlanC: cols[3] || '-',
        filterPrio: cols[4] || '-',
        vlanPrio: cols[5] || '-',
        action: cols[6] || ''
      });
      continue;
    }

    if (!trimmed.includes('|') && !/^%/.test(trimmed)) {
      lastHeader = trimmed.replace(/:$/, '');
    }
  }

  return profiles;
}

function parseBandwidthProfiles(text) {
  const lines = stripNoise(text).split('\n');
  const list = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^Name\s*\|/i.test(trimmed) || /^[-\s+]+$/.test(trimmed)) continue;
    const cols = trimmed.split('|').map((c) => c.trim());
    if (cols.length >= 5) {
      list.push({
        name: cols[0],
        type: cols[1],
        fixedKbps: parseInt(cols[2], 10) || 0,
        assuredKbps: parseInt(cols[3], 10) || 0,
        maximumKbps: parseInt(cols[4], 10) || 0
      });
    }
  }
  return list;
}

function parseEthernetProfiles(text) {
  const lines = stripNoise(text).split('\n');
  const list = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^Name\s*\|/i.test(trimmed) || /^[-\s+]+$/.test(trimmed)) continue;
    const cols = trimmed.split('|').map((c) => c.trim());
    if (cols.length >= 4) {
      list.push({
        name: cols[0],
        autonegotiation: cols[1],
        speed: cols[2],
        duplex: cols[3]
      });
    }
  }
  return list;
}

function parseVlans(text) {
  const m = stripNoise(text).match(/Existing VLANs:\s*(.+)/i);
  if (!m) return [];
  return m[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBlacklist(text) {
  const lines = stripNoise(text).split('\n');
  const list = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^ONU blacklist/i.test(trimmed) || /^Slot\s*\|/i.test(trimmed) || /^[-\s+]+$/.test(trimmed)) {
      continue;
    }
    const cols = trimmed.split('|').map((c) => c.trim());
    if (cols.length >= 3 && /^\d+$/.test(cols[0])) {
      list.push({
        slot: cols[0],
        port: cols[1],
        serial: cols[2],
        cause: cols[3] || ''
      });
    }
  }
  return list;
}

function parseInterfaces(text) {
  const lines = stripNoise(text).split('\n');
  const list = [];
  let cur = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let m = trimmed.match(/^Interface\s+(\S+)\s+is\s+(\S+),\s+line protocol is\s+(\S+)/i);
    if (m) {
      if (cur) list.push(cur);
      cur = {
        iface: m[1],
        adminStatus: m[2].toLowerCase(),
        lineProtocol: m[3].toLowerCase(),
        speed: null,
        mtu: null,
        hwAddr: null,
        inputRateKbps: 0,
        inputPps: 0,
        rxLoadPct: 0,
        inputDropped: 0,
        inputErrors: 0,
        outputRateKbps: 0,
        outputPps: 0,
        txLoadPct: 0,
        outputErrors: 0,
        upFor: null
      };
      continue;
    }

    if (!cur) continue;
    if ((m = trimmed.match(/\bmtu\s+(\d+)/i))) cur.mtu = parseInt(m[1], 10);
    else if ((m = trimmed.match(/^HWaddr:\s*(\S+)/i))) cur.hwAddr = m[1];
    else if ((m = trimmed.match(/\bspeed-(\S+)\s+(\S+)/i))) cur.speed = `${m[1]} ${m[2]}`;
    else if ((m = trimmed.match(/^input rate\s+(\d+)\s+Kbps,\s+(\d+)\s+pps,\s+rxload\s+(\d+)%/i))) {
      cur.inputRateKbps = parseInt(m[1], 10);
      cur.inputPps = parseInt(m[2], 10);
      cur.rxLoadPct = parseInt(m[3], 10);
    } else if ((m = trimmed.match(/^input packets\s+\d+,\s+bytes\s+\d+,\s+dropped\s+(\d+)/i))) {
      cur.inputDropped = parseInt(m[1], 10);
    } else if ((m = trimmed.match(/^input errors\s+(\d+)/i))) {
      cur.inputErrors = parseInt(m[1], 10);
    } else if ((m = trimmed.match(/^output rate\s+(\d+)\s+Kbps,\s+(\d+)\s+pps,\s+txload\s+(\d+)%/i))) {
      cur.outputRateKbps = parseInt(m[1], 10);
      cur.outputPps = parseInt(m[2], 10);
      cur.txLoadPct = parseInt(m[3], 10);
    } else if ((m = trimmed.match(/^output errors\s+(\d+)/i))) {
      cur.outputErrors = parseInt(m[1], 10);
    } else if ((m = trimmed.match(/^Line protocol is up for\s+(.+)$/i))) {
      cur.upFor = m[1].trim();
    }
  }
  if (cur) list.push(cur);
  return list;
}

function parseIphostBlockLine(line, targetObj) {
  if (!line || !targetObj) return;
  const trimmed = String(line).trim();
  const ipm = trimmed.match(/\bIP\s+Address\s+(\d+\.\d+\.\d+\.\d+)(?:\/(\d{1,2}))?/i);
  if (ipm) {
    targetObj.iphost = ipm[1];
    if (ipm[2]) targetObj.iphostCidr = ipm[2];
    return;
  }
  const gwm = trimmed.match(/\bGateway\s+(\d+\.\d+\.\d+\.\d+)/i);
  if (gwm) {
    targetObj.iphostGw = gwm[1];
    return;
  }
  const macm = trimmed.match(/\bWAN\s+MAC:\s*([0-9a-fA-F:.-]{11,17})/i);
  if (macm) {
    targetObj.wanMac = macm[1].toUpperCase();
    return;
  }
  const bareIp = trimmed.match(/^(\d+\.\d+\.\d+\.\d+)(?:\/(\d{1,2}))?$/);
  if (bareIp) {
    targetObj.iphost = bareIp[1];
    if (bareIp[2]) targetObj.iphostCidr = bareIp[2];
  }
}

function parseOnuConfigs(text, fallbackIface = null) {
  const lines = stripNoise(text).split('\n');
  const list = [];
  let currentIface = fallbackIface;
  let cur = null;
  let subMode = '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let m = trimmed.match(/^Interface\s+(gpon\d+\/\d+)\s*$/i);
    if (m) {
      currentIface = m[1];
      subMode = '';
      continue;
    }

    let aliasMatch = trimmed.match(/^(\d+)-(.+?)\s*\(([a-zA-Z0-9_-]+)\):$/);
    if (!aliasMatch) {
      const noAlias = trimmed.match(/^(\d+)-([a-zA-Z0-9_-]+):$/);
      if (noAlias) {
        aliasMatch = [noAlias[0], noAlias[1], '', noAlias[2]];
      }
    }
    if (aliasMatch) {
      if (cur) list.push(cur);
      cur = {
        onuIndex: parseInt(aliasMatch[1], 10),
        alias: aliasMatch[2].trim(),
        serial: aliasMatch[3].trim(),
        iface: currentIface || '',
        iphost: '',
        iphostCidr: '',
        iphostGw: '',
        wanMac: '',
        flowProfile: '',
        vlanProfiles: {},
        ethernetProfiles: {},
        tr069Profile: ''
      };
      subMode = '';
      continue;
    }

    if (!cur) continue;
    if ((m = trimmed.match(/^IPHOST:\s*(.*)$/i))) {
      subMode = 'iphost';
      if (m[1].trim()) parseIphostBlockLine(m[1], cur);
    } else if ((m = trimmed.match(/^Flow profile:\s*(.*)$/i))) {
      cur.flowProfile = m[1].trim();
      subMode = '';
    } else if (/^Ports VLAN translation profile:/i.test(trimmed)) {
      subMode = 'vlan';
    } else if (/^Ports Ethernet profile:/i.test(trimmed)) {
      subMode = 'eth';
    } else if ((m = trimmed.match(/^TR-069 profile:\s*(.*)$/i))) {
      cur.tr069Profile = m[1].trim();
      subMode = '';
    } else if ((m = trimmed.match(/^(\d+):\s*(.+)$/))) {
      if (subMode === 'vlan') cur.vlanProfiles[m[1]] = m[2].trim();
      else if (subMode === 'eth') cur.ethernetProfiles[m[1]] = m[2].trim();
      else if (subMode === 'iphost') parseIphostBlockLine(m[2], cur);
    }
  }
  if (cur) list.push(cur);
  return list;
}

function parsePonSummary(text) {
  const ponSummary = [];
  for (const line of stripNoise(text).split('\n')) {
    const m = line
      .trim()
      .match(
        /^(gpon\d+\/\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*$/i
      );
    if (m) {
      ponSummary.push({
        iface: m[1].trim(),
        act: parseInt(m[2], 10),
        pen: parseInt(m[3], 10),
        ina: parseInt(m[4], 10),
        inv: parseInt(m[5], 10),
        dis: parseInt(m[6], 10),
        con: parseInt(m[7], 10),
        pro: parseInt(m[8], 10),
        tot: parseInt(m[9], 10)
      });
    }
  }
  return ponSummary;
}

function parseUnconfiguredOnus(text) {
  const unconfiguredOnus = [];
  for (const line of stripNoise(text).split('\n')) {
    const m = line.trim().match(/^(gpon\d+\/\d+)\s*\|\s*([a-zA-Z0-9_-]{6,20})\s*\|\s*(.*)$/i);
    if (m && !/^(Interface|INT)/i.test(m[1])) {
      unconfiguredOnus.push({
        iface: m[1].trim(),
        serial: m[2].trim(),
        model: (m[3] || '').trim() || '--'
      });
    }
  }
  return unconfiguredOnus;
}

function parseSummaryBundle(byCommand) {
  const get = (cmd) => stripNoise(byCommand[cmd] || '');

  const inventory = { productId: null, hwId: null, hwSerial: null };
  for (const line of get('show inventory').split('\n')) {
    const t = line.trim();
    let m;
    if ((m = t.match(/^Product ID\s*:\s*(.+)$/i))) inventory.productId = m[1].trim();
    else if ((m = t.match(/^HW ID\s*:\s*(.+)$/i))) inventory.hwId = m[1].trim();
    else if ((m = t.match(/^HW Serial#?:?\s*:\s*(.+)$/i))) inventory.hwSerial = m[1].trim();
  }

  const version = { hardwareRevision: null, bootVersion: null, systemVersion: null };
  for (const line of get('show version').split('\n')) {
    const t = line.trim();
    let m;
    if ((m = t.match(/^Hardware Revision\s*:\s*(.+)$/i))) version.hardwareRevision = m[1].trim();
    else if ((m = t.match(/^Boot Version\s*:\s*(.+)$/i))) version.bootVersion = m[1].trim();
    else if ((m = t.match(/^System Version\s*:\s*(.+)$/i))) version.systemVersion = m[1].trim();
  }

  const uptime = { uptime: null, idleTime: null };
  for (const line of get('show uptime').split('\n')) {
    const t = line.trim();
    let m;
    if ((m = t.match(/^uptime\s*:\s*(.+)$/i))) uptime.uptime = m[1].trim();
    else if ((m = t.match(/^idle time\s*:\s*(.+)$/i))) uptime.idleTime = m[1].trim();
  }

  const cpu = {
    fiveSec: null,
    oneMin: null,
    fiveMin: null,
    machine: null,
    chipset: null,
    busClock: null,
    coreClock: null
  };
  for (const line of get('show cpu').split('\n')) {
    const t = line.trim();
    let m;
    if (
      (m = t.match(
        /CPU utilization for five seconds:\s*([\d.]+)%;\s*one minute:\s*([\d.]+)%;\s*five minutes:\s*([\d.]+)%/i
      ))
    ) {
      cpu.fiveSec = parseFloat(m[1]);
      cpu.oneMin = parseFloat(m[2]);
      cpu.fiveMin = parseFloat(m[3]);
    } else if ((m = t.match(/^machine\s*:\s*(.+)$/i))) cpu.machine = m[1].trim();
    else if ((m = t.match(/^chipset\s*:\s*(.+)$/i))) cpu.chipset = m[1].trim();
    else if ((m = t.match(/^bus clock\s*:\s*(.+)$/i))) cpu.busClock = m[1].trim();
    else if ((m = t.match(/^core clock\s*:\s*(.+)$/i))) cpu.coreClock = m[1].trim();
  }

  const memory = { totalKb: null, freeKb: null, usedKb: null, usedPct: null };
  for (const line of get('show memory').split('\n')) {
    const t = line.trim();
    let m;
    if ((m = t.match(/^MemTotal\s*:\s*(\d+)\s*kB/i))) memory.totalKb = parseInt(m[1], 10);
    else if ((m = t.match(/^MemFree\s*:\s*(\d+)\s*kB/i))) memory.freeKb = parseInt(m[1], 10);
    else if ((m = t.match(/^MemUsed\s*:\s*(\d+)\s*kB/i))) memory.usedKb = parseInt(m[1], 10);
  }
  if (memory.totalKb && memory.usedKb !== null) {
    memory.usedPct = Math.round((memory.usedKb / memory.totalKb) * 100);
  }

  const temperatures = [];
  for (const line of get('show temperature').split('\n')) {
    const m = line.trim().match(/^(Cabinet Unit \d+[^|]*)\|\s*([\d.-]+)\s*\|\s*(\S+)/i);
    if (m) {
      temperatures.push({ location: m[1].trim(), tempC: parseFloat(m[2]), status: m[3].trim() });
    }
  }

  const fans = [];
  let fanModuleStatus = null;
  for (const line of get('show fan').split('\n')) {
    const t = line.trim();
    let m;
    if ((m = t.match(/^(Fan \d+)\s*\|\s*(\d+)\s*\|\s*(\S+)/i))) {
      fans.push({ location: m[1].trim(), dutyCycle: parseInt(m[2], 10), status: m[3].trim() });
    } else if ((m = t.match(/^Fan Module\s*\|\s*(\S+)\s*\|\s*(\S+)/i))) {
      fanModuleStatus = `${m[1].trim()} (${m[2].trim()})`;
    }
  }

  const sfps = [];
  for (const line of get('show sfp').split('\n')) {
    const m = line
      .trim()
      .match(
        /^((?:10?giga-ethernet|giga-ethernet|ethernet|gpon)\d+\/\d+)\s*\|\s*([^|]*)\|\s*([\d.-]+)\s*\|\s*([^|]+)\|\s*(\S+)\s*$/i
      );
    if (m) {
      sfps.push({
        iface: m[1].trim(),
        pn: m[2].trim() || '--',
        tempC: parseFloat(m[3]),
        status: m[4].trim(),
        i2cBus: m[5].trim()
      });
    }
  }

  const ponSummary = parsePonSummary(get('show gpon onu summary'));
  const unconfiguredOnus = parseUnconfiguredOnus(get('show gpon onu unconfigured'));

  const flowProfiles = parseFlowProfiles(get('show gpon profile flow'));
  const vlanProfiles = parseVlanProfiles(get('show gpon profile vlan-translation'));
  const bandwidthProfiles = parseBandwidthProfiles(get('show gpon profile bandwidth'));
  const ethernetProfiles = parseEthernetProfiles(get('show gpon profile ethernet'));
  const vlans = parseVlans(get('show vlan'));
  const blacklist = parseBlacklist(get('show gpon blacklist'));
  const interfaces = parseInterfaces(get('show interface'));
  const onuIndex = parseOnuConfigs(get('show gpon onu'));

  return {
    collectedAt: new Date().toISOString(),
    inventory,
    version,
    uptime,
    cpu,
    memory,
    temperatures,
    fans,
    fanModuleStatus,
    sfps,
    ponSummary,
    unconfiguredOnus,
    flowProfiles,
    flowProfileNames: flowProfiles.map((p) => p.name),
    vlanProfiles,
    vlanProfileNames: vlanProfiles.map((p) => p.name),
    bandwidthProfiles,
    ethernetProfiles,
    vlans,
    blacklist,
    interfaces,
    onuIndex
  };
}

function parsePortSfpDetail(text, iface) {
  const sfpDetail = {
    iface,
    connector: null,
    wavelength: null,
    bitRate: null,
    vendorName: null,
    pn: null,
    sn: null,
    tempC: null,
    voltageV: null,
    txPowerDbm: null,
    rxPowerDbm: null
  };

  for (const rawLine of stripNoise(text).split('\n')) {
    const line = rawLine.trim();
    let m;
    if ((m = line.match(/^Connector:\s*(.+)$/i))) sfpDetail.connector = m[1].trim();
    else if ((m = line.match(/^Laser Wavelength:\s*(.+)$/i))) sfpDetail.wavelength = m[1].trim();
    else if ((m = line.match(/^Nominal Bit Rate:\s*(.+)$/i))) sfpDetail.bitRate = m[1].trim();
    else if ((m = line.match(/^Name:\s*(.+)$/i))) sfpDetail.vendorName = m[1].trim();
    else if ((m = line.match(/^PN:\s*(.+)$/i))) sfpDetail.pn = m[1].trim();
    else if ((m = line.match(/^SN:\s*(.+)$/i))) sfpDetail.sn = m[1].trim();
    else if ((m = line.match(/^Temperature:\s*([\d.-]+)\s*C/i))) sfpDetail.tempC = parseFloat(m[1]);
    else if ((m = line.match(/^Supply Voltage:\s*([\d.-]+)\s*V/i))) sfpDetail.voltageV = parseFloat(m[1]);
    else if ((m = line.match(/^TX Output Power:\s*([\d.-]+)\s*dBm/i))) sfpDetail.txPowerDbm = parseFloat(m[1]);
    else if ((m = line.match(/^RX Input Power:\s*([\d.-]+)\s*dBm/i))) sfpDetail.rxPowerDbm = parseFloat(m[1]);
  }
  return sfpDetail;
}

function parsePortOnuStatus(text, iface) {
  const onus = [];
  let currentOnu = null;

  for (const rawLine of stripNoise(text).split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    let m;
    let hdr = line.match(/^(\d+)-(.+?)\s*\(([a-zA-Z0-9_-]+)\):$/);
    if (hdr) {
      if (currentOnu) onus.push(currentOnu);
      currentOnu = {
        onuIndex: parseInt(hdr[1], 10),
        alias: hdr[2].trim(),
        serial: hdr[3].trim(),
        iface,
        status: 'UNKNOWN',
        powerLevelDbm: null,
        rssiDbm: null
      };
    } else if ((hdr = line.match(/^(\d+)-([a-zA-Z0-9_-]+):$/))) {
      if (currentOnu) onus.push(currentOnu);
      currentOnu = {
        onuIndex: parseInt(hdr[1], 10),
        alias: '',
        serial: hdr[2].trim(),
        iface,
        status: 'UNKNOWN',
        powerLevelDbm: null,
        rssiDbm: null
      };
    } else if (currentOnu) {
      if ((m = line.match(/^Status\s*:\s*(.+)$/i))) {
        currentOnu.status = m[1].trim();
      } else if ((m = line.match(/^Power Level\s*:\s*(.+)$/i))) {
        const val = m[1].match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
        currentOnu.powerLevelDbm = val ? parseFloat(val[1]) : null;
      } else if ((m = line.match(/^RSSI\s*:\s*(.+)$/i))) {
        const val = m[1].match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
        currentOnu.rssiDbm = val ? parseFloat(val[1]) : null;
      }
    }
  }
  if (currentOnu) onus.push(currentOnu);
  return onus;
}

function parsePortOnuMacs(text) {
  const macs = [];
  for (const rawLine of stripNoise(text).split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^INDEX\s*\|/i.test(trimmed) || /^[-\s+]+$/.test(trimmed)) continue;
    const cols = trimmed.split('|').map((c) => c.trim());
    if (cols.length >= 6 && /^\d+$/.test(cols[0])) {
      macs.push({
        index: parseInt(cols[0], 10),
        mac: cols[1],
        vlan: cols[2],
        gemPort: cols[3],
        serial: cols[4],
        isStatic: /^YES$/i.test(cols[5])
      });
    }
  }
  return macs;
}

function parsePortDetailBundle(byCommand, iface, fallback = {}) {
  const sfpText = byCommand[`show interface ${iface} sfp`] || '';
  const statusText = byCommand[`show interface ${iface} onu status`] || '';
  const cfgText = byCommand[`show interface ${iface} onu`] || '';
  const macText = byCommand[`show interface ${iface} onu mac`] || '';
  const ifaceText = byCommand[`show interface ${iface}`] || '';

  const sfpDetail = parsePortSfpDetail(sfpText, iface);
  const statusList = parsePortOnuStatus(statusText, iface);
  const cfgList =
    !cfgText.trim() && Array.isArray(fallback?.onuConfigs)
      ? fallback.onuConfigs
      : parseOnuConfigs(cfgText, iface);
  const macList = parsePortOnuMacs(macText);
  const parsedIface = ifaceText.trim() ? parseInterfaces(ifaceText)[0] || null : null;
  const ifaceStats = parsedIface || fallback?.ifaceStats || null;

  const cfgBySerial = new Map();
  const cfgByIndex = new Map();
  for (const c of cfgList) {
    cfgBySerial.set(c.serial.toLowerCase(), c);
    cfgByIndex.set(c.onuIndex, c);
  }
  const macsBySerial = new Map();
  for (const m of macList) {
    const k = m.serial.toLowerCase();
    if (!macsBySerial.has(k)) macsBySerial.set(k, []);
    macsBySerial.get(k).push(m);
  }

  const seenSerials = new Set();
  const onus = statusList.map((u) => {
    const k = u.serial.toLowerCase();
    seenSerials.add(k);
    const cfg = cfgBySerial.get(k) || cfgByIndex.get(u.onuIndex);
    return {
      ...u,
      alias: cfg?.alias || u.alias || '',
      flowProfile: cfg?.flowProfile || '',
      vlanProfiles: cfg?.vlanProfiles || {},
      ethernetProfiles: cfg?.ethernetProfiles || {},
      iphost: cfg?.iphost || '',
      iphostCidr: cfg?.iphostCidr || '',
      iphostGw: cfg?.iphostGw || '',
      wanMac: cfg?.wanMac || '',
      tr069Profile: cfg?.tr069Profile || '',
      macs: macsBySerial.get(k) || []
    };
  });

  for (const cfg of cfgList) {
    const k = cfg.serial.toLowerCase();
    if (!seenSerials.has(k)) {
      onus.push({
        onuIndex: cfg.onuIndex,
        serial: cfg.serial,
        alias: cfg.alias || '',
        iface,
        status: 'UNKNOWN',
        powerLevelDbm: null,
        rssiDbm: null,
        flowProfile: cfg.flowProfile || '',
        vlanProfiles: cfg.vlanProfiles || {},
        ethernetProfiles: cfg.ethernetProfiles || {},
        iphost: cfg.iphost || '',
        iphostCidr: cfg.iphostCidr || '',
        iphostGw: cfg.iphostGw || '',
        wanMac: cfg.wanMac || '',
        tr069Profile: cfg.tr069Profile || '',
        macs: macsBySerial.get(k) || []
      });
    }
  }

  onus.sort((a, b) => a.onuIndex - b.onuIndex);

  let act = 0;
  let ina = 0;
  let inv = 0;
  let criticalRx = 0;
  let rxSum = 0;
  let rxCount = 0;
  let rssiSum = 0;
  let rssiCount = 0;

  for (const u of onus) {
    if (/INACTIVE/i.test(u.status)) ina++;
    else if (/INVALID/i.test(u.status)) inv++;
    else if (/^ACTIVE/i.test(u.status)) act++;
    if (u.powerLevelDbm !== null) {
      rxSum += u.powerLevelDbm;
      rxCount++;
      if (u.powerLevelDbm < -28 || u.powerLevelDbm > -7) criticalRx++;
    }
    if (u.rssiDbm !== null) {
      rssiSum += u.rssiDbm;
      rssiCount++;
    }
  }

  return {
    collectedAt: new Date().toISOString(),
    iface,
    sfpDetail,
    ifaceStats,
    macTable: macList,
    stats: {
      act,
      ina,
      inv,
      criticalRx,
      avgPowerLevelDbm: rxCount > 0 ? +(rxSum / rxCount).toFixed(2) : null,
      avgRssiDbm: rssiCount > 0 ? +(rssiSum / rssiCount).toFixed(2) : null
    },
    onus
  };
}

function parseLanPortLine(portStr, descStr) {
  const port = parseInt(portStr, 10);
  const raw = String(descStr || '').trim();
  const adminState = /\benabled\b/i.test(raw)
    ? 'Enabled'
    : /\bdisabled\b/i.test(raw)
    ? 'Disabled'
    : '';
  const statusUnknown = /\bunknown\b/i.test(raw);
  let speedMbps = null;
  if (/gigabit|1000\s*base|1000m/i.test(raw)) speedMbps = 1000;
  else if (/100\s*base|fast\s*ethernet|100m/i.test(raw)) speedMbps = 100;
  else if (/10\s*base|10m/i.test(raw)) speedMbps = 10;

  let duplex = null;
  if (/\bfull\s*duplex\b/i.test(raw)) duplex = 'Full';
  else if (/\bhalf\s*duplex\b/i.test(raw)) duplex = 'Half';

  const explicitDown = /\b(disabled|down|no[\s_-]*link|disconnected|los|unplugged)\b/i.test(raw);
  const explicitUp = speedMbps !== null || duplex !== null || /\blink[\s_-]*up\b|\bconnected\b/i.test(raw);
  const linkUp = statusUnknown ? null : !explicitDown && explicitUp;

  const linkState = statusUnknown
    ? 'Não reportado (OMCI)'
    : explicitDown
    ? /disabled/i.test(raw)
      ? 'Desabilitada'
      : 'Sem Link (Down)'
    : speedMbps
    ? `${speedMbps === 1000 ? '1 Gbps' : `${speedMbps} Mbps`}${duplex ? ` ${duplex}` : ''}`
    : raw || '--';

  return { port, adminState, linkState, speedMbps, duplex, linkUp, statusUnknown, raw };
}

function getCounterNum(counters, rx) {
  let sum = 0;
  let found = false;
  for (const c of counters || []) {
    if (rx.test(c.name || '')) {
      const n = Number(String(c.value || '').replace(/[^\d.-]/g, ''));
      if (Number.isFinite(n)) {
        sum += n;
        found = true;
      }
    }
  }
  return found ? sum : 0;
}

function interpretDeactivationReason(reason) {
  const r = String(reason || '').trim();
  if (!r || /^none$/i.test(r)) return null;
  if (/dying[\s_-]*gasp|\bdg\b/i.test(r)) {
    return 'Falta de energia no imóvel (Dying Gasp). Confirmar fonte/tomada antes de enviar técnico.';
  }
  if (/losi|lofi|onu[\s_-]*alarm|\blos\b/i.test(r)) {
    return 'Perda de sinal óptico (fibra rompida, conector desconectado ou atenuação extrema no drop/CTO).';
  }
  if (/sfi|sdi|ber/i.test(r)) {
    return 'Degradação grave de sinal óptico (alta taxa de erro). Limpar conector APC e conferir dobras.';
  }
  if (/deactiv|admin|disable|rogue|sn/i.test(r)) {
    return 'ONU desativada administrativamente ou por conflito/regra na OLT.';
  }
  return `Motivo reportado pela OLT (${r}): verificar alimentação elétrica e continuidade óptica.`;
}

function buildLosAnalysis({
  summary = {},
  info = {},
  tracker = null,
  ponContext = null,
  isInactive = false,
  isInvalid = false,
  isActive = false
}) {
  // Nunca exibir LOS Fixa ou alerta de bloqueio se a ONU já está ACTIVE e operando normalmente
  if (isActive) {
    return null;
  }

  const sameOltBlacklist = Array.isArray(tracker?.sameOltBlacklist)
    ? tracker.sameOltBlacklist
    : tracker?.oltId
    ? (tracker?.blacklist || []).filter((b) => b.oltId === tracker.oltId)
    : tracker?.blacklist || [];
  const otherOltBlacklist = Array.isArray(tracker?.otherOltBlacklist)
    ? tracker.otherOltBlacklist
    : tracker?.oltId
    ? (tracker?.blacklist || []).filter((b) => b.oltId !== tracker.oltId)
    : [];

  const hasSameOltBlacklist = sameOltBlacklist.length > 0;
  const isDisabledSn = /^yes$/i.test(String(info.disabledDueToSn || '').trim());
  const otherLocs = Array.isArray(ponContext?.sameSerialOtherLocations) ? ponContext.sameSerialOtherLocations : [];
  const unconfHits = Array.isArray(ponContext?.unconfiguredMatches) ? ponContext.unconfiguredMatches : [];
  const reason = String(info.deactivationReason || '').trim();
  const hasMassOutage = Boolean(ponContext?.possibleMassOutage);
  const isDyingGasp = /dying[\s_-]*gasp|\bdg\b/i.test(reason);

  if (!hasSameOltBlacklist && !isDisabledSn && !isInactive && !isInvalid) {
    return null;
  }

  const conflictTargets = [
    ...otherLocs.map((l) => ({
      oltId: l.oltId,
      oltName: l.oltName,
      iface: l.iface,
      status: l.status || 'INDEX',
      alias: l.alias || ''
    })),
    ...unconfHits.map((u) => ({
      oltId: u.oltId,
      oltName: u.oltName,
      iface: u.iface,
      status: 'UNCONFIGURED',
      alias: ''
    }))
  ];

  if (hasSameOltBlacklist || isDisabledSn) {
    const bk = sameOltBlacklist[0];
    return {
      category: 'DISABLED_OR_BLACKLIST',
      severity: 'critical',
      title: 'ONU bloqueada / desabilitada nesta OLT (LOS Fixa - O7)',
      summary: bk
        ? `Serial na Blacklist desta OLT (${bk.oltName} — slot ${bk.slot} / porta ${bk.port}: ${bk.cause || 'DUPLICATED SERIAL'}). A OLT suspende o laser da ONU (Disable Serial) causando LOS fixa.`
        : 'Esta OLT marcou a ONU como desabilitada na aquisição de serial (Disable Serial), mantendo o laser desligado (LOS fixa).',
      steps: [
        conflictTargets.length > 0
          ? 'Remover cadastros duplicados deste serial nas outras OLTs/PONs em 1 clique (#74).'
          : 'Conferir se não há outro equipamento com mesmo serial na rede.',
        'Executar "Remover da Blacklist / Reabilitar ONU (gpon enable-onu)" para liberar o laser óptico.',
        'Aguardar 10s e atualizar para confirmar subida como ACTIVE.'
      ],
      canEnableOnu: true,
      canUpdateStatus: true,
      canLocateLive: true,
      conflictTargets
    };
  }

  if (hasMassOutage && (isInactive || isInvalid)) {
    return {
      category: 'MASS_PON_OUTAGE',
      severity: 'critical',
      title: 'Possível rompimento massivo na PON / ramal',
      summary: `${ponContext.inactiveOnus}/${ponContext.totalOnus} ONUs inativas nesta porta (${ponContext.inactivePct}%)${
        ponContext.recentDropsSamePon >= 5 ? ` • ${ponContext.recentDropsSamePon} quedas recentes nos últimos 30 min` : ''
      }${ponContext.sfpTxPowerDbm !== null ? ` • SFP TX: ${ponContext.sfpTxPowerDbm} dBm` : ''}.`,
      steps: [
        'Conferir se o SFP/patch cord da PON na OLT está íntegro e com TX acima de +1,5 dBm.',
        'Confirmar com clientes vizinhos da mesma porta PON — indício forte de rompimento de splitter/CTO ou fibra tronco.',
        'Se for queda elétrica regional (vários Dying Gasp), confirmar energia no bairro.'
      ],
      canEnableOnu: false,
      canUpdateStatus: true,
      canLocateLive: false,
      conflictTargets
    };
  }

  if ((otherLocs.length > 0 || unconfHits.length > 0 || otherOltBlacklist.length > 0) && (isInactive || isInvalid)) {
    const locDesc = otherLocs.map((l) => `${l.oltName} ${l.iface} (${l.status})`).join(', ');
    const unconfDesc = unconfHits.map((u) => `${u.oltName} ${u.iface} (DESPROVISIONADA)`).join(', ');
    const otherBlDesc = otherOltBlacklist.map((b) => `Blacklist em ${b.oltName} (${b.slot}/${b.port})`).join(', ');
    return {
      category: 'CONFLICT_OTHER_OLT',
      severity: 'critical',
      title: 'ONU inativa aqui com ocorrência em outra OLT / porta PON',
      summary: `Encontrada também em: ${[locDesc, unconfDesc, otherBlDesc].filter(Boolean).join(' • ')}.`,
      steps: [
        otherLocs.length > 0
          ? 'Use "Remover duplicatas de todas as OLTs (#74)" se a ONU foi migrada ou ficou cadastrada em outra OLT.'
          : 'Conferir em qual porta PON o cliente está conectado fisicamente.',
        otherOltBlacklist.length > 0
          ? 'Use "Remover da Blacklist em todas as OLTs" para limpar bloqueios em outras OLTs.'
          : 'Caso tenha subido em Desprovisionadas em outra porta PON, provisione na porta correta e limpe a antiga.',
        'Se continuar offline nesta porta, reabilite com gpon enable-onu.'
      ],
      canEnableOnu: true,
      canUpdateStatus: true,
      canLocateLive: true,
      conflictTargets
    };
  }

  if (isInactive && isDyingGasp) {
    return {
      category: 'DYING_GASP_POWER',
      severity: 'warn',
      title: 'ONU offline por falta de energia elétrica (Dying Gasp)',
      summary: 'A ONU enviou quadro Dying Gasp antes de apagar — o sinal óptico estava normal antes da queda de energia.',
      steps: [
        'Confirmar com o cliente se o equipamento está ligado na tomada e se a fonte (12V) acende.',
        'Evite abrir chamado de fibra/fusão sem validar alimentação local.'
      ],
      canEnableOnu: false,
      canUpdateStatus: true,
      canLocateLive: false,
      conflictTargets
    };
  }

  const lastRxStr =
    tracker?.lastKnownRxDbm !== null && tracker?.lastKnownRxDbm !== undefined
      ? `Último RX conhecido antes da queda: ${tracker.lastKnownRxDbm} dBm.`
      : 'Sem leitura óptica recente antes da queda.';
  const ponStr =
    ponContext && ponContext.totalOnus > 0
      ? `Na porta ${summary.iface || 'GPON'}, ${ponContext.activeOnus}/${ponContext.totalOnus} ONUs vizinhas estão ACTIVE.`
      : '';

  return {
    category: 'INDIVIDUAL_FIBER_LOS',
    severity: 'critical',
    title: isInvalid ? 'ONU INVALID / falha de autenticação ou LOS fixa' : 'LOS individual na fibra / drop do cliente',
    summary: `${ponStr} ${lastRxStr} Motivo OLT: ${reason || (isInvalid ? 'INVALID' : 'INACTIVE')}.`.trim(),
    steps: [
      'Solicitar ao cliente/técnico conferir conector verde APC na ONU e acoplador na PTO (sujeira, dobra ou encaixe frouxo).',
      'Se a ONU for reutilizada ou removida recentemente de outra OLT, tentar "Reabilitar ONU (gpon enable-onu)" para tirar do modo O7.',
      'Usar "Procurar nas 12 OLTs ao vivo" caso o cabo drop tenha sido manobrado em outra porta/PON.'
    ],
    canEnableOnu: true,
    canUpdateStatus: true,
    canLocateLive: true,
    conflictTargets
  };
}

function evaluateOnuHealth({
  summary = {},
  config = null,
  info = {},
  performance = {},
  configErrors = '',
  macs = [],
  tracker = null,
  ponContext = null
} = {}) {
  let score = 100;
  const findings = [];
  const statusStr = String(summary.status || info.primaryStatus || '').toUpperCase();
  const isInactive = /INACTIVE/.test(statusStr);
  const isInvalid = /INVALID/.test(statusStr);
  const isActive = !isInactive && !isInvalid && /ACTIVE/.test(statusStr);

  const rx = typeof summary.powerLevelDbm === 'number' ? summary.powerLevelDbm : null;
  const rssi = typeof summary.rssiDbm === 'number' ? summary.rssiDbm : null;
  const opticalDeltaDb = rx !== null && rssi !== null ? +Math.abs(rssi - rx).toFixed(2) : null;
  const deactivationHint = interpretDeactivationReason(info.deactivationReason);
  const losAnalysis = buildLosAnalysis({
    summary,
    info,
    tracker,
    ponContext,
    isInactive,
    isInvalid,
    isActive
  });

  const sameOltBlacklist = Array.isArray(tracker?.sameOltBlacklist)
    ? tracker.sameOltBlacklist
    : tracker?.oltId
    ? (tracker?.blacklist || []).filter((b) => b.oltId === tracker.oltId)
    : tracker?.blacklist || [];

  // Aviso de Blacklist SOMENTE na mesma OLT e apenas quando afetar diretamente a ONU (!isActive)
  if (!isActive && sameOltBlacklist.length > 0) {
    score -= 50;
    const b = sameOltBlacklist[0];
    findings.push({
      severity: 'critical',
      code: 'BLACKLIST',
      title: 'Serial listado na Blacklist desta OLT',
      detail: `${b.oltName || 'OLT'} (slot ${b.slot} / porta ${b.port}) — ${b.cause || 'BLOQUEADA'}.`,
      action: 'Reabilitar ONU (gpon enable-onu) e remover eventuais duplicatas em outras OLTs.'
    });
  }

  if (isInactive) {
    score -= 55;
    findings.push({
      severity: 'critical',
      code: 'ONU_INACTIVE',
      title: `ONU Offline (${info.deactivationReason && info.deactivationReason !== 'None' ? info.deactivationReason : 'INACTIVE'})`,
      detail: deactivationHint || 'A ONU não está respondendo na porta PON neste momento.',
      action: 'Confirmar fonte ligada e sinal óptico no local.'
    });
  } else if (isInvalid) {
    score -= 45;
    findings.push({
      severity: 'critical',
      code: 'ONU_INVALID',
      title: 'ONU em estado INVALID',
      detail: 'Provisionada na OLT, porém sem autenticação/alcance GPON válido.',
      action: 'Conferir serial correto na etiqueta da ONU e se ela não subiu em outra porta.'
    });
  } else if (info.deactivationReason && !/^none$/i.test(info.deactivationReason) && deactivationHint) {
    findings.push({
      severity: 'info',
      code: 'LAST_DROP_REASON',
      title: `Histórico de última queda: ${info.deactivationReason}`,
      detail: deactivationHint
    });
  }

  if (rx !== null) {
    if (rx <= -28) {
      score -= 35;
      findings.push({
        severity: 'critical',
        code: 'RX_CRITICAL',
        title: `Sinal RX crítico (${rx} dBm)`,
        detail: 'Abaixo de -28 dBm há alto risco de quedas intermitentes e perda de pacotes.',
        action: 'Limpar conectores APC/UPC, revisar fusão na CTO ou dobras no cordão.'
      });
    } else if (rx <= -25.5) {
      score -= 15;
      findings.push({
        severity: 'warn',
        code: 'RX_WARN',
        title: `Sinal RX em atenção (${rx} dBm)`,
        detail: 'Faixa entre -25,5 e -28 dBm deixa pouca margem contra oscilações.',
        action: 'Avaliar limpeza de conector ou revisão de splitter se houver instabilidade.'
      });
    } else if (rx > -7) {
      score -= 15;
      findings.push({
        severity: 'warn',
        code: 'RX_SATURATION',
        title: `Possível saturação óptica (${rx} dBm)`,
        detail: 'Potência recebida acima de -7 dBm pode saturar o receptor da ONU.',
        action: 'Verificar necessidade de atenuador óptico.'
      });
    } else {
      findings.push({
        severity: 'ok',
        code: 'RX_OK',
        title: `Sinal RX saudável (${rx} dBm)`,
        detail: 'Potência downstream dentro da faixa ideal de operação.'
      });
    }
  }

  if (rssi !== null) {
    if (rssi <= -30) {
      score -= 25;
      findings.push({
        severity: 'critical',
        code: 'RSSI_CRITICAL',
        title: `RSSI crítico na OLT (${rssi} dBm)`,
        detail: 'Retorno upstream muito fraco chegando no SFP da OLT.',
        action: 'Inspecionar laser TX da ONU, conector na ONU e emendas no caminho.'
      });
    } else if (rssi <= -27.5) {
      score -= 12;
      findings.push({
        severity: 'warn',
        code: 'RSSI_WARN',
        title: `RSSI em atenção (${rssi} dBm)`,
        detail: 'Retorno upstream próximo do limite recomendado.'
      });
    }
  }

  if (opticalDeltaDb !== null && opticalDeltaDb >= 4.5) {
    score -= 12;
    findings.push({
      severity: 'warn',
      code: 'OPTICAL_ASYMMETRY',
      title: `Assimetria óptica elevada (Δ ${opticalDeltaDb} dB)`,
      detail: `Diferença entre RX na ONU (${rx} dBm) e RSSI na OLT (${rssi} dBm) acima de 4,5 dB.`,
      action: 'Indício clássico de conector sujo/trincado, dobra acentuada ou laser ONU cansado.'
    });
  }

  const lanPorts = Array.isArray(summary.lanPorts) ? summary.lanPorts : [];
  const knownLanPorts = lanPorts.filter((p) => !p.statusUnknown);
  const isWifiRouterOnt =
    /router/i.test(config?.flowProfile || '') ||
    /1100|2101|eg804|eg814|eg824|hg814|hg824|hg614/i.test(summary.model || '');
  if (isActive && knownLanPorts.length > 0) {
    const upPorts = knownLanPorts.filter((p) => p.linkUp === true);
    const halfPorts = upPorts.filter((p) => p.duplex === 'Half');
    if (upPorts.length === 0) {
      if (!(isWifiRouterOnt && macs.length > 0)) {
        score -= 18;
        findings.push({
          severity: 'warn',
          code: 'LAN_DOWN',
          title: 'Porta LAN sem link na ONU',
          detail: 'A ONU está online na fibra, mas nenhuma porta Ethernet local detectou link ativo.',
          action: 'Confirmar se o cabo RJ45 está bem encaixado na LAN/WAN do roteador ou se o roteador está ligado.'
        });
      }
    } else {
      if (halfPorts.length > 0) {
        score -= 15;
        findings.push({
          severity: 'warn',
          code: 'LAN_HALF_DUPLEX',
          title: `Porta LAN ${halfPorts.map((p) => p.port).join(',')} em Half Duplex`,
          detail: 'Half Duplex provoca colisões, lentidão severa e perda de pacotes na rede do cliente.',
          action: 'Trocar o cabo RJ45 (crimpagens/pares ruins) e testar nova negociação.'
        });
      }
      const maxSpeed = Math.max(...upPorts.map((p) => p.speedMbps || 0));
      if (maxSpeed > 0 && maxSpeed <= 100) {
        if (maxSpeed <= 10) score -= 12;
        findings.push({
          severity: maxSpeed <= 10 ? 'warn' : 'info',
          code: 'LAN_FAST_ETH',
          title: `Porta LAN negociada em ${maxSpeed} Mbps`,
          detail: `Link físico limita o tráfego da porta Ethernet a ${maxSpeed} Mbps.`,
          action:
            maxSpeed <= 100
              ? 'Se o plano contratado for acima de 100 Mega, conferir cabo Cat5e/Cat6 e se o roteador/PC tem porta Gigabit.'
              : undefined
        });
      } else if (maxSpeed >= 1000 && halfPorts.length === 0) {
        findings.push({
          severity: 'ok',
          code: 'LAN_GIGABIT',
          title: 'Porta LAN negociada em 1 Gbps Full Duplex',
          detail: `${upPorts.length} porta(s) Ethernet com link Gigabit estável.`
        });
      }
    }
  } else if (isActive && lanPorts.length > 0 && knownLanPorts.length === 0) {
    findings.push({
      severity: 'info',
      code: 'LAN_UNKNOWN_OMCI',
      title: 'Status das portas LAN não reportado via OMCI por este modelo',
      detail: 'Normal em ONUs Huawei multi-porta (EG8041/EG8145); valide o enlace pela aba MACs Aprendidos.'
    });
  }

  const counters = performance?.counters || [];
  const bip8 = getCounterNum(counters, /^bip8\s+errors$/i);
  const fecUncorr = getCounterNum(counters, /^fec\s+codewords\s+uncorrected$/i);
  const fecCorr = getCounterNum(counters, /^fec\s+bytes\s+corrected$/i);
  const unrecv = getCounterNum(counters, /^unreceived\s+burst$/i);
  const ploamCrc = getCounterNum(counters, /^rx\s+ploams\s+with\s+crc\s+error$/i);
  const omciCrc = getCounterNum(counters, /^rx\s+omci\s+packets\s+with\s+crc\s+error$/i);
  const rdi = getCounterNum(counters, /^rdi\s+errors$/i);

  const severeErrors = fecUncorr + ploamCrc + omciCrc + unrecv;
  const totalPhyErrors = severeErrors + bip8 + rdi;
  if (fecUncorr > 0 || bip8 > 100 || ploamCrc > 5 || omciCrc > 5) {
    score -= 20;
    findings.push({
      severity: 'warn',
      code: 'PON_ERRORS_HIGH',
      title: `Erros GPON detectados (BIP8: ${bip8}, FEC não corr.: ${fecUncorr}, CRC: ${ploamCrc + omciCrc})`,
      detail: 'Contadores acumulados de erro físico na transmissão GPON.',
      action: 'Clique em "Comparar Agora (Delta ao Vivo)" na aba Óptico para confirmar se estão crescendo neste momento.'
    });
  } else if (totalPhyErrors > 0) {
    score -= 8;
    findings.push({
      severity: 'warn',
      code: 'PON_ERRORS_LOW',
      title: `Pequena ocorrência de erros GPON (total: ${totalPhyErrors})`,
      detail: 'Pode ser resíduo histórico desde o último reboot.',
      action: 'Use o Delta ao Vivo em 5s para validar se zerou.'
    });
  } else if (fecCorr > 0) {
    findings.push({
      severity: 'info',
      code: 'FEC_CORRECTING',
      title: `FEC atuando normalmente (${fecCorr} bytes recuperados)`,
      detail: 'Sem erros não corrigidos até o momento.'
    });
  } else if (isActive && counters.length > 0) {
    findings.push({
      severity: 'ok',
      code: 'PON_ERRORS_ZERO',
      title: 'Zero erros físicos GPON (BIP8 / FEC / CRC)',
      detail: 'Camada óptica limpa e sem descarte de quadros.'
    });
  }

  if (configErrors && configErrors.trim()) {
    score -= 25;
    findings.push({
      severity: 'critical',
      code: 'CONFIG_ERRORS',
      title: 'Erros OMCI / Configuração reportados pela OLT',
      detail: configErrors.trim().split('\n')[0] || 'Falha OMCI ativa.',
      action: 'Revisar Flow Profile / VLAN Profile compatível com o modelo.'
    });
  }

  if (config && !config.flowProfile) {
    score -= 25;
    findings.push({
      severity: 'critical',
      code: 'NO_FLOW_PROFILE',
      title: 'ONU sem Flow Profile configurado',
      detail: 'Sem flow-profile a ONU não recebe canal GEM para trafegar.',
      action: 'Aplicar script Voalle compatível em Editar Config.'
    });
  }

  const lanUpCount = lanPorts.filter((p) => p.linkUp === true).length;
  const allLanUnknown = lanPorts.length > 0 && knownLanPorts.length === 0;
  if (isActive && (lanPorts.length === 0 || allLanUnknown || lanUpCount > 0) && (!macs || macs.length === 0)) {
    score -= 14;
    findings.push({
      severity: 'warn',
      code: 'NO_MAC_LEARNED',
      title: 'ONU ativa, mas 0 MACs aprendidos na OLT',
      detail: 'A fibra e o enlace estão de pé, porém nenhum equipamento está enviando tráfego L2 na VLAN.',
      action: 'Usar "Buscar MAC agora (#86)", confirmar Flow/VLAN correta ou checar roteador travado no cliente.'
    });
  } else if (isActive && macs && macs.length > 0) {
    const vlans = Array.from(new Set(macs.map((m) => m.vlan).filter(Boolean))).join(', ');
    findings.push({
      severity: 'ok',
      code: 'MAC_OK',
      title: `${macs.length} MAC(s) aprendido(s) (VLAN ${vlans || '-'})`,
      detail: 'Equipamento do cliente comunicando na camada 2 com a OLT.'
    });
  }

  if (tracker?.duplicateAliasCount > 1) {
    findings.push({
      severity: 'warn',
      code: 'DUP_ALIAS',
      title: `Alias duplicado em ${tracker.duplicateAliasCount} ONUs na rede`,
      detail: 'Existem outras ONUs registradas com o mesmo alias/PPPoE.',
      action: 'Confirmar se há ONU antiga ainda provisionada após troca.'
    });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const hasCritical = findings.some((f) => f.severity === 'critical');
  const hasWarn = findings.some((f) => f.severity === 'warn');
  const level = hasCritical ? 'critical' : hasWarn ? 'warn' : 'ok';
  const headline =
    level === 'critical'
      ? findings.find((f) => f.severity === 'critical')?.title || 'Falha crítica detectada'
      : level === 'warn'
      ? findings.find((f) => f.severity === 'warn')?.title || 'Ponto de atenção detectado'
      : 'ONU saudável e operacional';

  return {
    level,
    score,
    headline,
    opticalDeltaDb,
    deactivationHint,
    losAnalysis,
    findings
  };
}

function parseOnuDiagnostic({
  summaryText,
  configText = '',
  infoText,
  perfText,
  errText,
  macs = [],
  tracker = null,
  ponContext = null
}) {
  const summary = {
    onuIndex: null,
    iface: '',
    serial: '',
    alias: '',
    model: '',
    status: '',
    rssiDbm: null,
    powerLevelDbm: null,
    upstreamFec: '',
    distanceM: null,
    firmwareVersion: '',
    lastUpdate: '',
    iphost: '',
    iphostCidr: '',
    iphostGw: '',
    wanMac: '',
    lanPorts: []
  };
  let inLanState = false;
  let inIphost = false;
  for (const rawLine of stripNoise(summaryText).split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (inIphost) {
      const ipSub = trimmed.match(/^(\d+)\s*:\s*(.+)$/);
      if (ipSub) {
        parseIphostBlockLine(ipSub[2], summary);
        continue;
      }
      if (/^[a-zA-Z]/.test(trimmed)) {
        inIphost = false;
      } else {
        continue;
      }
    }
    if (inLanState) {
      const lm = trimmed.match(/^(\d+)\s*:\s*(.+)$/);
      if (lm) {
        summary.lanPorts.push(parseLanPortLine(lm[1], lm[2]));
        continue;
      }
      if (/^[a-zA-Z]/.test(trimmed)) {
        inLanState = false;
      } else {
        continue;
      }
    }
    const m = trimmed.match(/^([^:]+?)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].trim().toLowerCase();
    const v = m[2].trim();
    if (k === 'onu index') summary.onuIndex = parseInt(v, 10) || null;
    else if (k === 'interface') summary.iface = v;
    else if (k === 'serial' || k === 'serial number') summary.serial = v;
    else if (k === 'alias') summary.alias = v;
    else if (k === 'model') summary.model = v;
    else if (k === 'status') summary.status = v;
    else if (k === 'rssi') {
      const n = v.match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
      summary.rssiDbm = n ? parseFloat(n[1]) : null;
    } else if (k === 'power level') {
      const n = v.match(/(-?\d+(?:\.\d+)?)\s*dBm/i);
      summary.powerLevelDbm = n ? parseFloat(n[1]) : null;
    } else if (k === 'upstream fec') summary.upstreamFec = v;
    else if (k === 'distance') {
      const n = v.match(/(\d+)/);
      summary.distanceM = n ? parseInt(n[1], 10) : null;
    } else if (k === 'firmware version') summary.firmwareVersion = v;
    else if (k === 'last update') summary.lastUpdate = v;
    else if (k === 'iphost') {
      inIphost = true;
      if (v) parseIphostBlockLine(v, summary);
    } else if (k === 'lan state') {
      inLanState = true;
      const inlineLan = v.match(/^(\d+)\s*:\s*(.+)$/);
      if (inlineLan) summary.lanPorts.push(parseLanPortLine(inlineLan[1], inlineLan[2]));
    }
  }

  let config = null;
  if (configText && String(configText).trim()) {
    const parsedCfgs = parseOnuConfigs(configText, summary.iface || null);
    if (parsedCfgs.length > 0) {
      const c = parsedCfgs[0];
      config = {
        iphost: c.iphost || '',
        iphostCidr: c.iphostCidr || '',
        iphostGw: c.iphostGw || '',
        wanMac: c.wanMac || '',
        flowProfile: c.flowProfile || '',
        vlanProfiles: c.vlanProfiles || {},
        ethernetProfiles: c.ethernetProfiles || {},
        tr069Profile: c.tr069Profile || ''
      };
      if (!summary.iphost && c.iphost) summary.iphost = c.iphost;
      if (!summary.iphostCidr && c.iphostCidr) summary.iphostCidr = c.iphostCidr;
      if (!summary.iphostGw && c.iphostGw) summary.iphostGw = c.iphostGw;
      if (!summary.wanMac && c.wanMac) summary.wanMac = c.wanMac;
    }
  }

  const info = {
    primaryStatus: '',
    deactivationReason: '',
    rangingTime: '',
    omciPortId: '',
    berInterval: '',
    psTypeC: '',
    disabledDueToSn: '',
    upstreamFec: '',
    portIds: [],
    allocIds: []
  };
  let curAlloc = null;
  for (const rawLine of stripNoise(infoText).split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^ONU Primary status:\s*(.+)$/i))) info.primaryStatus = m[1].trim();
    else if ((m = line.match(/^ONU Deactivation Reason:\s*(.+)$/i))) info.deactivationReason = m[1].trim();
    else if ((m = line.match(/^Ranging Time:\s*(.+)$/i))) info.rangingTime = m[1].trim();
    else if ((m = line.match(/^OMCI port id:\s*(.+)$/i))) info.omciPortId = m[1].trim();
    else if ((m = line.match(/^BER interval:\s*(.+)$/i))) info.berInterval = m[1].trim();
    else if ((m = line.match(/^PS Type C:\s*(.+)$/i))) info.psTypeC = m[1].trim();
    else if ((m = line.match(/^ONU disabled due to SN acquisition:\s*(.+)$/i))) info.disabledDueToSn = m[1].trim();
    else if ((m = line.match(/^Upstream FEC:\s*(.+)$/i))) info.upstreamFec = m[1].trim();
    else if ((m = line.match(/^Port ID\s+(\d+)\s*-\s*(.+)$/i))) {
      info.portIds.push({ portId: parseInt(m[1], 10), state: m[2].trim() });
    } else if ((m = line.match(/^Alloc ID\s+(\d+)$/i))) {
      if (curAlloc) info.allocIds.push(curAlloc);
      curAlloc = {
        allocId: parseInt(m[1], 10),
        type: '',
        fixedRtKbps: '',
        fixedKbps: '',
        guaranteedKbps: '',
        maxKbps: '',
        state: ''
      };
    } else if (curAlloc) {
      if ((m = line.match(/^Type:\s*(.+)$/i))) curAlloc.type = m[1].trim();
      else if ((m = line.match(/^Fixed Real Time Bandwidth:\s*(.+)$/i))) curAlloc.fixedRtKbps = m[1].trim();
      else if ((m = line.match(/^Fixed Non Real Time Bandwidth:\s*(.+)$/i))) curAlloc.fixedKbps = m[1].trim();
      else if ((m = line.match(/^Guaranteed Bandwidth:\s*(.+)$/i))) curAlloc.guaranteedKbps = m[1].trim();
      else if ((m = line.match(/^Maximum Allocated Bandwidth:\s*(.+)$/i))) curAlloc.maxKbps = m[1].trim();
      else if ((m = line.match(/^State:\s*(.+)$/i))) curAlloc.state = m[1].trim();
    }
  }
  if (curAlloc) info.allocIds.push(curAlloc);

  const performance = {
    counters: [],
    portCounters: []
  };
  let curPort = null;
  for (const rawLine of stripNoise(perfText).split('\n')) {
    const line = rawLine.trim();
    if (!line || /^-+$/.test(line) || /^US PON counters|^Port ID counters/i.test(line)) continue;
    let m;
    if ((m = line.match(/^Port ID\s+(\d+)$/i))) {
      if (curPort) performance.portCounters.push(curPort);
      curPort = { portId: parseInt(m[1], 10), rxPackets: 0, rxBytes: 0 };
    } else if (curPort && (m = line.match(/^RX Packets:\s*(\d+)/i))) {
      curPort.rxPackets = parseInt(m[1], 10);
    } else if (curPort && (m = line.match(/^RX Bytes:\s*(\d+)/i))) {
      curPort.rxBytes = parseInt(m[1], 10);
    } else if ((m = line.match(/^([^:]+):\s*(.+)$/))) {
      performance.counters.push({ name: m[1].trim(), value: m[2].trim() });
    }
  }
  if (curPort) performance.portCounters.push(curPort);

  const configErrors = stripNoise(errText).trim();
  const health = evaluateOnuHealth({
    summary,
    config,
    info,
    performance,
    configErrors,
    macs,
    tracker,
    ponContext
  });

  const collectedAt = new Date().toISOString();
  const verifiedFacts = [
    { key: 'status', label: 'Status Operacional', value: summary.status || info.primaryStatus || 'N/D', unit: '', source: 'olt_ssh_cli', collectedAt },
    { key: 'rxPowerDbm', label: 'Sinal RX (ONU)', value: typeof summary.powerLevelDbm === 'number' ? summary.powerLevelDbm : null, unit: 'dBm', source: 'olt_ssh_cli', collectedAt },
    { key: 'oltRssiDbm', label: 'RSSI (OLT)', value: typeof summary.rssiDbm === 'number' ? summary.rssiDbm : null, unit: 'dBm', source: 'olt_ssh_cli', collectedAt },
    { key: 'distanceKm', label: 'Distância Óptica', value: typeof summary.distanceM === 'number' ? +(summary.distanceM / 1000).toFixed(3) : null, unit: 'km', source: 'olt_ssh_cli', collectedAt },
    { key: 'model', label: 'Modelo', value: summary.model || null, unit: '', source: 'olt_ssh_cli', collectedAt },
    { key: 'firmware', label: 'Firmware', value: summary.firmwareVersion || null, unit: '', source: 'olt_ssh_cli', collectedAt },
    { key: 'deactivationReason', label: 'Último Motivo de Queda', value: info.deactivationReason || 'None', unit: '', source: 'olt_ssh_cli', collectedAt },
    { key: 'macCount', label: 'MACs Aprendidos', value: Array.isArray(macs) ? macs.length : 0, unit: '', source: 'olt_ssh_cli', collectedAt }
  ];

  const diagnosticHypotheses = (Array.isArray(health?.findings) ? health.findings : [])
    .filter((f) => f && f.severity !== 'ok')
    .map((f) => {
      const code = String(f.code || 'OBSERVACAO');
      const confidencePct =
        code === 'BLACKLIST' || code === 'ONU_INACTIVE' || code === 'ONU_INVALID'
          ? 92
          : f.severity === 'critical'
          ? 85
          : f.severity === 'warn'
          ? 70
          : 55;
      const evidence = [];
      if (summary.status) evidence.push(`status=${summary.status}`);
      if (info.deactivationReason && !/^none$/i.test(info.deactivationReason)) {
        evidence.push(`deactivationReason=${info.deactivationReason}`);
      }
      if (typeof summary.powerLevelDbm === 'number') evidence.push(`rx=${summary.powerLevelDbm}dBm`);
      if (typeof summary.rssiDbm === 'number') evidence.push(`rssi=${summary.rssiDbm}dBm`);
      if (health?.opticalDeltaDb !== null && health?.opticalDeltaDb !== undefined) {
        evidence.push(`delta=${health.opticalDeltaDb}dB`);
      }
      return {
        code,
        severity: f.severity,
        hypothesis: f.title,
        detail: f.detail,
        recommendedAction: f.action || '',
        confidencePct,
        evidence
      };
    });

  if (health && typeof health === 'object') {
    health.verifiedFacts = verifiedFacts;
    health.diagnosticHypotheses = diagnosticHypotheses;
  }

  return {
    collectedAt,
    summary,
    config,
    info,
    performance,
    configErrors,
    macs,
    tracker,
    ponContext,
    health,
    verifiedFacts,
    diagnosticHypotheses
  };
}

module.exports = {
  isBlockedCommand,
  PARKS_SUMMARY_COMMANDS,
  PARKS_LIGHT_COMMANDS,
  PARKS_SUBTLE_COMMANDS,
  PARKS_PROFILE_COMMANDS,
  PARKS_MACROS,
  parseFlowProfiles,
  parseVlanProfiles,
  parseBandwidthProfiles,
  parseEthernetProfiles,
  parseVlans,
  parseBlacklist,
  parsePonSummary,
  parseUnconfiguredOnus,
  parseInterfaces,
  parseOnuConfigs,
  parseSummaryBundle,
  parsePortSfpDetail,
  parsePortOnuStatus,
  parsePortOnuMacs,
  parsePortDetailBundle,
  parseOnuDiagnostic,
  evaluateOnuHealth
};
