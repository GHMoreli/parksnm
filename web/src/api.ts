import type {
  AlarmEventItem,
  AuditConfig,
  AuditLogsResponse,
  AutonomousAnalyticsReport,
  BootstrapResponse,
  ClusterNodeEntry,
  ClusterNodesResponse,
  ConfigDiffResponse,
  InternalServerHealth,
  MaintenanceJobItem,
  MaintenanceJobReport,
  ManualNoteItem,
  MutedMaintenanceScope,
  NocScriptTemplate,
  OltDevice,
  OnuDiagnosticData,
  OnuSignalSample,
  OperatorSessionInfo,
  OutageIncidentItem,
  OutageRadarResponse,
  ParksPonDetail,
  ParksSummary,
  ProvisionPreset,
  SearchOnuCard,
  SearchResponse,
  SnmpAutodetectResponse,
  SnmpTestResult,
  TelemetryQueryResponse,
  VoalleCacheRecord,
  VoalleStatusResponse,
  VoalleWorkerStatus,
  WorkbenchLayout
} from './types';

const OPERATOR_SESSION_KEY = 'parksnm_operator_session';
const STATION_NODE_ID_KEY = 'parksnm_station_node_id';

export function getOrInitLocalNodeId(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('nodeId');
    if (fromUrl && fromUrl.trim()) {
      const clean = fromUrl.trim();
      window.localStorage.setItem(STATION_NODE_ID_KEY, clean);
      return clean;
    }
    const existing = window.localStorage.getItem(STATION_NODE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(STATION_NODE_ID_KEY, generated);
    return generated;
  } catch {
    return 'local-station';
  }
}

export function setLocalNodeId(nodeId: string) {
  const clean = String(nodeId || '').trim();
  if (!clean) return;
  try {
    window.localStorage.setItem(STATION_NODE_ID_KEY, clean);
  } catch {}
}

export function getOperatorToken(): string {
  try {
    const localTok = window.localStorage.getItem(OPERATOR_SESSION_KEY);
    if (localTok) return localTok;
    const legacySessionTok = window.sessionStorage.getItem(OPERATOR_SESSION_KEY);
    if (legacySessionTok) {
      window.localStorage.setItem(OPERATOR_SESSION_KEY, legacySessionTok);
      window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
      return legacySessionTok;
    }
    return '';
  } catch {
    return '';
  }
}

export function setOperatorToken(token: string) {
  try {
    if (token) {
      window.localStorage.setItem(OPERATOR_SESSION_KEY, token);
      window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
    } else {
      window.localStorage.removeItem(OPERATOR_SESSION_KEY);
      window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
    }
  } catch {}
}

export function clearOperatorToken() {
  try {
    window.localStorage.removeItem(OPERATOR_SESSION_KEY);
    window.sessionStorage.removeItem(OPERATOR_SESSION_KEY);
  } catch {}
}

export function isWebBrowserConsoleMode(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const hasPyWebview = Boolean((window as any).pywebview?.api);
    if (hasPyWebview) return false;
    const p = String(window.location.pathname || '');
    const clientParam = new URLSearchParams(window.location.search).get('clientMode');
    return p === '/web' || p.startsWith('/web/') || clientParam === 'web' || !hasPyWebview;
  } catch {
    return false;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getOperatorToken();
  const nodeId = getOrInitLocalNodeId();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {})
  };
  if (token) {
    headers['X-ParksNM-Session'] = token;
  }
  if (nodeId) {
    headers['X-ParksNM-Node-Id'] = nodeId;
  }
  if (isWebBrowserConsoleMode()) {
    headers['X-ParksNM-Client-Mode'] = 'web';
  }
  const res = await fetch(url, {
    ...init,
    headers
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && (data as { authRequired?: boolean }).authRequired) {
    clearOperatorToken();
    window.dispatchEvent(new CustomEvent('parksnm-auth-required'));
  }
  if (!res.ok) {
    const err = new Error(
      (data as { message?: string; reason?: string }).message ||
        (data as { reason?: string }).reason ||
        `HTTP ${res.status}`
    ) as Error & { status?: number; code?: string; activeOperator?: string };
    err.status = res.status;
    err.code = (data as { code?: string }).code;
    err.activeOperator = (data as { activeOperator?: string }).activeOperator;
    throw err;
  }
  return data as T;
}

