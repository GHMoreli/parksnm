export interface OltDevice {
  id: string;
  name: string;
  alias?: string;
  displayName?: string;
  city: string;
  originGroup: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  credSource: 'override' | 'mremoteng' | 'custom' | 'universal' | 'none';
  passwordLocked: boolean;
  hasCustomSnmpCommunity?: boolean;
  source: 'mremoteng' | 'custom';
  notes: string;
}

export interface LatencySample {
  ts: string;
  latencyMs: number | null;
  ok: boolean;
}

export interface FlowProfileDetail {
  name: string;
  rules: {
    index: number;
    type: string;
    vlan: string;
    cos: string;
    encryption: string;
    downstream: string;
    bandwidthName: string;
    shared: string;
    pbmpPorts: string;
  }[];
}

export interface VlanProfileDetail {
  name: string;
  rules: {
    index: number;
    mode: string;
    vlanX: string;
    vlanC: string;
    filterPrio: string;
    vlanPrio: string;
    action: string;
  }[];
}

export interface BandwidthProfileDetail {
  name: string;
  type: string;
  fixedKbps: number;
  assuredKbps: number;
  maximumKbps: number;
}

export interface EthernetProfileDetail {
  name: string;
  autonegotiation: string;
  speed: string;
  duplex: string;
}

export interface ParksInterfaceStats {
  iface: string;
  adminStatus: string;
  lineProtocol: string;
  speed: string | null;
  mtu: number | null;
  hwAddr: string | null;
  inputRateKbps: number;
  inputPps: number;
  rxLoadPct: number;
  inputDropped: number;
  inputErrors: number;
  outputRateKbps: number;
  outputPps: number;
  txLoadPct: number;
  outputErrors: number;
  upFor: string | null;
}

export interface OnuIndexEntry {
  onuIndex: number;
  alias: string;
  serial: string;
  iface: string;
  iphost: string;
  iphostCidr?: string;
  iphostGw?: string;
  wanMac?: string;
  flowProfile: string;
  vlanProfiles: Record<string, string>;
  ethernetProfiles: Record<string, string>;
  tr069Profile: string;
}

export interface ParksSummary {
  collectedAt: string;
  unconfCollectedAt?: string | null;
  inventory: { productId: string | null; hwId: string | null; hwSerial: string | null };
  version: { hardwareRevision: string | null; bootVersion: string | null; systemVersion: string | null };
  uptime: { uptime: string | null; idleTime: string | null };
  cpu: {
    fiveSec: number | null;
    oneMin: number | null;
    fiveMin: number | null;
    machine: string | null;
    chipset: string | null;
    busClock: string | null;
    coreClock: string | null;
  };
  memory: { totalKb: number | null; freeKb: number | null; usedKb: number | null; usedPct: number | null };
  temperatures: { location: string; tempC: number; status: string }[];
  fans: { location: string; dutyCycle: number; status: string }[];
  fanModuleStatus: string | null;
  sfps: { iface: string; pn: string; tempC: number; status: string; i2cBus: string }[];
  ponSummary: {
    iface: string;
    act: number;
    pen: number;
    ina: number;
    inv: number;
    dis: number;
    con: number;
    pro: number;
    tot: number;
  }[];
  unconfiguredOnus: { iface: string; serial: string; model: string }[];
  flowProfiles?: FlowProfileDetail[];
  flowProfileNames?: string[];
  vlanProfiles?: VlanProfileDetail[];
  vlanProfileNames?: string[];
  bandwidthProfiles?: BandwidthProfileDetail[];
  ethernetProfiles?: EthernetProfileDetail[];
  vlans?: string[];
  blacklist?: { slot: string; port: string; serial: string; cause: string }[];
  interfaces?: ParksInterfaceStats[];
  onuIndex?: OnuIndexEntry[];
}

export interface OnuMacEntry {
  index: number;
  mac: string;
  vlan: string;
  gemPort: string;
  serial: string;
  isStatic: boolean;
}

export interface ParksOnuRecord {
  onuIndex: number;
  serial: string;
  alias?: string;
  iface: string;
  status: string;
  powerLevelDbm: number | null;
  rssiDbm: number | null;
  flowProfile?: string;
  vlanProfiles?: Record<string, string>;
  ethernetProfiles?: Record<string, string>;
  iphost?: string;
  iphostCidr?: string;
  iphostGw?: string;
  wanMac?: string;
  tr069Profile?: string;
  macs?: OnuMacEntry[];
}

export interface ParksPonDetail {
  collectedAt: string;
  iface: string;
  sfpDetail: {
    iface: string;
    connector: string | null;
    wavelength: string | null;
    bitRate: string | null;
    vendorName: string | null;
    pn: string | null;
    sn: string | null;
    tempC: number | null;
    voltageV: number | null;
    txPowerDbm: number | null;
    rxPowerDbm: number | null;
  };
  ifaceStats?: ParksInterfaceStats | null;
  macTable?: OnuMacEntry[];
  onus: ParksOnuRecord[];
  stats?: {
    act: number;
    ina: number;
    inv: number;
    criticalRx: number;
    avgPowerLevelDbm: number | null;
    avgRssiDbm: number | null;
  };
}

export interface OnuLanPortState {
  port: number;
  adminState: string;
  linkState: string;
  speedMbps: number | null;
  duplex: 'Full' | 'Half' | null;
  linkUp: boolean | null;
  statusUnknown?: boolean;
  raw: string;
}

export interface OnuHealthFinding {
  severity: 'critical' | 'warn' | 'info' | 'ok';
  code: string;
  title: string;
  detail: string;
  action?: string;
}

export interface OnuLosAnalysis {
  category:
    | 'DISABLED_OR_BLACKLIST'
    | 'MASS_PON_OUTAGE'
    | 'CONFLICT_OTHER_OLT'
    | 'DYING_GASP_POWER'
    | 'INDIVIDUAL_FIBER_LOS'
    | 'OK';
  severity: 'critical' | 'warn' | 'info' | 'ok';
  title: string;
  summary: string;
  steps: string[];
  canEnableOnu: boolean;
  canUpdateStatus: boolean;
  canLocateLive: boolean;
  conflictTargets: { oltId: string; oltName: string; iface: string; status: string; alias: string }[];
}

export interface OnuPonContext {
  iface: string;
  totalOnus: number;
  activeOnus: number;
  inactiveOnus: number;
  invalidOnus: number;
  inactivePct: number;
  sfpTxPowerDbm: number | null;
  sfpTempC: number | null;
  sfpStatus: string | null;
  recentDropsSamePon: number;
  possibleMassOutage: boolean;
  sameSerialOtherLocations: { oltId: string; oltName: string; iface: string; status: string; alias: string; iphost?: string }[];
  unconfiguredMatches: { oltId: string; oltName: string; iface: string; model: string; firstSeenAt: string | null; activeNow: boolean }[];
}

export interface OnuHealthAssessment {
  level: 'ok' | 'warn' | 'critical';
  score: number;
  headline: string;
  opticalDeltaDb: number | null;
  deactivationHint: string | null;
  losAnalysis?: OnuLosAnalysis | null;
  findings: OnuHealthFinding[];
}

export interface OnuDiagnosticTrackerContext {
  oltId?: string;
  firstSeenAt: string | null;
  statusSince: string | null;
  statusDurationSec: number | null;
  lastActiveAt: string | null;
  lastInactiveAt: string | null;
  lastKnownRxDbm?: number | null;
  duplicateAliasCount: number;
  blacklist: {
    oltId: string;
    oltName: string;
    slot: string;
    port: string;
    serial: string;
    cause: string;
    lastSeenAt: string;
  }[];
  sameOltBlacklist?: {
    oltId: string;
    oltName: string;
    slot: string;
    port: string;
    serial: string;
    cause: string;
    lastSeenAt: string;
  }[];
  otherOltBlacklist?: {
    oltId: string;
    oltName: string;
    slot: string;
    port: string;
    serial: string;
    cause: string;
    lastSeenAt: string;
  }[];
  movesCount: number;
}

export interface OnuDiagnosticFact {
  key: string;
  label: string;
  value: string | number | null;
  unit?: string;
  source: string;
  collectedAt: string;
}

export interface OnuDiagnosticHypothesis {
  code: string;
  severity: 'critical' | 'warn' | 'info' | 'ok' | string;
  hypothesis: string;
  detail: string;
  recommendedAction?: string;
  confidencePct?: number;
  evidence?: string[];
}

export interface OnuDiagnosticData {
  collectedAt: string;
  verifiedFacts?: OnuDiagnosticFact[];
  diagnosticHypotheses?: OnuDiagnosticHypothesis[];
  summary: {
    onuIndex: number | null;
    iface: string;
    serial: string;
    alias: string;
    model: string;
    status: string;
    rssiDbm: number | null;
    powerLevelDbm: number | null;
    upstreamFec: string;
    distanceM: number | null;
    firmwareVersion: string;
    lastUpdate: string;
    iphost: string;
    iphostCidr?: string;
    iphostGw?: string;
    wanMac?: string;
    lanPorts?: OnuLanPortState[];
  };
  config?: {
    iphost: string;
    iphostCidr?: string;
    iphostGw?: string;
    wanMac?: string;
    flowProfile: string;
    vlanProfiles: Record<string, string>;
    ethernetProfiles: Record<string, string>;
    tr069Profile: string;
  };
  info: {
    primaryStatus: string;
    deactivationReason: string;
    rangingTime: string;
    omciPortId: string;
    berInterval: string;
    psTypeC?: string;
    disabledDueToSn?: string;
    upstreamFec?: string;
    portIds: { portId: number; state: string }[];
    allocIds: {
      allocId: number;
      type: string;
      fixedRtKbps?: string;
      fixedKbps: string;
      guaranteedKbps: string;
      maxKbps: string;
      state: string;
    }[];
  };
  performance: {
    counters: { name: string; value: string }[];
    portCounters: { portId: number; rxPackets: number; rxBytes: number }[];
  };
  configErrors: string;
  macs: OnuMacEntry[];
  tracker?: OnuDiagnosticTrackerContext | null;
  ponContext?: OnuPonContext | null;
  health?: OnuHealthAssessment;
}