export const api = {
  bootstrap: () => req<BootstrapResponse>('/api/bootstrap'),
  syncMRemote: () => req<{ ok: boolean; count: number }>('/api/sync', { method: 'POST' }),
  unlockMaster: (masterPassword: string) =>
    req<{ ok: boolean }>('/api/unlock', {
      method: 'POST',
      body: JSON.stringify({ masterPassword })
    }),
  pingAll: () => req<{ ok: boolean }>('/api/ping-all', { method: 'POST' }),
  toggleProgressive: () => req<{ ok: boolean }>('/api/progressive/toggle', { method: 'POST' }),
  refreshProgressive: () => req<{ ok: boolean }>('/api/progressive/refresh', { method: 'POST' }),
  refreshOltPorts: (id: string) =>
    req<{ ok: boolean; scheduled?: number; reason?: string }>(
      `/api/olt/${encodeURIComponent(id)}/refresh-ports`,
      { method: 'POST' }
    ),
  enterStandby: (reason?: string) =>
    req<{ ok: boolean; standby: boolean; scope?: string }>('/api/session/standby', {
      method: 'POST',
      body: JSON.stringify({ reason: reason || 'Inatividade', nodeId: getOrInitLocalNodeId() })
    }),
  resumeSession: () =>
    req<{ ok: boolean; standby: boolean; scope?: string }>('/api/session/resume', {
      method: 'POST',
      body: JSON.stringify({ nodeId: getOrInitLocalNodeId() })
    }),
  setFocusedPort: (payload: { oltId: string; iface: string; active?: boolean }) =>
    req<{ ok: boolean }>('/api/focus-port', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  pingOlt: (id: string) => req<{ ok: boolean }>(`/api/olt/${encodeURIComponent(id)}/ping`, { method: 'POST' }),
  collectSummary: (id: string) =>
    req<{ ok: boolean; reason?: string; summary?: ParksSummary }>(
      `/api/olt/${encodeURIComponent(id)}/collect-summary`,
      { method: 'POST' }
    ),
  collectPonPort: (id: string, iface: string) =>
    req<{ ok: boolean; reason?: string; detail?: ParksPonDetail }>(
      `/api/olt/${encodeURIComponent(id)}/pon/collect`,
      { method: 'POST', body: JSON.stringify({ iface }) }
    ),
  prefetchPon: (id: string, iface: string) =>
    req<{ ok: boolean; cached?: boolean; fresh?: boolean; queued?: boolean; skipped?: boolean }>(
      `/api/olts/${encodeURIComponent(id)}/pon/${encodeURIComponent(iface)}/prefetch`,
      { method: 'POST', body: JSON.stringify({}) }
    ),
  inspectOnu: (id: string, serial: string, iface?: string, refreshMacs?: boolean) =>
    req<{ ok: boolean; reason?: string; diagnostic?: OnuDiagnosticData }>(
      `/api/olt/${encodeURIComponent(id)}/onu/inspect`,
      { method: 'POST', body: JSON.stringify({ serial, iface, refreshMacs: Boolean(refreshMacs) }) }
    ),
  lookupOnu: (id: string, serial: string, iface?: string) =>
    req<{ ok: boolean; reason?: string; raw?: string }>(
      `/api/olt/${encodeURIComponent(id)}/onu/lookup`,
      { method: 'POST', body: JSON.stringify({ serial, iface }) }
    ),
  provisionOnu: (
    id: string,
    payload: {
      iface: string;
      serial: string;
      alias?: string;
      flowProfile?: string;
      vlanProfile?: string;
      uniPort?: string;
      ethernetProfile?: string;
      mgmtIp?: string;
      mgmtMask?: string;
      mgmtGw?: string;
      isEdit?: boolean;
      saveConfig?: boolean;
    }
  ) =>
    req<{ ok: boolean; reason?: string; raw?: string; postRefresh?: { unconfiguredCount?: number } | null }>(
      `/api/olt/${encodeURIComponent(id)}/onu/provision`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  replaceOnu: (
    id: string,
    payload: {
      iface: string;
      oldSerial: string;
      newSerial: string;
      alias?: string;
      flowProfile?: string;
      vlanProfile?: string;
      uniPort?: string;
      ethernetProfile?: string;
      mgmtIp?: string;
      mgmtMask?: string;
      mgmtGw?: string;
      saveConfig?: boolean;
    }
  ) =>
    req<{ ok: boolean; reason?: string; raw?: string; postRefresh?: { unconfiguredCount?: number } | null }>(
      `/api/olt/${encodeURIComponent(id)}/onu/replace`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  removeOnu: (id: string, payload: { iface: string; serial: string; saveConfig?: boolean }) =>
    req<{ ok: boolean; reason?: string; raw?: string; postRefresh?: { unconfiguredCount?: number } | null }>(
      `/api/olt/${encodeURIComponent(id)}/onu/remove`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  applyOnuPreset: (id: string, payload: { iface: string; serial: string; commands: string[]; label?: string }) =>
    req<{ ok: boolean; reason?: string; raw?: string; sshAccountUsed?: string }>(
      `/api/olt/${encodeURIComponent(id)}/onu/apply-preset`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  enableOnu: (id: string, payload: { iface: string; serial: string }) =>
    req<{ ok: boolean; reason?: string; raw?: string; summaryText?: string }>(
      `/api/olt/${encodeURIComponent(id)}/onu/enable`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  enableAllOnusOnPort: (id: string, payload: { iface: string }) =>
    req<{ ok: boolean; reason?: string; raw?: string }>(
      `/api/olt/${encodeURIComponent(id)}/pon/enable-all`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateOnuStatus: (id: string, payload: { serial: string }) =>
    req<{ ok: boolean; reason?: string; raw?: string }>(
      `/api/olt/${encodeURIComponent(id)}/onu/update-status`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  removeOnuDuplicatesAll: (
    serial: string,
    payload?: {
      keepOltId?: string;
      keepIface?: string;
      targets?: { oltId: string; iface: string }[];
      saveConfig?: boolean;
    }
  ) =>
    req<{
      ok: boolean;
      reason?: string;
      removedCount?: number;
      removed?: { oltId: string; oltName: string; iface: string }[];
      errors?: { oltId: string; oltName: string; iface: string; reason: string }[];
    }>(`/api/onu/${encodeURIComponent(serial)}/remove-duplicates`, {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  deduplicateAllActive: (payload?: { dryRun?: boolean; saveConfig?: boolean; oltIdFilter?: string }) =>
    req<{
      ok: boolean;
      dryRun?: boolean;
      eligibleCount?: number;
      totalRemovals?: number;
      processedSerials?: number;
      removedCount?: number;
      skippedCount?: number;
      savedOlts?: string[];
      plan?: any[];
      removed?: any[];
      skipped?: any[];
      errors?: any[];
    }>('/api/onu/deduplicate-all-active', {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  clearOnuBlacklistAll: (
    serial: string,
    payload?: {
      targets?: { oltId: string; iface?: string; slot?: string; port?: string }[];
    }
  ) =>
    req<{
      ok: boolean;
      reason?: string;
      clearedCount?: number;
      cleared?: { oltId: string; oltName: string; iface: string; serial: string }[];
      errors?: { oltId: string; oltName: string; reason: string }[];
    }>(`/api/onu/${encodeURIComponent(serial)}/clear-blacklist-all`, {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  clearBlacklistBatch: (items: { oltId: string; iface: string; serial: string }[]) =>
    req<{
      ok: boolean;
      reason?: string;
      clearedCount?: number;
      cleared?: { oltId: string; oltName: string; iface: string; serial: string }[];
      errors?: { oltId: string; oltName: string; reason: string }[];
    }>('/api/blacklist/clear-batch', {
      method: 'POST',
      body: JSON.stringify({ items })
    }),
  resolveLosFixa: (
    serial: string,
    payload?: { saveConfig?: boolean; waitMaxSec?: number; targetOltIds?: string[] }
  ) =>
    req<{
      ok: boolean;
      serial: string;
      previousConfig: {
        oltId: string;
        oltName: string;
        iface: string;
        alias: string;
        flowProfile: string;
        vlanProfile: string;
        uniPort: string;
        ethernetProfile: string;
        mgmtIp: string;
      } | null;
      removedFrom: { oltId: string; oltName: string; iface: string }[];
      clearedBlacklists: { oltId: string; oltName: string; iface: string; serial: string; fallbackUsed?: boolean }[];
      discovered: {
        foundIn: 'unconfigured' | 'active';
        oltId: string;
        oltName: string;
        iface: string;
        serial: string;
        model: string;
        status: string;
        rxDbm: number | null;
        rssiDbm: number | null;
        alias?: string;
        discoveredAt: string;
      } | null;
      steps: { phase: string; status: string; message: string }[];
      errors: { oltId?: string; oltName?: string; iface?: string; reason: string }[];
      executedCommands: string[];
      durationMs: number;
      reason?: string;
    }>(`/api/onu/${encodeURIComponent(serial)}/resolve-los-fixa`, {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  batchRemoveOnus: (id: string, payload: { items: { iface: string; serial: string }[]; saveConfig?: boolean }) =>
    req<{ ok: boolean; reason?: string; raw?: string; postRefresh?: { unconfiguredCount?: number } | null }>(
      `/api/olt/${encodeURIComponent(id)}/onu/batch-remove`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  batchExec: (
    id: string,
    payload: {
      commands: string[];
      label?: string;
      confirmedRisk?: boolean;
      autoBackupBefore?: boolean;
      allowPortBounce?: boolean;
    }
  ) =>
    req<{ ok: boolean; reason?: string; raw?: string; riskLevel?: string; preBackupFilename?: string | null }>(
      `/api/olt/${encodeURIComponent(id)}/batch-exec`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  getParksCliCatalog: () => req<{ ok: boolean; catalog: any[] }>('/api/parks/cli-catalog'),
  execParksCli: (
    id: string,
    payload: {
      catalogId?: string;
      commands?: string[];
      iface?: string;
      serial?: string;
      label?: string;
      confirmedRisk?: boolean;
      autoBackupBefore?: boolean;
      allowPortBounce?: boolean;
    }
  ) =>
    req<{
      ok: boolean;
      raw?: string;
      output?: string;
      executedCommands?: string[];
      risk?: any;
      preBackupFilename?: string | null;
      reason?: string;
    }>(`/api/olt/${encodeURIComponent(id)}/cli/execute`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  previewOltRestore: (
    id: string,
    payload: { filename: string; scope?: 'iface' | 'onu'; iface?: string; serial?: string }
  ) =>
    req<{
      ok: boolean;
      scope: 'iface' | 'onu';
      iface: string;
      serial: string;
      onuCount: number;
      lineCount: number;
      commands: string[];
      impactSummary: string;
      risk: any;
    }>(`/api/olt/${encodeURIComponent(id)}/config/restore-preview`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  restoreOltConfig: (
    id: string,
    payload: {
      filename: string;
      scope?: 'iface' | 'onu';
      iface?: string;
      serial?: string;
      saveConfig?: boolean;
      autoBackupBefore?: boolean;
      confirmedRisk?: boolean;
    }
  ) =>
    req<{
      ok: boolean;
      preBackupFilename?: string | null;
      executedCommands?: string[];
      raw?: string;
      savedToFlash?: boolean;
    }>(`/api/olt/${encodeURIComponent(id)}/config/restore`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  toolPing: (host: string) =>
    req<{ ok: boolean; host: string; output: string }>('/api/tools/ping', {
      method: 'POST',
      body: JSON.stringify({ host })
    }),
  toolTracert: (host: string) =>
    req<{ ok: boolean; host: string; output: string }>('/api/tools/tracert', {
      method: 'POST',
      body: JSON.stringify({ host })
    }),
  execOnuScript: (payload: {
    host: string;
    port?: number;
    username?: string;
    password?: string;
    commands: string[];
    allowOnuReload?: boolean;
  }) =>
    req<{ ok: boolean; reason?: string; raw?: string; reloadDisconnected?: boolean }>('/api/tools/onu-script', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  saveStartupConfig: (id: string) =>
    req<{ ok: boolean; reason?: string; raw?: string }>(
      `/api/olt/${encodeURIComponent(id)}/config/save`,
      { method: 'POST' }
    ),
  backupRunningConfig: (id: string) =>
    req<{ ok: boolean; reason?: string; filename?: string; sizeBytes?: number; createdAt?: string; preview?: string }>(
      `/api/olt/${encodeURIComponent(id)}/config/backup`,
      { method: 'POST' }
    ),
  getBackupContent: (id: string, filename: string) =>
    req<{ ok: boolean; filename: string; content: string }>(
      `/api/olt/${encodeURIComponent(id)}/config/backups/${encodeURIComponent(filename)}`
    ),
  addOlt: (payload: { name: string; host: string; port?: number; originGroup?: string; username?: string; password?: string; notes?: string }) =>
    req<{ ok: boolean; id: string }>('/api/olts', { method: 'POST', body: JSON.stringify(payload) }),
  importOlts: (items: { name: string; host: string; port?: number; originGroup?: string; username?: string; password?: string }[]) =>
    req<{ ok: boolean; added: number; total: number }>('/api/olts/import', {
      method: 'POST',
      body: JSON.stringify({ items })
    }),
  deleteOlt: (id: string) => req<{ ok: boolean }>(`/api/olts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addSshHost: (payload: { name: string; host: string; port?: number; username?: string; password?: string }) =>
    req<{ ok: boolean }>('/api/ssh-hosts', { method: 'POST', body: JSON.stringify(payload) }),
  deleteSshHost: (id: string) => req<{ ok: boolean }>(`/api/ssh-hosts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setupFirstBoot: (payload: {
    masterPassword?: string;
    autoUnlock?: boolean;
    cityName: string;
    universalUsername?: string;
    universalPassword?: string;
    snmpCommunity?: string;
    snmpEnabled?: boolean;
    snmpPollSec?: number;
    unconfRefreshSec?: number;
    primaryServerUrl?: string;
    releasePortalPassword?: string;
    olts?: { id?: string; name: string; host: string; port?: number; originGroup?: string }[];
  }) =>
    req<{ ok: boolean }>('/api/setup/first-boot', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  saveOverride: (
    id: string,
    payload: {
      customUsername?: string;
      customPassword?: string;
      clearCustomPassword?: boolean;
      customSnmpCommunity?: string;
      clearCustomSnmpCommunity?: boolean;
      notes?: string;
      alias?: string;
    }
  ) =>
    req<{ ok: boolean; olts?: OltDevice[] }>(`/api/olt/${encodeURIComponent(id)}/override`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveOltAliases: (payload: { aliases?: Record<string, string>; applyDefaults?: boolean }) =>
    req<{ ok: boolean; olts?: OltDevice[]; aliases?: Record<string, string> }>('/api/olts/aliases', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  saveConfig: (payload: {
    cityName?: string;
    confConsPath?: string;
    pingIntervalSec?: number;
    autoRefreshMin?: number;
    idleTimeoutMin?: number;
    unconfRefreshSec?: number;
    sshTimeoutMs?: number;
    snmpEnabled?: boolean;
    snmpCommunity?: string;
    clearSnmpCommunity?: boolean;
    snmpPollSec?: number;
    sharedCacheDir?: string;
    cluster?: {
      primaryServerUrl?: string;
      adminUrl?: string;
      adminHost?: string;
      adminIp?: string;
      adminMac?: string;
    };
    customRepoUrl?: string;
    releasePortalPassword?: string;
    audit?: Partial<AuditConfig>;
    universalUsername?: string;
    universalPassword?: string;
    clearUniversalPassword?: boolean;
    presets?: ProvisionPreset[];
  }) =>
    req<{ ok: boolean }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  getPresets: () =>
    req<{ ok: boolean; presets: ProvisionPreset[]; presetsCustomized: boolean; defaultsCount: number }>('/api/presets'),
  bulkPresets: (payload: {
    action: 'patch' | 'upsert' | 'duplicate' | 'delete' | 'replace' | 'reset_defaults';
    ids?: string[];
    patch?: {
      flowProfile?: string;
      vlanProfile?: string;
      uniPort?: string;
      ethernetProfile?: string;
      modeTag?: string;
      requiresMgmtIp?: boolean;
      defaultMask?: string;
      defaultGw?: string;
      summaryHint?: string;
      compatibleModels?: string[];
      addCompatibleModels?: string[];
      removeCompatibleModels?: string[];
    };
    items?: ProvisionPreset[];
    preset?: ProvisionPreset;
    presets?: ProvisionPreset[];
  }) =>
    req<{
      ok: boolean;
      action: string;
      affectedCount: number;
      presetsCustomized: boolean;
      presets: ProvisionPreset[];
    }>('/api/presets/bulk', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  setInteractionState: (payload: {
    key: string;
    active: boolean;
    scope?: 'global' | 'olt';
    oltId?: string | null;
  }) =>
    req<{ ok: boolean; interactionPaused?: boolean }>('/api/session/interaction', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  searchOnus: (q: string, limit = 40) =>
    req<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(String(limit))}`),
  searchBySerial: (serial: string) =>
    req<{ ok: boolean; card: SearchOnuCard | null }>(`/api/search/serial?serial=${encodeURIComponent(serial)}`),
  locateOnuLive: (query: string, oltId?: string) =>
    req<SearchResponse & { backupMode?: boolean; message?: string }>('/api/search/locate', {
      method: 'POST',
      body: JSON.stringify(oltId ? { query, oltId } : { query })
    }),
  refreshUnconfiguredAll: (oltId?: string) =>
    req<{
      ok: boolean;
      backupMode?: boolean;
      message?: string;
      refreshed?: number;
      unconfiguredTotal?: number;
      blacklistTotal?: number;
    }>('/api/unconfigured/refresh', {
      method: 'POST',
      body: JSON.stringify(oltId ? { oltId } : {})
    }),
  autodetectSnmp: () =>
    req<SnmpAutodetectResponse>('/api/snmp/autodetect', { method: 'POST' }),
  testSnmp: (payload?: { oltId?: string; community?: string }) =>
    req<{ ok: boolean; results: SnmpTestResult[] }>('/api/snmp/test', {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  getLayout: () => req<{ ok: boolean; layout: WorkbenchLayout }>('/api/layout'),
  saveLayout: (patch: WorkbenchLayout) =>
    req<{ ok: boolean; layout: WorkbenchLayout }>('/api/layout', {
      method: 'PUT',
      body: JSON.stringify(patch)
    }),
  authMe: () =>
    req<{ ok: boolean; authenticated: boolean; authRequired: boolean; operator: OperatorSessionInfo | null }>('/api/auth/me'),
  authLogin: async (payload: {
    username: string;
    password: string;
    oltId?: string;
    workstationHost?: string;
    workstationUser?: string;
    workstationIp?: string;
    originRole?: string;
    nodeId?: string;
    rememberMe?: boolean;
    forceTakeover?: boolean;
  }) => {
    const extraHeaders: Record<string, string> = {};
    try {
      const clusterTok = await window.pywebview?.api?.get_cluster_auth_token?.();
      if (clusterTok) extraHeaders['X-ParksNM-Cluster-Token'] = clusterTok;
    } catch {}
    const res = await req<{ ok: boolean; token: string; operator: OperatorSessionInfo }>('/api/auth/login', {
      method: 'POST',
      headers: extraHeaders,
      body: JSON.stringify({
        ...payload,
        nodeId: payload.nodeId || getOrInitLocalNodeId(),
        rememberMe: payload.rememberMe !== false,
        forceTakeover: Boolean(payload.forceTakeover)
      })
    });
    if (res.token) setOperatorToken(res.token);
    return res;
  },
  authLogout: async () => {
    try {
      await req<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ nodeId: getOrInitLocalNodeId() })
      });
    } finally {
      clearOperatorToken();
    }
  },
  getAuditLogs: (params?: {
    actor?: string;
    status?: string;
    category?: string;
    olt?: string;
    version?: string;
    q?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.actor) qs.set('actor', params.actor);
    if (params?.status) qs.set('status', params.status);
    if (params?.category) qs.set('category', params.category);
    if (params?.olt) qs.set('olt', params.olt);
    if (params?.version) qs.set('version', params.version);
    if (params?.q) qs.set('q', params.q);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const qstr = qs.toString();
    return req<AuditLogsResponse>(`/api/audit-logs${qstr ? `?${qstr}` : ''}`);
  },
  getAuditCsvUrl: (params?: {
    actor?: string;
    status?: string;
    category?: string;
    olt?: string;
    version?: string;
    q?: string;
    from?: string;
    to?: string;
  }) => {
    const qs = new URLSearchParams();
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.actor) qs.set('actor', params.actor);
    if (params?.status) qs.set('status', params.status);
    if (params?.category) qs.set('category', params.category);
    if (params?.olt) qs.set('olt', params.olt);
    if (params?.version) qs.set('version', params.version);
    if (params?.q) qs.set('q', params.q);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    return `/api/audit-logs/export.csv?${qs.toString()}`;
  },
  getClusterNodes: () => req<ClusterNodesResponse>('/api/cluster/nodes'),
  testServerSsh: (payload: { username: string; password: string; oltId?: string }) =>
    req<{ ok: boolean; oltName?: string; oltHost?: string; message?: string }>('/api/server/test-ssh', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  controlClusterNode: (target: string, action: 'logout' | 'standby' | 'resume') =>
    req<{
      ok: boolean;
      action: string;
      affectedCount: number;
      revokedSessions: number;
      closedSsh: number;
      nodes: ClusterNodeEntry[];
    }>(`/api/cluster/nodes/${encodeURIComponent(target)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action })
    }),
  getClusterExportUrl: () => {
    const tok = getOperatorToken();
    return `/api/cluster/export-snapshot${tok ? `?sessionToken=${encodeURIComponent(tok)}` : ''}`;
  },
  getClusterSessionsCsvUrl: (
    scope: 'stations' | 'active_sessions' | 'ssh_history' = 'stations',
    params?: { actor?: string; status?: string; from?: string; to?: string }
  ) => {
    const qs = new URLSearchParams({ scope });
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.actor) qs.set('actor', params.actor);
    if (params?.status) qs.set('status', params.status);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    return `/api/cluster/sessions/export.csv?${qs.toString()}`;
  },
  rotateClusterToken: () =>
    req<{ ok: boolean; clusterToken: string; rotatedAt: string; graceWindowSec: number }>('/api/cluster/rotate-token', {
      method: 'POST'
    }),
  getTelemetryEvents: (params?: {
    level?: string;
    role?: string;
    component?: string;
    category?: string;
    version?: string;
    operatorUser?: string;
    from?: string;
    to?: string;
    fingerprint?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.level) qs.set('level', params.level);
    if (params?.role) qs.set('role', params.role);
    if (params?.component) qs.set('component', params.component);
    if (params?.category) qs.set('category', params.category);
    if (params?.version) qs.set('appVersion', params.version);
    if (params?.operatorUser) qs.set('operatorUser', params.operatorUser);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.fingerprint) qs.set('fingerprint', params.fingerprint);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    const qstr = qs.toString();
    return req<TelemetryQueryResponse>(`/api/telemetry/events${qstr ? `?${qstr}` : ''}`);
  },
  getTelemetryCsvUrl: (
    scope: 'events' | 'groups' = 'events',
    params?: {
      level?: string;
      role?: string;
      component?: string;
      category?: string;
      version?: string;
      operatorUser?: string;
      from?: string;
      to?: string;
      fingerprint?: string;
      q?: string;
    }
  ) => {
    const qs = new URLSearchParams({ scope });
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.level) qs.set('level', params.level);
    if (params?.role) qs.set('role', params.role);
    if (params?.component) qs.set('component', params.component);
    if (params?.category) qs.set('category', params.category);
    if (params?.version) qs.set('appVersion', params.version);
    if (params?.operatorUser) qs.set('operatorUser', params.operatorUser);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.fingerprint) qs.set('fingerprint', params.fingerprint);
    if (params?.q) qs.set('q', params.q);
    return `/api/telemetry/export.csv?${qs.toString()}`;
  },
  getOnuDropsCsvUrl: (params?: { oltId?: string; from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    return `/api/onu-drops/export.csv?${qs.toString()}`;
  },
  getReportUrl: (
    reportKind: 'optical' | 'unconfigured' | 'drops' | 'macs' | 'executive',
    ext: 'csv' | 'html' = 'csv',
    params?: { oltId?: string; iface?: string; status?: string; from?: string; to?: string }
  ) => {
    const qs = new URLSearchParams();
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.iface) qs.set('iface', params.iface);
    if (params?.status) qs.set('status', params.status);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    return `/api/reports/${reportKind}.${ext}?${qs.toString()}`;
  },
  getOltConfigBackups: (oltId: string) =>
    req<{ ok: boolean; oltId: string; oltName: string; backups: { filename: string; sizeBytes: number; mtime: string }[] }>(
      `/api/olt/${oltId}/config/backups`
    ),
  getOltConfigDiff: (oltId: string, from: string, to: string) =>
    req<ConfigDiffResponse>(
      `/api/olt/${oltId}/config/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    ),
  getConfigBackups: () =>
    req<{ ok: boolean; backups: { filename: string; sizeBytes: number; mtime: string }[] }>('/api/config/backups'),
  getAlarms: (params?: { severity?: string; kind?: string; oltId?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return req<{ ok: boolean; alarms: AlarmEventItem[]; muted: { targetKey: string; until: string }[] }>(
      `/api/alarms${s ? `?${s}` : ''}`
    );
  },
  getAlarmsCsvUrl: (params?: { severity?: string; kind?: string; oltId?: string }) => {
    const qs = new URLSearchParams();
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.oltId) qs.set('oltId', params.oltId);
    return `/api/alarms/export.csv?${qs.toString()}`;
  },
  muteAlarm: (targetKey: string, minutes: number) =>
    req<{ ok: boolean }>('/api/alarms/mute', {
      method: 'POST',
      body: JSON.stringify({ targetKey, minutes })
    }),
  testAlarmDispatch: () =>
    req<{ ok: boolean; message?: string }>('/api/alarms/test', {
      method: 'POST'
    }),
  getMaintenanceJobs: () =>
    req<{ ok: boolean; jobs: MaintenanceJobItem[]; mutedScopes?: MutedMaintenanceScope[] }>('/api/maintenance'),
  createMaintenanceJob: (payload: {
    type: 'olt_backup' | 'onu_reboot' | 'presets_bulk' | 'cli_script_mass' | 'deduplicate_active_mass';
    title?: string;
    scheduledAt?: string;
    oltId?: string;
    oltIds?: string[];
    iface?: string;
    vlan?: string;
    alias?: string;
    serial?: string;
    serials?: string[];
    catalogId?: string;
    scriptId?: string;
    variables?: Record<string, string>;
    commands?: string[];
    recurrence?: 'once' | 'daily' | 'weekly';
    muteAlerts?: boolean;
    prePostCheck?: boolean;
    windowMinutes?: number;
    autoBackupBefore?: boolean;
    saveStartup?: boolean;
    allowPortBounce?: boolean;
    saveConfig?: boolean;
    runImmediately?: boolean;
  }) =>
    req<{ ok: boolean; job: MaintenanceJobItem }>('/api/maintenance', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getMaintenanceReport: (id: string) =>
    req<MaintenanceJobReport>(`/api/maintenance/${encodeURIComponent(id)}/report`),
  listNocScripts: () => req<{ ok: boolean; scripts: NocScriptTemplate[] }>('/api/noc/scripts'),
  saveNocScript: (payload: Partial<NocScriptTemplate> & { commandsText?: string }) =>
    req<{ ok: boolean; script: NocScriptTemplate }>(
      payload.id ? `/api/noc/scripts/${encodeURIComponent(payload.id)}` : '/api/noc/scripts',
      { method: payload.id ? 'PUT' : 'POST', body: JSON.stringify(payload) }
    ),
  deleteNocScript: (id: string) =>
    req<{ ok: boolean }>(`/api/noc/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  previewNocScript: (payload: {
    scriptId?: string;
    commands?: string[];
    variables?: Record<string, string>;
    allowPortBounce?: boolean;
  }) =>
    req<{
      ok: boolean;
      commands: string[];
      missingVars: string[];
      risk: any;
    }>('/api/noc/scripts/preview', { method: 'POST', body: JSON.stringify(payload) }),
  getOutageRadar: () => req<OutageRadarResponse>('/api/outages/radar'),
  getVoalleStatus: () => req<VoalleStatusResponse>('/api/voalle/status'),
  lookupVoalleCache: (serial: string, alias = '') => {
    const qs = new URLSearchParams();
    if (serial) qs.set('serial', serial);
    if (alias) qs.set('alias', alias);
    return req<{ ok: boolean; hit: VoalleCacheRecord | null }>(`/api/voalle/cache/lookup?${qs.toString()}`);
  },
  batchLookupVoalleCache: (items: { serial?: string; alias?: string }[]) =>
    req<{ ok: boolean; results: Record<string, VoalleCacheRecord> }>('/api/voalle/cache/batch', {
      method: 'POST',
      body: JSON.stringify({ items })
    }),
  ingestVoalleCache: (records: VoalleCacheRecord[]) =>
    req<{ ok: boolean; upserted: number; total: number; stats: any }>('/api/voalle/cache/ingest', {
      method: 'POST',
      body: JSON.stringify({ records })
    }),
  correlateVoalle: (payload: { query?: string; serial?: string; candidates?: any[]; searchType?: string }) =>
    req<{ ok: boolean; correlatedAt: string; matches: any[] }>('/api/voalle/correlate', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  connectVoalleSession: (payload: {
    login: string;
    password: string;
    mfaCode?: string;
    otpSecret?: string;
    remember?: boolean;
  }) =>
    req<{
      ok: boolean;
      authenticated?: boolean;
      mfaRequired?: boolean;
      mfaMethod?: string;
      error?: string;
      session: VoalleStatusResponse['session'];
      cache: VoalleStatusResponse['cache'];
    }>('/api/voalle/session/connect', { method: 'POST', body: JSON.stringify(payload) }),
  verifyVoalle2fa: (payload: { code: string; useBackupCode?: boolean }) =>
    req<{
      ok: boolean;
      authenticated?: boolean;
      error?: string;
      session: VoalleStatusResponse['session'];
      cache: VoalleStatusResponse['cache'];
    }>('/api/voalle/session/verify-2fa', { method: 'POST', body: JSON.stringify(payload) }),
  syncVoalleSession: (limit = 60) =>
    req<{
      ok: boolean;
      syncedCount?: number;
      error?: string;
      session: VoalleStatusResponse['session'];
      cache: VoalleStatusResponse['cache'];
    }>('/api/voalle/session/sync', { method: 'POST', body: JSON.stringify({ limit }) }),
  disconnectVoalleSession: (forgetCredentials = false) =>
    req<{ ok: boolean; session: VoalleStatusResponse['session'] }>('/api/voalle/session/disconnect', {
      method: 'POST',
      body: JSON.stringify({ forgetCredentials })
    }),
  runMaintenanceNow: (id: string) =>
    req<{ ok: boolean; job: MaintenanceJobItem }>(`/api/maintenance/${encodeURIComponent(id)}/run-now`, {
      method: 'POST'
    }),
  cancelMaintenanceJob: (id: string) =>
    req<{ ok: boolean; job: MaintenanceJobItem }>(`/api/maintenance/${encodeURIComponent(id)}/cancel`, {
      method: 'POST'
    }),
  getMaintenanceCsvUrl: () => {
    const tok = getOperatorToken();
    return `/api/maintenance/export.csv${tok ? `?sessionToken=${encodeURIComponent(tok)}` : ''}`;
  },
  setReleaseRollout: (payload: { rolloutPercent?: number; pinnedVersion?: string }) =>
    req<{ ok: boolean }>('/api/releases/rollout', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  rollbackRelease: (version: string) =>
    req<{ ok: boolean; version: string }>('/api/releases/rollback', {
      method: 'POST',
      body: JSON.stringify({ version })
    }),
  getOutageIncidents: (params?: { activeOnly?: boolean; oltId?: string; kind?: string; severity?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.activeOnly !== undefined) qs.set('activeOnly', String(params.activeOnly));
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return req<{ ok: boolean; items: any[]; updatedAt: string }>(`/api/outages/incidents${s ? `?${s}` : ''}`);
  },
  getOutageAnalytics: (params?: {
    windowHours?: number;
    oltId?: string;
    iface?: string;
    cause?: string;
    search?: string;
    from?: string;
    to?: string;
    activeOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.windowHours) qs.set('windowHours', String(params.windowHours));
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.iface) qs.set('iface', params.iface);
    if (params?.cause) qs.set('cause', params.cause);
    if (params?.search) qs.set('search', params.search);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.activeOnly !== undefined) qs.set('activeOnly', String(params.activeOnly));
    const s = qs.toString();
    return req<{
      ok: boolean;
      summary: any;
      incidents: any[];
      detectedBursts: any[];
      topUnstablePons: any[];
      topFlappingOnus: any[];
      dropEvents: any[];
    }>(`/api/outages/analytics${s ? `?${s}` : ''}`);
  },
  scanOutagesNow: (windowHours = 24) =>
    req<{
      ok: boolean;
      scan: any;
      summary: any;
      incidents: any[];
      detectedBursts: any[];
      topUnstablePons: any[];
      topFlappingOnus: any[];
      dropEvents: any[];
    }>('/api/outages/scan-now', {
      method: 'POST',
      body: JSON.stringify({ windowHours })
    }),
  getOutageIncidentsCsvUrl: (params?: { activeOnly?: boolean; oltId?: string; kind?: string }) => {
    const qs = new URLSearchParams();
    const tok = getOperatorToken();
    if (tok) qs.set('sessionToken', tok);
    if (params?.activeOnly !== undefined) qs.set('activeOnly', String(params.activeOnly));
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.kind) qs.set('kind', params.kind);
    return `/api/outages/incidents/export.csv?${qs.toString()}`;
  },
  getOnuDropHistory: (params?: { serial?: string; oltId?: string; iface?: string; cause?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.serial) qs.set('serial', params.serial);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.iface) qs.set('iface', params.iface);
    if (params?.cause) qs.set('cause', params.cause);
    if (params?.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return req<{ ok: boolean; items: any[]; total: number; updatedAt: string }>(`/api/onu-drops/history${s ? `?${s}` : ''}`);
  },
  getAnomaliesDiagnostics: (params?: {
    scope?: 'all' | 'olt' | 'pon' | 'onu';
    severity?: 'all' | 'critical' | 'warn' | 'info';
    oltId?: string;
    q?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return req<{
      ok: boolean;
      generatedAt: string;
      summary: {
        total: number;
        filteredTotal: number;
        critical: number;
        warn: number;
        info: number;
        byScope: { olt: number; pon: number; onu: number };
      };
      items: {
        id: string;
        scope: 'olt' | 'pon' | 'onu';
        severity: 'critical' | 'warn' | 'info';
        category: string;
        oltId: string;
        oltName: string;
        iface?: string;
        serial?: string;
        alias?: string;
        title: string;
        whatHappened: string;
        probableCause: string;
        recommendedAction: string;
        metrics?: { label: string; value: string; tone?: string }[];
      }[];
    }>(`/api/anomalies/diagnostics${s ? `?${s}` : ''}`);
  },
  getAdminUsers: () =>
    req<{
      ok: boolean;
      defaultProfile: string;
      whitelistMode?: boolean;
      userProfiles: Record<string, string>;
      users: any[];
      knownUsers?: any[];
      activeSessions: any[];
    }>('/api/admin/users'),
  setAdminUserAccess: (
    username: string,
    payload: { accessStatus?: string; profile?: string; displayName?: string; notes?: string }
  ) =>
    req<{ ok: boolean; user?: any; knownUsers?: any[]; users?: any[]; activeSessions?: any[]; whitelistMode?: boolean }>(
      `/api/admin/users/${encodeURIComponent(username)}/access`,
      {
        method: 'PUT',
        body: JSON.stringify(payload)
      }
    ),
  revokeAdminUserSessions: (username: string) =>
    req<{ ok: boolean; revokedCount: number }>('/api/admin/sessions/revoke', {
      method: 'POST',
      body: JSON.stringify({ username })
    }),
  setWhitelistMode: (enabled: boolean) =>
    req<{ ok: boolean }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify({ accessControl: { whitelistMode: Boolean(enabled) } })
    }),
  getAdminUsersCsvUrl: () => {
    const tok = getOperatorToken();
    return `/api/admin/users/export.csv${tok ? `?sessionToken=${encodeURIComponent(tok)}` : ''}`;
  },
  setAdminUserProfile: (username: string, profile: string) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(username)}/profile`, {
      method: 'PUT',
      body: JSON.stringify({ profile })
    }),
  deleteAdminUserProfile: (username: string) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(username)}/profile`, {
      method: 'DELETE'
    }),
  revokeAdminSessions: (payload: { username?: string; nodeId?: string; tokenPrefix?: string; all?: boolean }) =>
    req<{ ok: boolean; revokedCount: number; activeSessions: any[] }>('/api/admin/sessions/revoke', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  createAdminConfigBackup: (label?: string) =>
    req<{ ok: boolean; backup?: any; backups?: any[] }>('/api/admin/config/backups/create', {
      method: 'POST',
      body: JSON.stringify({ label })
    }),
  restoreAdminConfigBackup: (filename: string) =>
    req<{ ok: boolean; restoredFrom?: string; message?: string }>('/api/admin/config/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ filename })
    }),
  createAdminSqliteBackup: () =>
    req<{ ok: boolean; filename?: string; path?: string; sizeBytes?: number }>('/api/admin/sqlite/backup', {
      method: 'POST',
      body: JSON.stringify({})
    }),
  testAdminOltSsh: (payload?: { oltId?: string; collectSummary?: boolean }) =>
    req<{ ok: boolean; testedAt: string; results: any[] }>('/api/admin/test-olt-ssh', {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }),
  confirmOutageIncident: (id: string, note?: string) =>
    req<{ ok: boolean; incident: OutageIncidentItem; outageRadar?: OutageRadarResponse }>(
      `/api/outages/${encodeURIComponent(id)}/confirm`,
      {
        method: 'POST',
        body: JSON.stringify({ note: note || '' })
      }
    ),
  dismissOutageIncident: (id: string, reason?: string) =>
    req<{ ok: boolean; incident: OutageIncidentItem; outageRadar?: OutageRadarResponse }>(
      `/api/outages/${encodeURIComponent(id)}/dismiss`,
      {
        method: 'POST',
        body: JSON.stringify({ reason: reason || '' })
      }
    ),
  getInternalServerHealth: () => req<InternalServerHealth>('/api/server/internal-health'),
  getAutonomousAnalytics: (oltId?: string, limit = 100) => {
    const qs = new URLSearchParams();
    if (oltId) qs.set('oltId', oltId);
    if (limit) qs.set('limit', String(limit));
    return req<AutonomousAnalyticsReport>(`/api/analytics/autonomous?${qs.toString()}`);
  },
  getOnuSignalHistory: (serial: string, limit = 30) =>
    req<{ ok: boolean; serial: string; history: OnuSignalSample[] }>(
      `/api/onu/${encodeURIComponent(serial)}/signal-history?limit=${limit}`
    ),
  getOnuHistory: (serial: string, days = 30) =>
    req<import('./types').OnuFullHistoryResponse>(
      `/api/onu/${encodeURIComponent(serial)}/history?days=${days}`
    ),
  getOltHistory: (oltId: string, days = 7) =>
    req<import('./types').OltFullHistoryResponse>(
      `/api/olts/${encodeURIComponent(oltId)}/history?days=${days}`
    ),
  getPonXray: (oltId: string, iface: string, days = 7) =>
    req<import('./types').PonXrayResponse>(
      `/api/olts/${encodeURIComponent(oltId)}/pons/${encodeURIComponent(iface)}/xray?days=${days}`
    ),
  getOnusStabilityBadges: (serials: string[]) =>
    req<{ ok: boolean; badges: Record<string, import('./types').OnuStabilityBadge> }>(
      '/api/onus/stability-badges',
      { method: 'POST', body: JSON.stringify({ serials }) }
    ),
  getManualNotes: (params?: { scopeType?: string; scopeKey?: string; noteType?: string }) => {
    const qs = new URLSearchParams();
    if (params?.scopeType) qs.set('scopeType', params.scopeType);
    if (params?.scopeKey) qs.set('scopeKey', params.scopeKey);
    if (params?.noteType) qs.set('noteType', params.noteType);
    const s = qs.toString();
    return req<{ ok: boolean; notes: ManualNoteItem[] }>(`/api/manual-notes${s ? `?${s}` : ''}`);
  },
  saveManualNote: (payload: Partial<ManualNoteItem> & { scopeType: string; scopeKey: string }) =>
    req<{ ok: boolean; note: ManualNoteItem }>('/api/manual-notes', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  deleteManualNote: (id: string) =>
    req<{ ok: boolean; deletedId: string }>(`/api/manual-notes/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),
  getVoalleWorkerStatus: () =>
    req<{ ok: boolean; worker: VoalleWorkerStatus; cache?: any }>('/api/voalle/worker-status'),
  configureVoalleWorkerAccount: (payload: {
    username: string;
    password: string;
    totpSecret?: string;
    baseUrl?: string;
    intervalMin?: number;
    fullSyncHour?: number;
    enabled?: boolean;
  }) =>
    req<{ ok: boolean; worker: VoalleWorkerStatus; message?: string }>('/api/voalle/worker/account', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  disableVoalleWorkerAccount: () =>
    req<{ ok: boolean; worker: VoalleWorkerStatus }>('/api/voalle/worker/account', {
      method: 'DELETE'
    }),
  syncVoalleWorkerNow: (mode: 'incremental' | 'full' = 'incremental') =>
    req<{ ok: boolean; mode?: string; upserted?: number; status?: VoalleWorkerStatus; error?: string }>(
      '/api/voalle/worker/sync-now',
      {
        method: 'POST',
        body: JSON.stringify({ mode })
      }
    ),
  getHubStatus: () =>
    req<{ ok: boolean; hub: any }>('/api/hub/status'),
  configureHubAccount: (payload: {
    baseUrl: string;
    username: string;
    password: string;
    intervalSec?: number;
    enabled?: boolean;
  }) =>
    req<{ ok: boolean; hub: any }>('/api/hub/account', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  syncHubNow: () =>
    req<{ ok: boolean; status?: any; error?: string }>('/api/hub/sync-now', { method: 'POST' }),
  disableHubAccount: () =>
    req<{ ok: boolean; hub: any }>('/api/hub/account', { method: 'DELETE' }),
  getAnalysisFindings: (params?: { state?: string; category?: string; severity?: string; oltId?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.state) qs.set('state', params.state);
    if (params?.category) qs.set('category', params.category);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.oltId) qs.set('oltId', params.oltId);
    if (params?.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return req<{ ok: boolean; items: any[] }>(`/api/v1/findings${s ? `?${s}` : ''}`);
  },
  ackAnalysisFinding: (idOrKey: string | number) =>
    req<{ ok: boolean }>(`/api/v1/findings/${encodeURIComponent(String(idOrKey))}/ack`, { method: 'POST' }),
  getAnnotationsV1: (params?: { scopeType?: string; scopeKey?: string; vipOnly?: boolean; ignoreInMassivaOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.scopeType) qs.set('scopeType', params.scopeType);
    if (params?.scopeKey) qs.set('scopeKey', params.scopeKey);
    if (params?.vipOnly) qs.set('vipOnly', '1');
    if (params?.ignoreInMassivaOnly) qs.set('ignoreInMassivaOnly', '1');
    const s = qs.toString();
    return req<{ ok: boolean; items: any[] }>(`/api/v1/annotations${s ? `?${s}` : ''}`);
  },
  saveAnnotationV1: (payload: Record<string, any>) =>
    req<{ ok: boolean; item: any }>('/api/v1/annotations', { method: 'POST', body: JSON.stringify(payload) }),
  deleteAnnotationV1: (id: string) =>
    req<{ ok: boolean }>(`/api/v1/annotations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getOnuVoalleLink: (serial: string) =>
    req<{ ok: boolean; link: any }>(`/api/v1/onu/${encodeURIComponent(serial)}/voalle-link`),
  setOnuVoalleLink: (serial: string, payload: { contractId?: string; contractCacheKey?: string; clear?: boolean }) =>
    req<{ ok: boolean; link: any }>(`/api/v1/onu/${encodeURIComponent(serial)}/voalle-link`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  getOpticalDeltaReport: (days = 7, oltId = '') => {
    const qs = new URLSearchParams({ days: String(days) });
    if (oltId) qs.set('oltId', oltId);
    return req<{ ok: boolean; days: number; degradedOnus: any[]; ponSummary: any[] }>(
      `/api/reports/optical-delta?${qs.toString()}`
    );
  },
  listApiKeys: () =>
    req<{
      ok: boolean;
      items: Array<{
        id: string;
        name: string;
        keyPrefix: string;
        scopes: string[];
        rateLimitRpm: number;
        createdBy: string;
        createdAt: string;
        lastUsedAt?: string | null;
        expiresAt?: string | null;
        revokedAt?: string | null;
      }>;
    }>('/api/ctl/api-keys'),
  createApiKey: (payload: { name: string; scopes: string[]; rateLimitRpm?: number; expiresAt?: string | null }) =>
    req<{
      ok: boolean;
      plainKey: string;
      item: {
        id: string;
        name: string;
        keyPrefix: string;
        scopes: string[];
        rateLimitRpm: number;
        createdAt: string;
      };
    }>('/api/ctl/api-keys', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  revokeApiKey: (id: string) =>
    req<{ ok: boolean; revokedId: string }>(`/api/ctl/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),
  downloadAuthenticatedFile: async (url: string, filename: string) => {
    const token = getOperatorToken();
    const headers: Record<string, string> = {};
    if (token) headers['X-ParksNM-Session'] = token;
    if (isWebBrowserConsoleMode()) headers['X-ParksNM-Client-Mode'] = 'web';
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
  }
};