export interface BackupFileMeta {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export interface OltOverloadState {
  state: 'normal' | 'warn' | 'protected';
  reason: string | null;
  until: string | null;
  consecutiveVtyErrors?: number;
}

export interface SnmpState {
  ok: boolean | null;
  lastPollAt: string | null;
  latencyMs: number | null;
  sysUpTimeStr?: string | null;
  changedPorts?: number;
  error: string | null;
}

export interface OltRuntimeState {
  status: 'online' | 'degraded' | 'offline' | 'checking';
  pingOk: boolean | null;
  latencyMs: number | null;
  packetLossPct: number;
  availabilityPct: number;
  sshPortOpen: boolean | null;
  lastCheckAt: string | null;
  lastOnlineAt: string | null;
  onlineSince: string | null;
  offlineSince: string | null;
  lastDowntimeSec: number | null;
  sshBusy: boolean;
  sshError: string | null;
  overload?: OltOverloadState;
  snmp?: SnmpState;
  history: LatencySample[];
  summary: ParksSummary | null;
  ponDetails: Record<string, ParksPonDetail>;
  backups?: BackupFileMeta[];
}

export interface DowntimeEvent {
  id: string;
  oltId: string;
  neName: string;
  ip: string;
  type: 'down' | 'recovered';
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
}

export interface TaskLogItem {
  id: string;
  ts: string;
  level: 'info' | 'ok' | 'error';
  neName: string;
  ip: string;
  message: string;
}

export interface ProgressiveSyncState {
  active: boolean;
  paused: boolean;
  interactionPaused?: boolean;
  phase?: 'idle' | 'summaries' | 'ports';
  sharedCacheActive?: boolean;
  currentOltName: string | null;
  currentIface?: string | null;
  doneCount: number;
  totalCount: number;
  percent: number;
  etaSec?: number | null;
  startedAt?: string | null;
  lastCompletedAt?: string | null;
  nextAutoRefreshAt?: string | null;
  unconfiguredLastAt?: string | null;
  portsDone?: number;
  portsTotal?: number;
  protectedCount?: number;
  snmpOkCount?: number;
  snmpTotalCount?: number;
}

export interface RecentOnuDropEvent {
  serial: string;
  alias: string;
  oltId: string;
  oltName: string;
  iface: string;
  slot: number | null;
  port: number | null;
  droppedAt: string;
  prevRxDbm: number | null;
  deactivationReason: string | null;
  recoveredAt: string | null;
}

export interface PonActDropEvent {
  oltId: string;
  oltName: string;
  iface: string;
  slot: number | null;
  port: number | null;
  baselineAct: number;
  prevAct: number;
  currentAct: number;
  lostAct: number;
  totalOnus: number;
  lastDropAt: string | null;
}

export interface DropTrackerSnapshot {
  recentDrops: RecentOnuDropEvent[];
  ponDrops: PonActDropEvent[];
}

export interface VoalleAffectedClient {
  serial: string;
  alias?: string;
  iface?: string;
  reason?: string;
  clientName?: string;
  contractId?: string;
  contractStatus?: 'active' | 'blocked' | 'cancelled' | 'unknown' | string;
  contractStatusNorm?: string;
  cto?: string;
  neighborhood?: string;
  openTicketsCount?: number;
  lastTicketProtocol?: string;
  lastTicketTitle?: string;
}

export interface OutageIncidentItem {
  id: string;
  scopeKey: string;
  kind: string;
  tier?: 'possible' | 'confirmed' | string;
  manuallyConfirmed?: boolean;
  confirmedBy?: string;
  confirmedAt?: string;
  confirmNote?: string;
  dismissedBy?: string;
  dismissedAt?: string;
  dismissReason?: string;
  severity: 'critical' | 'major' | 'minor' | 'info' | string;
  oltId: string;
  oltName: string;
  oltHost?: string;
  iface?: string;
  cto?: string | null;
  originGroup?: string;
  title: string;
  detail: string;
  affectedCount: number;
  peakAffectedCount?: number;
  recoveredCount?: number;
  stillOfflineCount?: number;
  totalOnus: number;
  dropRatio: number;
  causeConfidence: number;
  affectedClients?: VoalleAffectedClient[];
  affectedSerials?: string[];
  startedAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  resolutionNote?: string;
}

export interface Snapshot {
  states: Record<string, OltRuntimeState>;
  downtimeEvents: DowntimeEvent[];
  taskLogs: TaskLogItem[];
  progressiveSync?: ProgressiveSyncState;
  standby?: boolean;
  standbySince?: string | null;
  dropTracker?: DropTrackerSnapshot;
  outageSummary?: {
    activeCount: number;
    activeIncidents: OutageIncidentItem[];
    totalDropEvents: number;
  } | null;
  lastUpdatedAt?: string;
}

export interface ProvisionPreset {
  id: string;
  label: string;
  flowProfile: string;
  vlanProfile: string;
  uniPort: string;
  ethernetProfile: string;
  voalleId?: number;
  modeTag?: string;
  compatibleModels?: string[];
  requiresMgmtIp?: boolean;
  defaultMask?: string;
  defaultGw?: string;
  summaryHint?: string;
}

export interface SavedSshHost {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
}

export interface ClusterConfig {
  primaryServerUrl: string;
  adminUrl: string;
  adminHost: string;
  adminIp: string;
  adminMac: string;
}

export interface ReleaseRepoConfig {
  hasCustomPassword?: boolean;
  customRepoUrl?: string;
}

export interface AuditConfig {
  retentionDays: number;
  sessionIdleMin: number;
  blockUniversalAsOperator: boolean;
}

export type OperatorProfileName = 'admin' | 'noc' | 'operator' | 'field_tech' | 'readonly';

export type KnownUserAccessStatus = 'active' | 'whitelisted' | 'blacklisted' | 'suspended';

export interface KnownUserRecord {
  username: string;
  displayName: string;
  profile: OperatorProfileName;
  isExplicitProfile: boolean;
  accessStatus: KnownUserAccessStatus;
  loginCount: number;
  firstLoginAt: string;
  lastLoginAt: string;
  lastOriginRole?: string;
  lastClientIp?: string;
  lastWorkstationHost?: string;
  lastWorkstationUser?: string;
  lastValidatedOlt?: string;
  notes?: string;
  updatedBy?: string;
  updatedAt?: string;
  activeSessionsCount: number;
}

export interface AccessControlConfig {
  defaultProfile: OperatorProfileName;
  whitelistMode?: boolean;
  operatorProfiles: Record<string, OperatorProfileName>;
  userProfiles?: Record<string, OperatorProfileName>;
}

export interface AlarmsConfig {
  enabled: boolean;
  oltDownAlert: boolean;
  ponMassDropThreshold: number;
  criticalRxDbm: number;
  dedupCooldownMin: number;
  hasTelegramBotToken?: boolean;
  telegramChatId?: string;
  hasWebhookUrl?: boolean;
}

export interface BackupScheduleConfig {
  enabled: boolean;
  intervalHours: number;
  maxRetain: number;
}

export interface OperatorSessionInfo {
  username: string;
  clientIp: string;
  workstationHost: string;
  workstationUser: string;
  originRole: string;
  profile?: OperatorProfileName;
  canWrite?: boolean;
  isNoc?: boolean;
  isAdmin?: boolean;
  canUseAdvancedTools?: boolean;
  canUseSsh?: boolean;
  canManageServer?: boolean;
  failoverEligible?: boolean;
  validatedOnOltId?: string;
  validatedOnOltName?: string;
  createdAt: string;
  expiresAt: string;
}

export type CommandRiskLevel = 'safe' | 'moderate' | 'high' | 'blocked';

export interface RiskClassification {
  riskLevel: CommandRiskLevel;
  blockedCommands: string[];
  highRiskReasons: string[];
  moderateReasons: string[];
  impactSummary: string;
  requiresConfirm: boolean;
  requiresTypedConfirm: boolean;
  recommendAutoBackup: boolean;
}

export interface ParksCliCatalogItem {
  id: string;
  category: 'diagnostico' | 'reparo' | 'manutencao' | string;
  title: string;
  description: string;
  riskLevel: CommandRiskLevel;
  requiresInterface: boolean;
  requiresSerial: boolean;
  allowPortBounce?: boolean;
  commands: string[];
}

export interface VoalleCacheRecord {
  serial?: string;
  pppoe?: string;
  alias?: string;
  clientName?: string;
  contractId?: string;
  contractStatus?: 'active' | 'blocked' | 'cancelled' | 'unknown' | string;
  contractStatusLabel?: string;
  cto?: string;
  neighborhood?: string;
  city?: string;
  openTicketsCount?: number;
  lastTicketProtocol?: string;
  lastTicketTitle?: string;
  oltId?: string;
  iface?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface VoalleSessionStatus {
  ok: boolean;
  mode: string;
  configured: boolean;
  authenticated: boolean;
  persistedSession?: boolean;
  canAutoRefresh?: boolean;
  maskedLogin?: string;
  mfaPending?: boolean;
  mfaMethod?: string;
  erpUserName?: string;
  erpCompany?: string;
  lastAuthAt?: string;
  erpBase?: string;
}

export interface VoalleCacheStats {
  totalEntries: number;
  withSerialCount?: number;
  withCtoCount?: number;
  lastUpdatedAt: string | null;
  lastUpdatedBy: string;
  contributors: string[];
  contributorsCount: number;
}

export interface VoalleWorkerStatus {
  ok?: boolean;
  enabled: boolean;
  configured: boolean;
  maskedUsername?: string;
  hasTotpSecret?: boolean;
  intervalMin: number;
  fullSyncHour: number;
  status: string;
  lastSyncAt?: string | null;
  lastFullSyncAt?: string | null;
  lastError?: string | null;
  lastMode?: string | null;
  syncedCount: number;
  consecutiveFailures?: number;
  backoffSec?: number;
  cacheCount?: number;
}

export interface VoalleStatusResponse {
  ok: boolean;
  session: VoalleSessionStatus;
  worker?: VoalleWorkerStatus;
  cache: VoalleCacheStats;
}

export interface MutedMaintenanceScope {
  jobId: string;
  title: string;
  oltIds: string[];
  iface?: string;
  untilIso: string;
}

export interface OutageVerifyingCandidate {
  scopeKey: string;
  oltId: string;
  oltName: string;
  oltAlias?: string;
  iface: string;
  cto?: string;
  rounds: number;
  requiredRounds: number;
  affectedCount: number;
  firstSeenAt: string;
  lastRoundAt: string;
}

export interface OutageRadarResponse {
  ok: boolean;
  confirmedCount: number;
  possibleCount: number;
  verifyingCount?: number;
  incidents: OutageIncidentItem[];
  confirmed?: OutageIncidentItem[];
  possible?: OutageIncidentItem[];
  verifying?: OutageVerifyingCandidate[];
  mutedScopes?: MutedMaintenanceScope[];
  updatedAt?: string;
}

export interface StreamConnectionState {
  status: 'live' | 'reconnecting' | 'offline';
  lastSeq: number;
  snapshotSeq: number;
  lastEventAt: string | null;
  latencyMs: number | null;
}

export interface ManualNoteItem {
  id: string;
  scopeType: 'olt' | 'pon' | 'onu' | 'cto' | 'global' | string;
  scopeKey: string;
  noteType: 'info' | 'vip' | 'infra_warning' | 'outage_exception' | string;
  title: string;
  content: string;
  tags?: string;
  ctoCaixa?: string;
  vip?: boolean;
  ignoreInMassiva?: boolean;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OnuSignalSample {
  id?: number;
  serial: string;
  oltId: string;
  iface: string;
  rxDbm: number | null;
  txDbm: number | null;
  status: string;
  sampledAt: string;
}

export interface AutonomousAnalyticsSummary {
  lastRunAt?: string | null;
  lastMaintAt?: string | null;
  signalSamplesInserted?: number;
  chronicCount?: number;
  ponFlapsCount?: number;
  chronicInactiveTotal?: number;
  signalHistoryTotal?: number;
  manualNotesTotal?: number;
  voalleCacheTotal?: number;
}

export interface AutonomousAnalyticsReport {
  ok: boolean;
  summary: AutonomousAnalyticsSummary;
  chronicOnus: {
    serial: string;
    oltId: string;
    iface: string;
    alias?: string;
    lastActiveAt?: string;
    daysOffline: number;
    isChronic: boolean;
    updatedAt: string;
  }[];
  ponFlaps: {
    oltId: string;
    iface: string;
    drops24h: number;
    flappingCount: number;
    topSerials?: { serial: string; drops: number }[];
    lastFlapAt?: string | null;
    updatedAt: string;
  }[];
}

export interface InternalServerHealth {
  ok: boolean;
  hostname: string;
  role: string;
  version: string;
  buildId?: string;
  pid: number;
  uptimeSec: number;
  cpuPct: number;
  loadAvg1m: number;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    heapLimitMb: number;
    externalMb: number;
  };
  sqlite: {
    available: boolean;
    engine: string;
    walActive: boolean;
    dbMb: number;
    walMb: number;
    dropEventsCount: number;
  };
  stream: {
    wsClients: number;
    wsEventSeq: number;
    snapshotSeq: number;
    wsDeltaCount: number;
  };
  voalleWorker?: VoalleWorkerStatus | null;
  autonomous?: AutonomousAnalyticsSummary | null;
  collectedAt: string;
}

export interface NocScriptTemplate {
  id: string;
  name: string;
  category: string;
  description?: string;
  commands: string[];
  variables?: string[];
  allowPortBounce?: boolean;
  riskLevel?: CommandRiskLevel;
  builtIn?: boolean;
  createdBy?: string;
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface MaintenanceMissingOnu {
  serial: string;
  alias?: string;
  oltId: string;
  oltName: string;
  iface: string;
  prevRxDbm?: number | null;
  voalleClientName?: string;
  voalleContractId?: string;
  voalleContractStatus?: string;
  voalleCto?: string;
}

export interface MaintenanceExecutionLog {
  oltId: string;
  oltName: string;
  ok: boolean;
  executedAt: string;
  output: string;
  error?: string;
}

export interface MaintenancePrePostReport {
  collectedAt: string;
  preActiveCount: number;
  postActiveCount: number;
  returnedCount: number;
  missingCount: number;
  missingOnus: MaintenanceMissingOnu[];
}

export interface MaintenanceJobReport {
  ok: boolean;
  job: MaintenanceJobItem;
  executionLogs: MaintenanceExecutionLog[];
  prePostReport: MaintenancePrePostReport | null;
}

export interface AlarmEventItem {
  id: string;
  ts: string;
  kind: 'olt_down' | 'olt_recovered' | 'pon_mass_drop' | 'critical_rx' | 'test' | string;
  severity: 'critical' | 'warn' | 'info' | string;
  oltId?: string;
  oltName?: string;
  iface?: string;
  serial?: string;
  targetKey: string;
  message: string;
  dispatched?: boolean;
  mutedUntil?: string | null;
}

export interface MaintenanceJobItem {
  id: string;
  type: 'olt_backup' | 'onu_reboot' | 'presets_bulk' | 'cli_script_mass' | 'deduplicate_active_mass' | string;
  title: string;
  scheduledAt: string;
  status: 'scheduled' | 'running' | 'completed' | 'failed' | 'cancelled' | string;
  createdBy: string;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  resultSummary?: string;
  error?: string | null;
  payload?: {
    oltId?: string;
    oltIds?: string[];
    iface?: string;
    vlan?: string;
    alias?: string;
    serial?: string;
    scriptId?: string;
    commands?: string[];
    recurrence?: 'once' | 'daily' | 'weekly' | string;
    muteAlerts?: boolean;
    prePostCheck?: boolean;
    windowMinutes?: number;
  };
  executionLogs?: MaintenanceExecutionLog[];
  prePostReport?: MaintenancePrePostReport | null;
}

export interface ConfigDiffResponse {
  ok: boolean;
  oltId: string;
  oltName: string;
  from: string;
  to: string;
  addedLines: number;
  removedLines: number;
  unchangedLines: number;
  truncated?: boolean;
  lines: { type: 'eq' | 'add' | 'del' | 'sep'; lineA?: number; lineB?: number; text: string }[];
}

export interface AuditLogEntry {
  id: string;
  ts: string;
  category: 'olt_write' | 'ssh_terminal' | 'onu_script' | 'config_change' | 'inventory' | 'release' | 'auth' | string;
  action: string;
  status: 'ok' | 'error' | 'blocked';
  actorUser: string;
  sshAccountUsed: string;
  clientIp: string;
  workstationHost: string;
  workstationUser: string;
  originRole: string;
  serverRole: string;
  serverHost: string;
  oltId: string;
  oltName: string;
  oltHost: string;
  iface: string;
  serial: string;
  summary: string;
  commands: string[];
  detail: string;
  durationMs: number;
}

export interface AuditLogsResponse {
  ok: boolean;
  total: number;
  entries: AuditLogEntry[];
  actors: string[];
  olts: { oltId: string; oltName: string; oltHost: string }[];
  retentionDays: number;
  oldestDate: string | null;
  newestDate: string | null;
}

export interface ReleaseUpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'up_to_date' | 'error';
  role?: string;
  currentVersion: string;
  latestVersion?: string;
  minVersion?: string;
  mandatory?: boolean;
  countdownSec?: number;
  changelog?: string;
  repoUrl?: string;
  assetKey?: string;
  filename?: string;
  sha256?: string;
  progressPct?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  needsAuth?: boolean;
  error?: string;
}

export interface ClusterRevisions {
  inventory: string;
  layout: string;
  cache: string;
  onuTracker: string;
  audit: string;
  releases: string;
}

export interface ClusterNodeEntry {
  nodeId: string;
  role: string;
  hostname: string;
  ip: string;
  osUser?: string;
  operatorUser?: string;
  standby?: boolean;
  sshSessionsCount?: number;
  appVersion: string;
  mode: string;
  operatorProfile?: OperatorProfileName | string;
  failoverEligible?: boolean;
  online: boolean;
  paired: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  lastSyncAt: string | null;
  syncOk: boolean;
  mirroredReleasesVersion: string;
  revisions: Partial<ClusterRevisions>;
}

export interface RemoteSessionCommand {
  id?: string;
  action: 'logout' | 'standby' | 'resume';
  targetNodeId?: string;
  by?: string;
  issuedAt?: string;
}

export interface TelemetryEventItem {
  eventId: string;
  ts: string;
  tsEpoch?: number;
  installId?: string;
  bootId?: string;
  nodeId?: string;
  role: string;
  appVersion: string;
  hostname?: string;
  clientIp?: string;
  operatorUser?: string;
  component: string;
  eventType: string;
  level: string;
  fingerprint: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface TelemetryFingerprintGroup {
  fingerprint: string;
  component: string;
  eventType: string;
  level: string;
  count: number;
  stationCount: number;
  lastSeen: string;
  sampleMessage: string;
}

export interface TelemetryQueryResponse {
  ok: boolean;
  total: number;
  matchedCount: number;
  events: TelemetryEventItem[];
  stats: {
    byLevel: Record<string, number>;
    byRole: Record<string, number>;
    byCategory?: Record<string, number>;
    byVersion?: Record<string, number>;
    totalErrors?: number;
  };
  facets?: {
    versions: string[];
    actors: string[];
    categories: string[];
    eventTypes: string[];
  };
  versionHealth?: {
    version: string;
    total: number;
    errors: number;
    bootCount: number;
    stationsCount: number;
  }[];
  groups: TelemetryFingerprintGroup[];
}

export interface ClusterNodesResponse {
  ok: boolean;
  serverInfo: ServerInfo;
  revisions: ClusterRevisions;
  lastReconcileAt: string | null;
  nodes: ClusterNodeEntry[];
}

export interface AppConfig {
  initialized?: boolean;
  vaultLocked?: boolean;
  hasClusterPassiveVault?: boolean;
  cityName: string;
  pingIntervalSec: number;
  autoRefreshMin?: number;
  idleTimeoutMin?: number;
  unconfRefreshSec?: number;
  sshTimeoutMs: number;
  snmpEnabled?: boolean;
  hasSnmpCommunity?: boolean;
  snmpPollSec?: number;
  sharedCacheDir?: string;
  cluster?: ClusterConfig;
  releaseRepo?: ReleaseRepoConfig;
  audit?: AuditConfig;
  accessControl?: AccessControlConfig;
  alarms?: AlarmsConfig;
  backupSchedule?: BackupScheduleConfig;
  serverAccountConfigured?: boolean;
  serverAccountUsername?: string;
  universalUsername: string;
  hasUniversalPassword: boolean;
  customOlts: {
    id: string;
    name: string;
    host: string;
    port: number;
    originGroup?: string;
    username: string;
    hasPassword: boolean;
    notes: string;
  }[];
  oltOverrides: Record<
    string,
    {
      customUsername?: string;
      hasCustomPassword?: boolean;
      hasCustomSnmpCommunity?: boolean;
      notes?: string;
    }
  >;
  sshHosts?: SavedSshHost[];
  presetsCustomized?: boolean;
  presets?: ProvisionPreset[];
}

export type SearchVerdict =
  | 'ATIVA_PROVISIONADA'
  | 'PROVISIONADA_INATIVA'
  | 'PROVISIONADA_INVALID'
  | 'DESPROVISIONADA'
  | 'NA_BLACKLIST'
  | 'EM_VARIOS_LUGARES'
  | 'NAO_ENCONTRADA';

export interface SearchOnuCard {
  serial: string;
  alias: string;
  verdict: SearchVerdict;
  where: {
    oltId: string | null;
    oltName: string | null;
    oltHost: string | null;
    iface: string;
    slot: number | null;
    port: number | null;
    onuIndex: number | null;
  };
  status: string;
  statusSince: string | null;
  activeForSec: number | null;
  statusSinceExact: boolean;
  signal: {
    rxDbm: number | null;
    rssiDbm: number | null;
    band: OpticalBand | 'unknown';
  };
  lastSeenAt: string | null;
  dataAgeSec: number | null;
  flowProfile: string;
  vlans: string[];
  macs: { mac: string; vlan: string }[];
  iphost: string;
  iphostCidr?: string;
  iphostGw?: string;
  wanMac?: string;
  provisionedLocations?: {
    oltId: string;
    oltName: string;
    iface: string;
    status: string;
    alias: string;
    iphost?: string;
  }[];
  model: string;
  blacklist: {
    oltId: string;
    oltName: string;
    slot: string;
    port: string;
    serial: string;
    cause: string;
    lastSeenAt: string;
  }[];
  unconfigured: {
    oltId: string;
    oltName: string;
    iface: string;
    model: string;
    firstSeenAt: string | null;
    activeNow: boolean;
  }[];
  conflicts: string[];
  moves: { oltId: string; oltName: string; iface: string; at: string }[];
}

export interface SearchResponse {
  ok?: boolean;
  batch: boolean;
  query: string;
  elapsedMs?: number;
  searchedOlts?: number;
  cards: SearchOnuCard[];
  oltHits: { id: string; name: string; host: string; status: string }[];
}

export interface LocateProgressEvent {
  done: number;
  total: number;
  oltId: string;
  oltName: string;
  foundHere: boolean;
}

export interface SnmpTestResult {
  oltId: string;
  oltName: string;
  ok: boolean;
  latencyMs: number | null;
  cpuPct?: number | null;
  sysDescr?: string;
  usedOverride?: boolean;
  error: string | null;
}

export interface SnmpAutodetectResponse {
  ok: boolean;
  detectedCount: number;
  totalTested: number;
  perOlt: SnmpTestResult[];
}

export interface ConfMeta {
  name?: string;
  unlocked?: boolean;
  needsCustomMaster?: boolean;
}

export interface ServerInfo {
  role: 'server' | 'admin' | 'backup';
  tier?: 1 | 2 | 3;
  servingLan?: boolean;
  pollingProfile?: 'server' | 'admin' | 'backup';
  instanceId?: string;
  version: string;
  buildId?: string;
  storageEngine?: string;
  initialized?: boolean;
  serverAccountConfigured?: boolean;
  serverAccountUsername?: string;
  minClientVersion?: string | null;
  latestReleaseVersion?: string;
  downloadsPath?: string;
  hostname: string;
  port: number;
  oltsCount?: number;
  clientsCount?: number;
  connectedNodesCount?: number;
  primaryServerActiveUrl?: string | null;
  repoDisabledByPrimaryServer?: boolean;
  revisions?: ClusterRevisions | null;
  ips?: string[];
  macs?: string[];
  cluster?: ClusterConfig;
  integrations?: {
    voalleSync?: boolean;
    hubSync?: boolean;
    webConsole?: boolean;
  };
}

export type ClientModeTag =
  | 'client'
  | 'client-failover-admin'
  | 'auto-disabled-admin'
  | 'admin-active'
  | 'admin-failover'
  | 'backup'
  | 'server-setup'
  | 'server-console'
  | null;

declare global {
  interface Window {
    __PARKSNM_BUSY_INTERACTION__?: boolean;
    pywebview?: {
      api?: {
        read_clipboard?: () => Promise<string> | string;
        write_clipboard?: (t: string) => Promise<boolean> | boolean;
        discover_server?: () => Promise<{ ok: boolean; url?: string; hostname?: string; role?: string }>;
        connect_to_server?: (url: string) => Promise<{ ok: boolean; error?: string; url?: string }>;
        retry_upstream_now?: () => Promise<{ ok: boolean; url?: string; mode?: string; message?: string }>;
        get_cluster_status?: () => Promise<{
          ok: boolean;
          version?: string;
          nodeId?: string;
          role?: string;
          mode?: string;
          activeUrl?: string;
          pendingFailbackUrl?: string | null;
          pendingFailbackLabel?: string;
          pendingCommands?: RemoteSessionCommand[];
          pairingRequired?: boolean;
          lastSyncAt?: string | null;
          lastSyncError?: string | null;
          mirroredReleasesVersion?: string;
          cluster?: ClusterConfig;
        }>;
        set_ui_busy?: (busy: boolean) => Promise<{ ok: boolean }> | void;
        get_local_prefs?: () => Promise<{ theme?: string; inspectorOpen?: boolean }>;
        save_local_prefs?: (patch: { theme?: string; inspectorOpen?: boolean }) => Promise<{
          theme?: string;
          inspectorOpen?: boolean;
        }>;
        save_local_operator?: (
          username: string,
          password: string,
          token?: string,
          remember?: boolean,
          upstream_url?: string
        ) => Promise<{ ok: boolean; saved?: boolean }>;
        load_local_operator?: () => Promise<{
          ok: boolean;
          remember?: boolean;
          username?: string;
          password?: string;
          token?: string;
          upstreamUrl?: string;
        }>;
        update_local_operator_token?: (token: string, upstream_url?: string) => Promise<{ ok: boolean; saved?: boolean }>;
        clear_local_operator?: () => Promise<{ ok: boolean }>;
        set_station_telemetry?: (
          operatorUser?: string,
          standby?: boolean,
          sshCount?: number
        ) => Promise<{ ok: boolean }>;
        pair_admin_server?: (password: string) => Promise<{
          ok: boolean;
          error?: string;
          status?: Record<string, unknown>;
        }>;
        trigger_cluster_sync?: () => Promise<{
          ok: boolean;
          error?: string;
          status?: Record<string, unknown>;
        }>;
        switch_to_backup_mode?: () => Promise<{ ok: boolean; url?: string; error?: string }>;
        save_cluster_settings?: (patch: Record<string, string>) => Promise<{ ok: boolean }>;
        set_primary_server?: (
          rawUrl: string,
          connectNow?: boolean,
          saveIfOffline?: boolean
        ) => Promise<{
          ok: boolean;
          connected?: boolean;
          savedOffline?: boolean;
          cleared?: boolean;
          url?: string;
          hostname?: string;
          error?: string;
          message?: string;
        }>;
        get_update_status?: () => Promise<ReleaseUpdateState>;
        check_for_updates?: (repoUrl?: string) => Promise<ReleaseUpdateState>;
        apply_update_now?: (repoPassword?: string) => Promise<{ ok: boolean; started?: boolean; error?: string }>;
        open_downloads_portal?: () => Promise<{ ok: boolean; url?: string }>;
        get_workstation_identity?: () => Promise<{
          hostname?: string;
          osUser?: string;
          lanIp?: string;
          role?: string;
          appVersion?: string;
        }>;
        get_cluster_auth_token?: () => Promise<string>;
        report_ui_telemetry?: (
          component: string,
          eventType: string,
          level?: string,
          message?: string,
          data?: Record<string, unknown>
        ) => Promise<{ ok: boolean; eventId?: string }>;
        get_telemetry_context?: () => Promise<{
          ok: boolean;
          installId?: string;
          bootId?: string;
          nodeId?: string;
          role?: string;
          appVersion?: string;
          faultTail?: string;
          events?: TelemetryEventItem[];
        }>;
        save_file_to_downloads?: (
          filename: string,
          content: string,
          isBase64?: boolean
        ) => Promise<{ ok: boolean; path?: string; filename?: string; dir?: string; bytes?: number; error?: string }>;
        reveal_in_downloads?: (targetPath?: string) => Promise<{ ok: boolean; dir?: string; error?: string }>;
        send_diagnostic_bundle?: () => Promise<{
          ok: boolean;
          path?: string;
          filename?: string;
          error?: string;
        }>;
        voalle_get_status?: (operatorUser?: string) => Promise<any>;
        voalle_login?: (
          operatorUser: string,
          login: string,
          password: string,
          otpSecret?: string,
          remember?: boolean,
          mfaCode?: string
        ) => Promise<any>;
        voalle_submit_mfa?: (operatorUser: string, code: string, useBackupCode?: boolean) => Promise<any>;
        voalle_logout?: (operatorUser: string, forgetCredentials?: boolean) => Promise<{ ok: boolean }>;
        voalle_search?: (operatorUser: string, query: string, searchType?: string) => Promise<any>;
        voalle_sync_batch?: (operatorUser?: string, limit?: number) => Promise<any>;
        set_operator_failover_policy?: (profile?: string, failoverEligible?: boolean) => Promise<{
          ok: boolean;
          profile?: string;
          failoverEligible?: boolean;
        }>;
      };
    };
  }
}

export interface BootstrapResponse {
  authRequired?: boolean;
  operator?: OperatorSessionInfo | null;
  oltsForLogin?: { id: string; name: string; host: string; status: string }[];
  meta: ConfMeta;
  error: string | null;
  olts: OltDevice[];
  snapshot: Snapshot;
  config: AppConfig;
  macros: { label: string; cmd: string }[];
  serverInfo?: ServerInfo;
}

export type MainTab = 'city' | 'ne' | 'performance' | 'ssh' | 'settings';

export type OpticalBand = 'excellent' | 'good' | 'warn' | 'critical' | 'inactive';

export interface WorkbenchLayout {
  theme?: string;
  inspectorOpen?: boolean;
  topologyPositions?: Record<string, { x: number; y: number }>;
}

export type WorkspaceTabKind =
  | 'topology'
  | 'olt-shelf'
  | 'olt-onus'
  | 'olt-unauth'
  | 'olt-profiles'
  | 'olt-traffic'
  | 'olt-history'
  | 'global-query'
  | 'global-unauth'
  | 'global-blacklist'
  | 'global-anomalies'
  | 'global-macs'
  | 'optical-analysis'
  | 'advanced-tools'
  | 'auto-inspection'
  | 'network-tools'
  | 'audit-logs'
  | 'cluster-nodes'
  | 'telemetry'
  | 'operations'
  | 'performance'
  | 'ssh'
  | 'settings';

export type AdvancedSubTool = 'migration' | 'batch' | 'profiles-compare' | 'backup-diff' | 'cli';

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  pinned?: boolean;
  oltId?: string;
  iface?: string;
  highlightSerial?: string | null;
  opticalBand?: 'ALL' | OpticalBand;
  subTool?: AdvancedSubTool;
  operationsSubTab?: 'incidents' | 'alarms' | 'maintenance' | 'reports' | 'notes';
  clusterSubTab?: 'stations' | 'users';
  userFilter?: string;
}

export interface OnuFullHistoryResponse {
  ok: boolean;
  serial: string;
  serialKey: string;
  days: number;
  classification: 'estavel' | 'atencao' | 'oscilante' | 'intermitente' | 'inativa_cronica';
  stabilityScore: number;
  isChronicInactive: boolean;
  inventory?: {
    serial: string;
    oltId: string;
    oltName: string;
    iface: string;
    alias: string;
    status: string;
    rxDbm: number | null;
    oltRssiDbm: number | null;
    firstSeenAt: string;
    lastSeenAt: string;
    lastOnlineAt?: string | null;
    lastOfflineAt?: string | null;
    daysInactive: number;
    isChronicInactive: boolean;
  } | null;
  opticalSummary: {
    samplesCount: number;
    currentRxDbm: number | null;
    minRxDbm: number | null;
    maxRxDbm: number | null;
    avgRxDbm: number | null;
    deltaRxDb: number | null;
    currentRssiDbm: number | null;
    minRssiDbm: number | null;
    maxRssiDbm: number | null;
    avgRssiDbm: number | null;
  };
  opticalSeries: {
    sampledAt: string;
    rxDbm: number | null;
    oltRssiDbm: number | null;
    txDbm: number | null;
    status: string;
    sampleReason: string;
    oltId: string;
    iface: string;
  }[];
  errorSummary?: {
    samplesCount: number;
    totalBip8Delta: number;
    totalFecUncorrDelta: number;
    totalCrcDelta: number;
    latestBip8: number;
    latestFecUncorr: number;
    latestCrc: number;
  };
  errorSeries?: {
    sampledAt: string;
    bip8Errors: number;
    fecCorrected: number;
    fecUncorrected: number;
    ploamCrc: number;
    omciCrc: number;
    bip8Delta: number;
    fecUncorrDelta: number;
    crcDelta: number;
    sampleReason: string;
  }[];
  causeBreakdown?: {
    fibraLos: number;
    energiaDyingGasp: number;
    erroLinha: number;
    quedaPonOlt: number;
    indeterminada: number;
  };
  uptimeBuckets?: {
    bucket: string;
    state: 'ok' | 'warn' | 'down' | 'no_data';
    uptimePct: number | null;
    dropsCount: number;
    primaryCause: string;
    maxErrorDelta: number;
    avgRxDbm: number | null;
  }[];
  duplicateLocations?: {
    oltId: string;
    oltName: string;
    iface: string;
    status: string;
    lastSeenAt: string;
  }[];
  flaps: {
    flaps1h: number;
    flaps24h: number;
    flaps7d: number;
    lastDropAt?: string | null;
    lastRecoverAt?: string | null;
  };
  dropSummary: {
    drops24h: number;
    drops7d: number;
    drops30d: number;
    totalDowntimeSec30d: number;
    avgDowntimeSec: number;
  };
  dropBuckets: { bucket: string; count: number }[];
  drops: {
    id: number;
    oltId: string;
    oltName: string;
    iface: string;
    serial: string;
    alias: string;
    cause: string;
    droppedAt: string;
    recoveredAt: string | null;
    durationSec: number | null;
    incidentId: string | null;
  }[];
  findings: any[];
  annotations: ManualNoteItem[];
}

export interface OltFullHistoryResponse {
  ok: boolean;
  oltId: string;
  days: number;
  olt?: {
    id: string;
    name: string;
    alias: string;
    host: string;
    originGroup: string;
    status: string;
    latencyMs: number | null;
    availabilityPct: number | null;
  };
  summary: {
    samplesCount: number;
    availabilityPct: number | null;
    avgLatencyMs: number | null;
    peakCpuPct: number | null;
    peakRamPct: number | null;
    peakRxMbps: number | null;
    peakTxMbps: number | null;
    oltDropsCount: number;
    totalOnuDropsPeriod: number;
  };
  healthSeries: {
    sampledAt: string;
    reachable: boolean;
    latencyMs: number | null;
    cpuPct: number | null;
    ramPct: number | null;
    tempC: number | null;
    totalOnus: number;
    onlineOnus: number;
    offlineOnus: number;
    invalidOnus: number;
    unconfOnus: number;
    rxMbps: number | null;
    txMbps: number | null;
    sampleReason: string;
  }[];
  dropBuckets: { bucket: string; count: number }[];
  dropCauses: { cause: string; count: number }[];
  ponFlaps: {
    scopeKey: string;
    oltId: string;
    iface: string;
    drops1h: number;
    drops24h: number;
    flappingCount: number;
    topSerials: { serial: string; count24h: number }[];
    lastFlapAt: string | null;
  }[];
  topUnstableOnus: {
    serial?: string;
    serialKey?: string;
    oltId: string;
    iface: string;
    alias: string;
    flaps1h: number;
    flaps24h: number;
    flaps7d: number;
    lastDropAt: string | null;
    lastRecoverAt: string | null;
  }[];
  opticalDegradation: {
    serial: string;
    alias: string;
    iface: string;
    currentRxDbm: number | null;
    avgRxDbm: number | null;
    bestRxDbm?: number | null;
    deltaDb: number;
    samplesCount?: number;
  }[];
  events: {
    source: 'olt' | 'pon';
    eventType: string;
    severity: string;
    iface: string;
    affectedCount: number;
    details: Record<string, any>;
    occurredAt: string;
  }[];
  findings: any[];
}

export interface OnuStabilityBadge {
  stabilityScore: number;
  classification: 'estavel' | 'atencao' | 'oscilante' | 'intermitente' | 'erros_linha' | 'inativa_cronica';
  drops7d: number;
  flaps24h: number;
  lastErrorDelta: number;
  fecUncorrected: number;
  crcErrors: number;
  lastDropReason: string;
  isDuplicate: boolean;
  duplicateCount: number;
  sparkRx: number[];
}

export interface PonXrayOnuItem {
  serialKey: string;
  serial: string;
  alias: string;
  onuIndex: number | null;
  status: string;
  model: string;
  distanceM: number | null;
  rxDbm: number | null;
  oltRssiDbm: number | null;
  stabilityScore: number;
  classification: string;
  drops7d: number;
  flaps24h: number;
  bip8Errors: number;
  fecUncorrected: number;
  crcErrors: number;
  lastErrorDelta: number;
  lastDropReason: string;
  isDuplicate: boolean;
  duplicateLocations: { oltId: string; oltName: string; iface: string; status: string }[];
  sparkRx: number[];
  tileState: 'healthy' | 'warn' | 'critical';
}

export interface PonXrayResponse {
  ok: boolean;
  oltId: string;
  iface: string;
  days: number;
  maturity: { spanDays: number; earliestAt: string | null; samplesCount: number };
  summary: {
    totalOnus: number;
    activeOnus: number;
    healthyCount: number;
    warnCount: number;
    criticalCount: number;
    errorOnusCount: number;
    duplicateOnusCount: number;
    realDropsPeriod: number;
    avgRxDbm: number | null;
    avgRssiDbm: number | null;
    ponInputErrorsDelta: number;
    ponOutputErrorsDelta: number;
    ponDroppedDelta: number;
  };
  onus: PonXrayOnuItem[];
  ponErrorSeries: {
    sampledAt: string;
    inputErrors: number;
    outputErrors: number;
    inputDropped: number;
    deltaInErr: number;
    deltaOutErr: number;
    deltaDrop: number;
    sfpTempC: number | null;
  }[];
}

export type InspectorTarget =
  | { kind: 'city' }
  | { kind: 'olt'; oltId: string }
  | { kind: 'pon'; oltId: string; iface: string }
  | { kind: 'uplink'; oltId: string; iface: string };
