import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  FileText,
  Layers,
  Lock,
  Moon,
  Network,
  Plus,
  Power,
  Radio,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Terminal,
  X
} from 'lucide-react';
import {
  api,
  clearOperatorToken,
  getOperatorToken,
  getOrInitLocalNodeId,
  setLocalNodeId,
  setOperatorToken
} from './api';
import { ParksBrandLogo } from './components/ParksBrandLogo';
import type {
  AdvancedSubTool,
  AppConfig,
  AuditLogEntry,
  ClientModeTag,
  ConfMeta,
  InspectorTarget,
  InternalServerHealth,
  LocateProgressEvent,
  OltDevice,
  OnuDiagnosticData,
  OperatorSessionInfo,
  OpticalBand,
  OutageRadarResponse,
  ReleaseUpdateState,
  RemoteSessionCommand,
  ServerInfo,
  Snapshot,
  StreamConnectionState,
  VoalleStatusResponse,
  WorkbenchLayout,
  WorkspaceTab,
  WorkspaceTabKind
} from './types';
import { useInteractionGuard } from './hooks/useInteractionGuard';
import { useBeforeUnloadGuard, useModalGuard } from './hooks/useModalGuard';
import { useViewportProfile } from './hooks/useViewportProfile';
import { DirtyBadge, ModalDiscardGuardBar } from './components/ModalDiscardGuardBar';
import { MicroToastHost } from './components/PrecisionUi';
import { MenuBar } from './components/MenuBar';
import { ResourceTree } from './components/ResourceTree';
import type { NeSubTab } from './components/NeManagerView';
import type { SshSessionTab } from './components/SshTerminalView';
import { StatusDrawer } from './components/StatusDrawer';
import type { OnuDetailTab, OnuScriptScope } from './components/OnuDetailModal';
import type { OnuActionRequest } from './components/OnuActionModal';
import { UpdateOverlay } from './components/UpdateOverlay';
import { OperatorLoginModal } from './components/OperatorLoginModal';
import { EOL_NOTICE_STORAGE_KEY, FinalReleaseNoticeModal } from './components/FinalReleaseNoticeModal';
import { DEFAULT_THEME_ID, applyThemeToDom } from './themes';
import { revealSavedDownload } from './utils/csvExport';
import { formatOltLabel, getOltAlias } from './utils/oltDisplay';

const TopologyCanvas = React.lazy(() =>
  import('./components/TopologyCanvas').then((m) => ({ default: m.TopologyCanvas }))
);
const OltFaceplate = React.lazy(() =>
  import('./components/OltFaceplate').then((m) => ({ default: m.OltFaceplate }))
);
const InspectorPanel = React.lazy(() =>
  import('./components/InspectorPanel').then((m) => ({ default: m.InspectorPanel }))
);
const CityView = React.lazy(() =>
  import('./components/CityView').then((m) => ({ default: m.CityView }))
);
const NeManagerView = React.lazy(() =>
  import('./components/NeManagerView').then((m) => ({ default: m.NeManagerView }))
);
const OperationsCenterView = React.lazy(() =>
  import('./components/OperationsCenterView').then((m) => ({ default: m.OperationsCenterView }))
);

const MacTableView = React.lazy(() =>
  import('./components/MacTableView').then((m) => ({ default: m.MacTableView }))
);
const OpticalPowerView = React.lazy(() =>
  import('./components/OpticalPowerView').then((m) => ({ default: m.OpticalPowerView }))
);
const AdvancedToolsView = React.lazy(() =>
  import('./components/AdvancedToolsView').then((m) => ({ default: m.AdvancedToolsView }))
);
const AutoInspectionView = React.lazy(() =>
  import('./components/AutoInspectionView').then((m) => ({ default: m.AutoInspectionView }))
);
const PerformanceView = React.lazy(() =>
  import('./components/PerformanceView').then((m) => ({ default: m.PerformanceView }))
);
const OltHistoryView = React.lazy(() =>
  import('./components/OltHistoryView').then((m) => ({ default: m.OltHistoryView }))
);
const SshTerminalView = React.lazy(() =>
  import('./components/SshTerminalView').then((m) => ({ default: m.SshTerminalView }))
);
const SettingsView = React.lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const CtrlFModal = React.lazy(() =>
  import('./components/CtrlFModal').then((m) => ({ default: m.CtrlFModal }))
);
const OnuDetailModal = React.lazy(() =>
  import('./components/OnuDetailModal').then((m) => ({ default: m.OnuDetailModal }))
);
const OnuActionModal = React.lazy(() =>
  import('./components/OnuActionModal').then((m) => ({ default: m.OnuActionModal }))
);
const MassOutageQuickDrawer = React.lazy(() =>
  import('./components/MassOutageQuickDrawer').then((m) => ({ default: m.MassOutageQuickDrawer }))
);
import { VoalleConnectModal, HAS_VOALLE_SYNC } from './components/EnterpriseConnectors';
const FirstBootWizard = React.lazy(() =>
  import('./components/FirstBootWizard').then((m) => ({ default: m.FirstBootWizard }))
);
const AuditLogView = React.lazy(() =>
  import('./components/AuditLogView').then((m) => ({ default: m.AuditLogView }))
);
const ClusterNodesView = React.lazy(() =>
  import('./components/ClusterNodesView').then((m) => ({ default: m.ClusterNodesView }))
);
const TelemetryView = React.lazy(() =>
  import('./components/TelemetryView').then((m) => ({ default: m.TelemetryView }))
);
const LosFixaWizardModal = React.lazy(() =>
  import('./components/LosFixaWizardModal').then((m) => ({ default: m.LosFixaWizardModal }))
);

const LOCAL_PREFS_STORAGE_KEY = 'parksnm_local_prefs_v1';
const THEME_V37_MIGRATED_KEY = 'parksnm_theme_v37_obsidian_default';

function resolvePreferredThemeId(candidate?: string | null): string {
  const clean = String(candidate || '').trim();
  try {
    if (window.localStorage.getItem(THEME_V37_MIGRATED_KEY) !== '1') {
      window.localStorage.setItem(THEME_V37_MIGRATED_KEY, '1');
      writeCachedLocalPrefs({ theme: DEFAULT_THEME_ID });
      return DEFAULT_THEME_ID;
    }
  } catch {}
  if (!clean || clean === 'Turbox_Dark') return DEFAULT_THEME_ID;
  if (clean === 'Turbox_Light') return 'Nevoa_Optica';
  return clean;
}

function readCachedLocalPrefs(): { theme?: string; inspectorOpen?: boolean } {
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCachedLocalPrefs(patch: { theme?: string; inspectorOpen?: boolean }) {
  try {
    const next = { ...readCachedLocalPrefs(), ...patch };
    window.localStorage.setItem(LOCAL_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

function compareSemverLocal(a: string, b: string) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

interface PendingConfirm {
  title: string;
  description: string;
  commands: string[];
  warningBanner?: string;
  riskLevel?: 'safe' | 'moderate' | 'high';
  requireTypedConfirm?: boolean;
  autoBackupDefault?: boolean;
  diff?: { label: string; before: string; after: string }[];
  onConfirm: (opts?: { autoBackupBefore?: boolean }) => Promise<void>;
}

const INITIAL_TABS: WorkspaceTab[] = [
  { id: 'topology', kind: 'topology', title: 'Topologia Principal', pinned: true }
];

export default function App() {
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [meta, setMeta] = useState<ConfMeta>({});
  const [olts, setOlts] = useState<OltDevice[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot>({ states: {}, downtimeEvents: [], taskLogs: [] });
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [macros, setMacros] = useState<{ label: string; cmd: string }[]>([]);
  const clientMode = useMemo<ClientModeTag>(() => {
    const raw = new URLSearchParams(window.location.search).get('clientMode');
    if (
      raw === 'auto-disabled-admin' ||
      raw === 'client' ||
      raw === 'client-failover-admin' ||
      raw === 'admin-active' ||
      raw === 'admin-failover' ||
      raw === 'backup' ||
      raw === 'server-setup' ||
      raw === 'server-console'
    ) {
      return raw;
    }
    return null;
  }, []);
  const [upstreamBanner, setUpstreamBanner] = useState<{ url: string; label: string } | null>(null);
  const [updateState, setUpdateState] = useState<ReleaseUpdateState | null>(null);
  const [localAppVersion, setLocalAppVersion] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('appVer');
    } catch {
      return null;
    }
  });
  const [authRequired, setAuthRequired] = useState(false);
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [prefillOperatorUser, setPrefillOperatorUser] = useState<string>('');
  const [hasSavedCredentials, setHasSavedCredentials] = useState<boolean>(false);
  const [desktopBridgePending, setDesktopBridgePending] = useState<boolean>(() => {
    try {
      const hasDesktopUrl = new URLSearchParams(window.location.search).has('appVer');
      return hasDesktopUrl && !window.pywebview?.api;
    } catch {
      return false;
    }
  });
  const [operator, setOperator] = useState<OperatorSessionInfo | null>(null);
  const [oltsForLogin, setOltsForLogin] = useState<{ id: string; name: string; host: string; status: string }[]>([]);
  const [latestAuditEntry, setLatestAuditEntry] = useState<AuditLogEntry | null>(null);
  const [liveAuditBuffer, setLiveAuditBuffer] = useState<AuditLogEntry[]>([]);
  const [localStandby, setLocalStandby] = useState(false);
  const [standbyReason, setStandbyReason] = useState<string>('Inatividade');
  const [clusterToast, setClusterToast] = useState<string | null>(null);
  const clusterToastTimerRef = useRef<number | null>(null);
  const [exportToast, setExportToast] = useState<{ filename: string; path?: string; dir?: string; method?: string } | null>(null);
  const exportToastTimerRef = useRef<number | null>(null);
  const isBusyRef = useRef(false);
  const suppressAutoLoginRef = useRef(false);
  const autoLoginBusyRef = useRef(false);
  const authRequiredRef = useRef(authRequired);
  authRequiredRef.current = authRequired;
  const operatorRef = useRef(operator);
  operatorRef.current = operator;

  useEffect(() => {
    void window.pywebview?.api?.set_operator_failover_policy?.(
      operator?.profile || '',
      operator?.failoverEligible !== false
    );
  }, [operator?.profile, operator?.failoverEligible]);
  const seenRemoteCmdIdsRef = useRef<Set<string>>(new Set());
  const isWebMode = typeof window !== 'undefined' && !(window as any).pywebview?.api;
  const isBackupMode = serverInfo?.role === 'backup' || clientMode === 'backup';
  const isExplicitServerUi = !isWebMode && (clientMode === 'server-setup' || clientMode === 'server-console');
  const isClientRole =
    isWebMode ||
    (!isExplicitServerUi &&
      (clientMode === 'client' ||
        clientMode === 'client-failover-admin' ||
        String(operator?.originRole || '').toLowerCase() === 'client' ||
        String(operator?.originRole || '').toLowerCase() === 'web'));
  const isAdminUser =
    Boolean(operator?.canManageServer || operator?.isAdmin || operator?.profile === 'admin') ||
    (!isWebMode && !isClientRole && Boolean(operator) && (!operator?.profile || operator.profile === 'admin'));
  const isNocOrAdmin =
    Boolean(operator?.canUseAdvancedTools || operator?.isNoc || operator?.profile === 'noc') || isAdminUser;
  const effectiveClientRestricted = !isAdminUser && isClientRole;
  const canManagePresets = isNocOrAdmin || !isClientRole;
  const canWriteOnu = operator ? operator.profile !== 'readonly' && operator.canWrite !== false : (!isWebMode && !isClientRole);
  const isAdminServingLan = Boolean(
    serverInfo?.role === 'admin' &&
      serverInfo?.servingLan &&
      !serverInfo?.repoDisabledByPrimaryServer
  );

  // Workbench Layout & MDI State (Tema e Inspetor estritamente locais por estação)
  const viewport = useViewportProfile();
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => typeof window === 'undefined' || window.innerWidth > 1120
  );
  const [theme, setTheme] = useState<string>(() => resolvePreferredThemeId(readCachedLocalPrefs().theme));
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    const cached = readCachedLocalPrefs().inspectorOpen;
    return typeof cached === 'boolean' ? cached : true;
  });
  const prevHalfViewportRef = useRef<boolean>(viewport.isHalfOrNarrow);
  useEffect(() => {
    const enteredNarrow = !prevHalfViewportRef.current && viewport.isHalfOrNarrow;
    const returnedWide = prevHalfViewportRef.current && !viewport.isHalfOrNarrow;
    prevHalfViewportRef.current = viewport.isHalfOrNarrow;
    if (enteredNarrow) {
      setSidebarOpen(false);
      setInspectorOpen(false);
    } else if (returnedWide) {
      setSidebarOpen(true);
    }
  }, [viewport.isHalfOrNarrow]);
  const [topologyPositions, setTopologyPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [inspectorTarget, setInspectorTarget] = useState<InspectorTarget>({ kind: 'city' });
  const [firstBootOpen, setFirstBootOpen] = useState(false);
  const [eolNoticeOpen, setEolNoticeOpen] = useState(false);
  const [firstBootDirty, setFirstBootDirty] = useState(false);
  const [serverSwitchOpen, setServerSwitchOpen] = useState(false);
  const [serverSwitchInput, setServerSwitchInput] = useState('');
  const [serverSwitchBusy, setServerSwitchBusy] = useState(false);
  const [serverSwitchMsg, setServerSwitchMsg] = useState<string | null>(null);
  const [serverSwitchErr, setServerSwitchErr] = useState<string | null>(null);

  const [tabs, setTabs] = useState<WorkspaceTab[]>(INITIAL_TABS);
  const [activeTabId, setActiveTabId] = useState<string>('topology');
  const [selectedOltId, setSelectedOltId] = useState<string | null>(null);

  const [sshTabs, setSshTabs] = useState<SshSessionTab[]>([]);
  const [activeSshTabId, setActiveSshTabId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  const [unlockOpen, setUnlockOpen] = useState(false);
  useEffect(() => {
    const onOpenEol = () => setEolNoticeOpen(true);
    window.addEventListener('parksnm-open-eol-notice', onOpenEol);
    return () => window.removeEventListener('parksnm-open-eol-notice', onOpenEol);
  }, []);
  useEffect(() => {
    if (loading || authRequired || firstBootOpen || unlockOpen) return;
    try {
      if (window.localStorage.getItem(EOL_NOTICE_STORAGE_KEY) !== '1') {
        setEolNoticeOpen(true);
      }
    } catch {}
  }, [loading, authRequired, firstBootOpen, unlockOpen]);
  const [firstAccessPrompted, setFirstAccessPrompted] = useState(false);
  const [masterPwd, setMasterPwd] = useState('');
  const [unlockErr, setUnlockErr] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  const [ctrlFOpen, setCtrlFOpen] = useState(false);
  const [losFixaSerial, setLosFixaSerial] = useState<string | null>(null);

  const [addOltOpen, setAddOltOpen] = useState(false);
  const [newOlt, setNewOlt] = useState({ name: '', host: '', port: '22', username: '', password: '', notes: '' });
  const [addErr, setAddErr] = useState<string | null>(null);

  const [onuActionReq, setOnuActionReq] = useState<OnuActionRequest | null>(null);
  const [inspectState, setInspectState] = useState<{
    open: boolean;
    oltId: string;
    serial: string;
    iface: string;
    initialTab: OnuDetailTab;
    initialScriptScope: OnuScriptScope;
    loading: boolean;
    error: string | null;
    data: OnuDiagnosticData | null;
  }>({
    open: false,
    oltId: '',
    serial: '',
    iface: '',
    initialTab: 'summary',
    initialScriptScope: 'olt',
    loading: false,
    error: null,
    data: null
  });

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmTypedText, setConfirmTypedText] = useState('');
  const [confirmAutoBackup, setConfirmAutoBackup] = useState(false);
  const [outageRadar, setOutageRadar] = useState<OutageRadarResponse | null>(null);
  const [outageRadarBusy, setOutageRadarBusy] = useState(false);
  const [voalleStatus, setVoalleStatus] = useState<VoalleStatusResponse | null>(null);
  const [serverHealth, setServerHealth] = useState<InternalServerHealth | null>(null);
  const [streamState, setStreamState] = useState<StreamConnectionState>({
    status: 'offline',
    lastSeq: 0,
    snapshotSeq: 0,
    lastEventAt: null,
    latencyMs: null
  });
  const streamStatusRef = useRef<StreamConnectionState['status']>('offline');
  const snapshotSeqRef = useRef<number>(0);
  const [massDrawerOpen, setMassDrawerOpen] = useState(false);
  const [voalleModalOpen, setVoalleModalOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingTabDiscard, setPendingTabDiscard] = useState<{
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const [locateProgress, setLocateProgress] = useState<LocateProgressEvent | null>(null);

  useBeforeUnloadGuard(settingsDirty);

  const confirmGuard = useModalGuard({
    open: Boolean(pendingConfirm),
    isDirty: false,
    busy: confirmBusy,
    onClose: () => setPendingConfirm(null)
  });

  const tabDiscardGuard = useModalGuard({
    open: Boolean(pendingTabDiscard),
    isDirty: false,
    onClose: () => setPendingTabDiscard(null)
  });

  const unlockDirty = Boolean(masterPwd.trim());
  const unlockGuard = useModalGuard({
    open: unlockOpen,
    isDirty: unlockDirty,
    busy: unlockBusy,
    onClose: () => {
      setUnlockOpen(false);
      setMasterPwd('');
      setUnlockErr(null);
    }
  });

  const addOltDirty = Boolean(
    newOlt.name.trim() ||
      newOlt.host.trim() ||
      newOlt.username.trim() ||
      newOlt.password.trim() ||
      newOlt.notes.trim() ||
      (newOlt.port && newOlt.port !== '22')
  );
  const addOltGuard = useModalGuard({
    open: addOltOpen,
    isDirty: addOltDirty,
    onClose: () => {
      setAddOltOpen(false);
      setAddErr(null);
      setNewOlt({ name: '', host: '', port: '22', username: '', password: '', notes: '' });
    }
  });

  const serverSwitchGuard = useModalGuard({
    open: serverSwitchOpen,
    isDirty: false,
    busy: serverSwitchBusy,
    onClose: () => {
      setServerSwitchOpen(false);
      setServerSwitchErr(null);
      setServerSwitchMsg(null);
    }
  });
  const [postProvToast, setPostProvToast] = useState<{
    oltId: string;
    serial: string;
    oltName: string;
    iface: string;
    mgmtIp?: string;
    isRouterCandidate?: boolean;
    attempt: number;
    status: string;
    rxDbm: number | null;
    done: boolean;
  } | null>(null);

  const activeSshOltId =
    tabs.find((t) => t.id === activeTabId)?.kind === 'ssh'
      ? sshTabs.find((t) => t.tabId === activeSshTabId)?.oltId || null
      : null;
  useInteractionGuard('confirm-dialog', Boolean(pendingConfirm), 'global');
  useInteractionGuard(
    'ssh-terminal',
    sshTabs.length > 0 && tabs.find((t) => t.id === activeTabId)?.kind === 'ssh',
    activeSshOltId ? 'olt' : 'global',
    activeSshOltId
  );

  const activeTabForFocus = tabs.find((t) => t.id === activeTabId) || tabs[0];
  const focusedPon = useMemo(() => {
    if (inspectState.open && inspectState.oltId && /^gpon\d+\/\d+$/i.test(inspectState.iface)) {
      return { oltId: inspectState.oltId, iface: inspectState.iface };
    }
    if (
      activeTabForFocus?.kind === 'olt-onus' &&
      activeTabForFocus.oltId &&
      activeTabForFocus.iface &&
      /^gpon\d+\/\d+$/i.test(activeTabForFocus.iface)
    ) {
      return { oltId: activeTabForFocus.oltId, iface: activeTabForFocus.iface };
    }
    return null;
  }, [
    inspectState.open,
    inspectState.oltId,
    inspectState.iface,
    activeTabForFocus?.kind,
    activeTabForFocus?.oltId,
    activeTabForFocus?.iface
  ]);

  useEffect(() => {
    if (!focusedPon || snapshot.standby || isBackupMode) return;
    const { oltId, iface } = focusedPon;
    const pingFocus = () => {
      if (document.visibilityState === 'visible') {
        api.setFocusedPort({ oltId, iface, active: true }).catch(() => {});
      }
    };
    const onVisibility = () => {
      api
        .setFocusedPort({
          oltId,
          iface,
          active: document.visibilityState === 'visible'
        })
        .catch(() => {});
    };
    pingFocus();
    const id = window.setInterval(pingFocus, 20000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
      api.setFocusedPort({ oltId, iface, active: false }).catch(() => {});
    };
  }, [focusedPon?.oltId, focusedPon?.iface, snapshot.standby, isBackupMode]);

  const wsRef = useRef<WebSocket | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const [resumingStandby, setResumingStandby] = useState(false);

  const showClusterToast = useCallback((msg: string) => {
    setClusterToast(msg);
    if (clusterToastTimerRef.current) {
      window.clearTimeout(clusterToastTimerRef.current);
    }
    clusterToastTimerRef.current = window.setTimeout(() => setClusterToast(null), 5000);
  }, []);

  const callPywebviewWithTimeout = useCallback(
    async <T,>(
      fn: (() => Promise<T> | T | undefined) | undefined,
      timeoutMs = 9000,
      timeoutMsg = 'Tempo limite excedido ao comunicar com o cliente local.'
    ): Promise<T | undefined> => {
      if (typeof fn !== 'function') return undefined;
      return await new Promise<T | undefined>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(timeoutMsg)), timeoutMs);
        Promise.resolve()
          .then(() => fn())
          .then((val) => {
            window.clearTimeout(timer);
            resolve(val);
          })
          .catch((err) => {
            window.clearTimeout(timer);
            reject(err);
          });
      });
    },
    []
  );

  const reconnectToUrl = useCallback(async (url: string) => {
    const clean = String(url || '').trim();
    if (!clean) return;
    setUpstreamBanner(null);
    const connFn = window.pywebview?.api?.connect_to_server;
    if (connFn) {
      try {
        const res = await callPywebviewWithTimeout(() => connFn(clean), 9000);
        if (res?.ok) return;
      } catch {}
    }
    const sep = clean.includes('?') ? '&' : '?';
    const nextUrl = clean.includes('clientMode=') ? clean : `${clean}${sep}clientMode=${encodeURIComponent(clientMode || 'client')}`;
    window.location.href = nextUrl;
  }, [clientMode, callPywebviewWithTimeout]);

  const handleRetryUpstream = useCallback(async () => {
    const retryFn = window.pywebview?.api?.retry_upstream_now;
    if (!retryFn) {
      showClusterToast('Reconecte abrindo o endereço do Servidor no navegador.');
      return;
    }
    try {
      const res = await callPywebviewWithTimeout(() => retryFn(), 9000);
      if (!res?.ok) {
        showClusterToast(res?.message || 'Servidor e Admin continuam inacessíveis no momento.');
      }
    } catch (err) {
      showClusterToast(err instanceof Error ? err.message : 'Falha ao consultar Servidor/Admin.');
    }
  }, [showClusterToast, callPywebviewWithTimeout]);

  const openServerSwitchModal = useCallback(async () => {
    setServerSwitchErr(null);
    setServerSwitchMsg(null);
    let initial = config?.cluster?.primaryServerUrl || '';
    try {
      const st = await window.pywebview?.api?.get_cluster_status?.();
      if (st?.cluster?.primaryServerUrl !== undefined) {
        initial = st.cluster.primaryServerUrl || '';
      }
    } catch {}
    setServerSwitchInput(initial);
    setServerSwitchOpen(true);
  }, [config?.cluster?.primaryServerUrl]);

  const hasDesktopBridgeForUpdate = Boolean(window.pywebview?.api);
  const hasModernUpdaterBridge = typeof window.pywebview?.api?.get_update_status === 'function';
  const minRequiredClientVer = serverInfo?.minClientVersion || '';
  const effectiveLocalAppVer = localAppVersion || updateState?.currentVersion || '';
  const updateSt = updateState?.status || 'idle';
  const isLegacyUpdateBlocked = Boolean(
    hasDesktopBridgeForUpdate &&
      !hasModernUpdaterBridge &&
      minRequiredClientVer &&
      compareSemverLocal(minRequiredClientVer, '2.7.0') >= 0 &&
      (!effectiveLocalAppVer || compareSemverLocal(effectiveLocalAppVer, minRequiredClientVer) < 0) &&
      updateSt !== 'downloading' &&
      updateSt !== 'verifying' &&
      updateSt !== 'installing' &&
      updateSt !== 'available'
  );

  const updateOverlayBlocking = Boolean(
    isLegacyUpdateBlocked ||
      (updateState &&
        (updateState.status === 'downloading' ||
          updateState.status === 'verifying' ||
          updateState.status === 'installing' ||
          updateState.status === 'error' ||
          (updateState.status === 'available' && updateState.mandatory)))
  );

  const isBusyInteraction = Boolean(
    (tabs.some((t) => t.kind === 'ssh') && sshTabs.length > 0) ||
      (firstBootOpen && (!isBackupMode || firstBootDirty)) ||
      authRequired ||
      unlockOpen ||
      addOltOpen ||
      serverSwitchOpen ||
      updateOverlayBlocking ||
      Boolean(onuActionReq) ||
      Boolean(pendingConfirm) ||
      settingsDirty
  );

  useEffect(() => {
    isBusyRef.current = isBusyInteraction;
    window.__PARKSNM_BUSY_INTERACTION__ = isBusyInteraction;
    void window.pywebview?.api?.set_ui_busy?.(isBusyInteraction);
  }, [isBusyInteraction]);

  const applyRemoteSessionCommand = useCallback(
    async (cmd: RemoteSessionCommand) => {
      if (!cmd || !cmd.action) return;
      if (cmd.id) {
        if (seenRemoteCmdIdsRef.current.has(cmd.id)) return;
        seenRemoteCmdIdsRef.current.add(cmd.id);
      }
      const actor = cmd.by || 'Administrador';
      if (cmd.action === 'logout') {
        suppressAutoLoginRef.current = true;
        clearOperatorToken();
        try {
          await window.pywebview?.api?.clear_local_operator?.();
        } catch {}
        setSshTabs([]);
        setActiveSshTabId(null);
        setLocalStandby(false);
        setOperator(null);
        setLoginNotice(`Sua sessão foi encerrada remotamente por ${actor}. Faça login SSH novamente para continuar.`);
        setAuthRequired(true);
        try {
          wsRef.current?.close();
        } catch {}
      } else if (cmd.action === 'standby') {
        setStandbyReason(`Sessão colocada em repouso por ${actor}`);
        setSshTabs([]);
        setActiveSshTabId(null);
        setLocalStandby(true);
      } else if (cmd.action === 'resume') {
        lastActivityRef.current = Date.now();
        setLocalStandby(false);
        showClusterToast(`Sessão retomada remotamente por ${actor}.`);
      }
    },
    [showClusterToast]
  );

  useEffect(() => {
    let alive = true;
    let pollTimer: number | null = null;

    const onUpstreamAvailable = (ev: Event) => {
      const custom = ev as CustomEvent<{ url?: string; label?: string }>;
      if (custom.detail?.url) {
        setUpstreamBanner({
          url: custom.detail.url,
          label: custom.detail.label || 'Servidor Principal'
        });
      }
    };
    const onUpdateState = (ev: Event) => {
      const custom = ev as CustomEvent<ReleaseUpdateState>;
      if (custom.detail && custom.detail.status) {
        setUpdateState(custom.detail);
        if (custom.detail.currentVersion) setLocalAppVersion(custom.detail.currentVersion);
      }
    };

    const syncLocalPrefsFromBridge = async () => {
      try {
        const prefs = await window.pywebview?.api?.get_local_prefs?.();
        if (!alive || !prefs) return;
        if (prefs.theme) {
          const nextTh = resolvePreferredThemeId(prefs.theme);
          setTheme(nextTh);
          applyThemeToDom(nextTh);
          writeCachedLocalPrefs({ theme: nextTh });
        }
        if (typeof prefs.inspectorOpen === 'boolean') {
          setInspectorOpen(prefs.inspectorOpen);
          writeCachedLocalPrefs({ inspectorOpen: prefs.inspectorOpen });
        }
      } catch {}
    };

    const syncDesktopBridge = async () => {
      const apiBridge = window.pywebview?.api;
      if (!apiBridge || !alive) return;
      try {
        const [clSt, upSt] = await Promise.all([
          apiBridge.get_cluster_status?.().catch(() => null),
          apiBridge.get_update_status?.().catch(() => null)
        ]);
        if (!alive) return;
        if (clSt?.nodeId) {
          setLocalNodeId(clSt.nodeId);
        }
        const resolvedVer = clSt?.version || upSt?.currentVersion || null;
        if (resolvedVer) setLocalAppVersion(resolvedVer);
        if (clSt?.pendingFailbackUrl) {
          setUpstreamBanner({
            url: clSt.pendingFailbackUrl,
            label: clSt.pendingFailbackLabel || 'Servidor Principal'
          });
        }
        if (Array.isArray(clSt?.pendingCommands) && clSt.pendingCommands.length > 0) {
          for (const cmd of clSt.pendingCommands) {
            void applyRemoteSessionCommand(cmd);
          }
        }
        if (upSt?.status) setUpdateState(upSt);

        const nextMs =
          upSt && (upSt.status === 'checking' || upSt.status === 'downloading' || upSt.status === 'verifying' || upSt.status === 'installing')
            ? 500
            : 12000;
        if (pollTimer) window.clearTimeout(pollTimer);
        pollTimer = window.setTimeout(() => {
          void syncDesktopBridge();
        }, nextMs);
      } catch {}
    };

    const tryBridgeAutoLogin = async () => {
      if (!alive || !window.pywebview?.api?.load_local_operator) return;
      setDesktopBridgePending(false);
      if (suppressAutoLoginRef.current) return;
      if (!operatorRef.current && (authRequiredRef.current || !getOperatorToken())) {
        const ok = await attemptSilentAutoLoginRef.current();
        if (ok && alive) {
          await loadBootstrapRef.current();
        }
      }
    };

    const onBridgeReady = () => {
      setDesktopBridgePending(false);
      void syncLocalPrefsFromBridge();
      void syncDesktopBridge();
      void tryBridgeAutoLogin();
    };

    window.addEventListener('parksnm-upstream-available', onUpstreamAvailable);
    window.addEventListener('parksnm-update-state', onUpdateState);
    window.addEventListener('pywebviewready', onBridgeReady);

    void syncLocalPrefsFromBridge();
    void syncDesktopBridge();
    const retryTimers = [250, 750, 1500].map((ms) =>
      window.setTimeout(() => {
        if (window.pywebview?.api) {
          setDesktopBridgePending(false);
          void syncLocalPrefsFromBridge();
          void syncDesktopBridge();
          void tryBridgeAutoLogin();
        }
      }, ms)
    );

    return () => {
      alive = false;
      if (pollTimer) window.clearTimeout(pollTimer);
      retryTimers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener('parksnm-upstream-available', onUpstreamAvailable);
      window.removeEventListener('parksnm-update-state', onUpdateState);
      window.removeEventListener('pywebviewready', onBridgeReady);
    };
  }, [applyRemoteSessionCommand]);

  useEffect(() => {
    void window.pywebview?.api?.set_station_telemetry?.(
      operator?.username || '',
      Boolean(localStandby || snapshot.standby),
      sshTabs.length
    );
  }, [operator?.username, localStandby, snapshot.standby, sshTabs.length]);

  const handleEnterStandby = useCallback(
    async (reason = 'Inatividade') => {
      if (isAdminServingLan) {
        showClusterToast('Admin ativo servindo a LAN: repouso bloqueado enquanto o Servidor estiver offline.');
        return;
      }
      setStandbyReason(reason);
      setLocalStandby(true);
      setSshTabs([]);
      setActiveSshTabId(null);
      try {
        await api.enterStandby(reason);
      } catch {}
    },
    [isAdminServingLan, showClusterToast]
  );

  const handleResumeStandby = useCallback(async () => {
    setResumingStandby(true);
    try {
      lastActivityRef.current = Date.now();
      await api.resumeSession();
      setLocalStandby(false);
    } finally {
      setResumingStandby(false);
    }
  }, []);

  useEffect(() => {
    const sleeping = Boolean(localStandby || snapshot.standby);
    const touch = () => {
      if (!sleeping) {
        lastActivityRef.current = Date.now();
      }
    };
    const opts = { passive: true } as AddEventListenerOptions;
    window.addEventListener('mousemove', touch, opts);
    window.addEventListener('mousedown', touch, opts);
    window.addEventListener('keydown', touch);
    window.addEventListener('wheel', touch, opts);
    window.addEventListener('touchstart', touch, opts);

    const idleTimer = window.setInterval(() => {
      const idleMin = config?.idleTimeoutMin ?? 30;
      if (
        sleeping ||
        firstBootOpen ||
        unlockOpen ||
        authRequired ||
        idleMin <= 0 ||
        serverInfo?.role === 'server' ||
        isAdminServingLan ||
        isBackupMode
      ) {
        return;
      }
      if (Date.now() - lastActivityRef.current >= idleMin * 60_000) {
        void handleEnterStandby(`Inatividade (${idleMin}m)`);
      }
    }, 15000);

    return () => {
      window.removeEventListener('mousemove', touch, opts);
      window.removeEventListener('mousedown', touch, opts);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('wheel', touch, opts);
      window.removeEventListener('touchstart', touch, opts);
      window.clearInterval(idleTimer);
    };
  }, [localStandby, snapshot.standby, config?.idleTimeoutMin, firstBootOpen, unlockOpen, authRequired, serverInfo?.role, isAdminServingLan, isBackupMode, handleEnterStandby]);

  useEffect(() => {
    const onExportSaved = (ev: Event) => {
      const detail = (ev as CustomEvent<{ filename: string; path?: string; dir?: string; method?: string }>).detail;
      if (!detail?.filename) return;
      setExportToast(detail);
      if (exportToastTimerRef.current) window.clearTimeout(exportToastTimerRef.current);
      exportToastTimerRef.current = window.setTimeout(() => setExportToast(null), 9000);
    };
    window.addEventListener('parksnm-export-saved', onExportSaved);
    return () => {
      window.removeEventListener('parksnm-export-saved', onExportSaved);
      if (exportToastTimerRef.current) window.clearTimeout(exportToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const attemptSilentAutoLogin = useCallback(async (): Promise<boolean> => {
    const apiBridge = window.pywebview?.api;
    if (
      suppressAutoLoginRef.current ||
      autoLoginBusyRef.current ||
      !apiBridge?.load_local_operator
    ) {
      return false;
    }
    autoLoginBusyRef.current = true;
    try {
      const [saved, wsId, clSt] = await Promise.all([
        apiBridge.load_local_operator().catch(() => null),
        apiBridge.get_workstation_identity?.().catch(() => null),
        apiBridge.get_cluster_status?.().catch(() => null)
      ]);
      if (clSt?.nodeId) setLocalNodeId(clSt.nodeId);
      if (!saved?.remember || !saved.username || !saved.password) {
        setHasSavedCredentials(false);
        return false;
      }
      setPrefillOperatorUser(saved.username);
      setHasSavedCredentials(true);

      let resumed = false;
      if (saved.token) {
        if (saved.token !== getOperatorToken()) {
          setOperatorToken(saved.token);
        }
        const me = await api.authMe().catch(() => null);
        if (me?.authenticated) {
          resumed = true;
          try {
            await apiBridge.update_local_operator_token?.(saved.token, window.location.origin);
          } catch {}
        } else {
          clearOperatorToken();
        }
      }

      if (!resumed) {
        try {
          const loginRes = await api.authLogin({
            username: saved.username,
            password: saved.password,
            workstationHost: wsId?.hostname || undefined,
            workstationUser: wsId?.osUser || undefined,
            workstationIp: wsId?.lanIp || undefined,
            originRole: wsId?.role || (clientMode === 'client' ? 'client' : 'admin'),
            nodeId: getOrInitLocalNodeId(),
            rememberMe: true
          });
          await apiBridge
            .save_local_operator?.(saved.username, saved.password, loginRes.token, true, window.location.origin)
            .catch(() => {});
          resumed = true;
        } catch (loginErr) {
          const msg = loginErr instanceof Error ? loginErr.message : '';
          if (/recusad|inválid|bloquead/i.test(msg)) {
            await apiBridge.clear_local_operator?.().catch(() => {});
            setHasSavedCredentials(false);
            setLoginNotice(msg);
          } else if (msg) {
            setLoginNotice(`${msg} (suas credenciais salvas permanecem protegidas no cofre local)`);
          }
        }
      }
      return resumed;
    } finally {
      autoLoginBusyRef.current = false;
    }
  }, [clientMode]);

  const attemptSilentAutoLoginRef = useRef(attemptSilentAutoLogin);
  attemptSilentAutoLoginRef.current = attemptSilentAutoLogin;

  const loadBootstrap = useCallback(async () => {
    try {
      let data = await api.bootstrap();

      if (data.authRequired) {
        const resumed = await attemptSilentAutoLogin();
        if (resumed) {
          data = await api.bootstrap();
        }
      }

      const needsAuth = Boolean(data.authRequired);
      const layoutRes = !needsAuth
        ? await api.getLayout().catch(() => ({ ok: true, layout: {} as WorkbenchLayout }))
        : { ok: true, layout: {} as WorkbenchLayout };

      setMeta(data.meta);
      setErrorBanner(data.error);
      setOlts(data.olts);
      setSnapshot(data.snapshot);
      setConfig(data.config);
      setServerInfo(data.serverInfo || null);
      setMacros(data.macros || []);
      setOperator(data.operator || null);
      setOltsForLogin(data.oltsForLogin || []);
      setAuthRequired(needsAuth);
      if (!needsAuth) {
        setLoginNotice(null);
      }
      if (data.operator) {
        void window.pywebview?.api?.set_operator_failover_policy?.(
          data.operator.profile || '',
          data.operator.failoverEligible !== false
        );
      } else {
        void window.pywebview?.api?.set_operator_failover_policy?.('', true);
      }

      if (!needsAuth && layoutRes.layout?.topologyPositions) {
        setTopologyPositions(layoutRes.layout.topologyPositions);
      }

      const firstId = data.olts[0]?.id || null;
      setSelectedOltId((prev) => prev || firstId);

      if ((data.config.initialized === false || clientMode === 'server-setup') && !firstAccessPrompted && !isClientRole) {
        setFirstAccessPrompted(true);
        setFirstBootOpen(true);
      } else if (!needsAuth && !firstAccessPrompted) {
        setFirstAccessPrompted(true);
        if (data.meta.needsCustomMaster) {
          setUnlockOpen(true);
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [firstAccessPrompted, clientMode, isClientRole]);

  const loadBootstrapRef = useRef(loadBootstrap);
  loadBootstrapRef.current = loadBootstrap;

  useEffect(() => {
    if (!desktopBridgePending) return;
    if (window.pywebview?.api) {
      setDesktopBridgePending(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setDesktopBridgePending(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [desktopBridgePending]);

  useEffect(() => {
    const onAuthRequired = () => {
      setOperator(null);
      try {
        wsRef.current?.close();
      } catch {}
      if (!suppressAutoLoginRef.current && window.pywebview?.api?.load_local_operator) {
        void attemptSilentAutoLogin().then((resumed) => {
          if (resumed) {
            void loadBootstrap();
          } else {
            setAuthRequired(true);
          }
        });
      } else {
        setAuthRequired(true);
      }
    };
    window.addEventListener('parksnm-auth-required', onAuthRequired);
    return () => window.removeEventListener('parksnm-auth-required', onAuthRequired);
  }, [attemptSilentAutoLogin, loadBootstrap]);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (
      authRequired &&
      !operator &&
      !suppressAutoLoginRef.current &&
      window.pywebview?.api?.load_local_operator
    ) {
      void attemptSilentAutoLogin().then((resumed) => {
        if (resumed) {
          void loadBootstrap();
        }
      });
    }
  }, [authRequired, operator, attemptSilentAutoLogin, loadBootstrap]);

  const refreshOutageRadarAndVoalle = useCallback(async () => {
    if (authRequiredRef.current) return;
    setOutageRadarBusy(true);
    try {
      const shouldQueryVoalle = HAS_VOALLE_SYNC && serverInfo?.integrations?.voalleSync !== false;
      const [rad, vo] = await Promise.all([
        api.getOutageRadar().catch(() => null),
        shouldQueryVoalle ? api.getVoalleStatus().catch(() => null) : Promise.resolve(null)
      ]);
      if (rad?.ok) setOutageRadar(rad);
      if (vo?.ok) setVoalleStatus(vo);
    } finally {
      setOutageRadarBusy(false);
    }
  }, [serverInfo?.integrations?.voalleSync]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVis = () => {
      document.documentElement.dataset.docHidden = document.hidden ? '1' : '0';
    };
    syncVis();
    document.addEventListener('visibilitychange', syncVis);
    return () => document.removeEventListener('visibilitychange', syncVis);
  }, []);

  useEffect(() => {
    if (authRequired || !config) return;
    void refreshOutageRadarAndVoalle();
    const timer = window.setInterval(() => {
      if (!document.hidden && streamStatusRef.current !== 'live') {
        void refreshOutageRadarAndVoalle();
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [authRequired, config, refreshOutageRadarAndVoalle]);

  useEffect(() => {
    if (!pendingConfirm) setConfirmError(null);
  }, [pendingConfirm]);

  useEffect(() => {
    if (authRequired || !config) return;
    let alive = true;
    let pingTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;
    let hadConnectedOnce = false;
    const connectWs = () => {
      if (!alive || authRequired) return;
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const tok = getOperatorToken();
      const nodeId = getOrInitLocalNodeId();
      const wsParams = new URLSearchParams();
      if (tok) wsParams.set('sessionToken', tok);
      if (nodeId) wsParams.set('nodeId', nodeId);
      const qs = wsParams.toString() ? `?${wsParams.toString()}` : '';
      const ws = new WebSocket(`${proto}://${window.location.host}/ws/events${qs}`);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttempt = 0;
        streamStatusRef.current = 'live';
        setStreamState((prev) => ({ ...prev, status: 'live' }));
        try {
          if (hadConnectedOnce) {
            ws.send(JSON.stringify({ type: 'resync' }));
          }
          hadConnectedOnce = true;
          ws.send(JSON.stringify({ type: 'ping', clientTs: Date.now() }));
        } catch {}
        if (pingTimer !== null) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN && !document.hidden) {
            try {
              ws.send(JSON.stringify({ type: 'ping', clientTs: Date.now() }));
            } catch {}
          }
        }, 12000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          const nowIso = new Date().toISOString();
          const msgSeq = typeof msg.seq === 'number' ? msg.seq : undefined;
          const msgSnapSeq = typeof msg.snapshotSeq === 'number' ? msg.snapshotSeq : undefined;
          if (msgSnapSeq !== undefined) {
            if (
              msg.type === 'snapshot-delta' &&
              snapshotSeqRef.current > 0 &&
              msgSnapSeq > snapshotSeqRef.current + 1 &&
              ws.readyState === WebSocket.OPEN
            ) {
              try {
                ws.send(JSON.stringify({ type: 'resync' }));
              } catch {}
            }
            snapshotSeqRef.current = msgSnapSeq;
          }
          streamStatusRef.current = 'live';
          setStreamState((prev) => ({
            status: 'live',
            lastSeq: msgSeq ?? prev.lastSeq,
            snapshotSeq: msgSnapSeq ?? prev.snapshotSeq,
            lastEventAt: nowIso,
            latencyMs:
              msg.type === 'pong' && typeof msg.clientTs === 'number'
                ? Math.max(0, Date.now() - Number(msg.clientTs))
                : prev.latencyMs
          }));

          if (msg.type === 'snapshot') {
            setSnapshot(msg.data);
            if (msg.outageRadar?.ok) setOutageRadar(msg.outageRadar);
            if (msg.serverHealth?.ok) setServerHealth(msg.serverHealth);
          } else if (msg.type === 'snapshot-delta' && msg.data) {
            setSnapshot((prev) => {
              const incomingStates = msg.data.states || {};
              const mergedStates: Record<string, any> = { ...(prev.states || {}) };
              for (const [oId, nextOltSt] of Object.entries(incomingStates) as [string, any][]) {
                const prevOltSt = mergedStates[oId];
                mergedStates[oId] = {
                  ...(prevOltSt || {}),
                  ...nextOltSt,
                  ponDetails: nextOltSt?.ponDetails !== undefined ? nextOltSt.ponDetails : prevOltSt?.ponDetails
                };
              }
              return {
                ...prev,
                states: mergedStates,
                downtimeEvents: msg.data.downtimeEvents ?? prev.downtimeEvents,
                taskLogs: msg.data.taskLogs ?? prev.taskLogs,
                progressiveSync: msg.data.progressiveSync ?? prev.progressiveSync,
                outageSummary: msg.data.outageSummary ?? prev.outageSummary,
                lastUpdatedAt: msg.data.lastUpdatedAt ?? prev.lastUpdatedAt
              };
            });
          } else if (msg.type === 'heartbeat') {
            if (msg.serverHealth?.ok) setServerHealth(msg.serverHealth);
          } else if (msg.type === 'outage-radar-delta' && msg.outageRadar?.ok) {
            setOutageRadar(msg.outageRadar);
          } else if (msg.type === 'voalle-worker-status' && msg.voalleWorker) {
            setVoalleStatus((prev) => (prev ? { ...prev, worker: msg.voalleWorker } : prev));
            setServerHealth((prev) => (prev ? { ...prev, voalleWorker: msg.voalleWorker } : prev));
          } else if (msg.type === 'manual-notes-updated') {
            window.dispatchEvent(new CustomEvent('parksnm-manual-notes-updated', { detail: msg }));
          } else if (msg.type === 'inventory') {
            setMeta(msg.data.meta || {});
            setErrorBanner(msg.data.error || null);
            setOlts(msg.data.olts || []);
            if (msg.data.snapshot) setSnapshot(msg.data.snapshot);
            if (msg.data.config) setConfig(msg.data.config);
            if (msg.data.serverInfo) setServerInfo(msg.data.serverInfo);
          } else if (msg.type === 'locate-progress') {
            setLocateProgress(msg.data || null);
          } else if (msg.type === 'los-fixa-progress') {
            window.dispatchEvent(new CustomEvent('parksnm-los-fixa-progress', { detail: msg.data }));
          } else if (msg.type === 'audit-entry' && msg.entry) {
            const entry = msg.entry as AuditLogEntry;
            setLatestAuditEntry(entry);
            setLiveAuditBuffer((prev) =>
              prev.some((e) => e.id === entry.id) ? prev : [entry, ...prev].slice(0, 60)
            );
          } else if (msg.type === 'alarm-event' && msg.alarm) {
            showClusterToast(`Alarme (${msg.alarm.severity || 'warn'}): ${msg.alarm.message || msg.alarm.kind}`);
          } else if (msg.type === 'outage-incident' && msg.incident) {
            showClusterToast(`Incidente (${msg.incident.kind || 'queda'}): ${msg.incident.title || msg.incident.oltName || ''}`);
            void refreshOutageRadarAndVoalle();
          } else if (msg.type === 'maintenance-updated') {
            void refreshOutageRadarAndVoalle();
          } else if (msg.type === 'config-reloaded') {
            void loadBootstrapRef.current();
          } else if (msg.type === 'telemetry-alert' && msg.alert) {
            showClusterToast(`Alerta Telemetria: ${msg.alert.message || msg.alert.eventType || 'Burst detectado'}`);
          } else if (msg.type === 'cluster-nodes-updated' && Array.isArray(msg.nodes)) {
            window.dispatchEvent(new CustomEvent('parksnm-cluster-nodes-updated', { detail: msg.nodes }));
          } else if (msg.type === 'remote-session-command' && msg.action) {
            void applyRemoteSessionCommand(msg as RemoteSessionCommand);
          } else if (msg.type === 'session_revoked') {
            clearOperatorToken();
            setOperator(null);
            showClusterToast(msg.reason ? `Sessão encerrada: ${String(msg.reason)}` : 'Sessão encerrada.');
            window.dispatchEvent(new CustomEvent('parksnm-auth-required'));
          } else if (msg.type === 'release-update-available') {
            void loadBootstrap();
            void window.pywebview?.api
              ?.check_for_updates?.('')
              .then((st) => {
                if (st) setUpdateState(st);
              })
              .catch(() => {});
          } else if (msg.type === 'cluster-redirect' && msg.targetUrl) {
            if (isBusyRef.current) {
              setUpstreamBanner({
                url: String(msg.targetUrl),
                label: 'Servidor Principal voltou online'
              });
            } else {
              void reconnectToUrl(String(msg.targetUrl));
            }
          }
        } catch {}
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        streamStatusRef.current = alive && !authRequired ? 'reconnecting' : 'offline';
        setStreamState((prev) => ({
          ...prev,
          status: alive && !authRequired ? 'reconnecting' : 'offline'
        }));
        if (alive && !authRequired) {
          const delayMs = reconnectAttempt === 0 ? 600 : reconnectAttempt === 1 ? 1200 : 2500;
          reconnectAttempt++;
          if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
          reconnectTimer = window.setTimeout(connectWs, delayMs);
        }
      };
    };

    connectWs();
    const triggerResync = () => {
      if (!alive || authRequired) return;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        connectWs();
      } else {
        try {
          wsRef.current.send(JSON.stringify({ type: 'resync' }));
          wsRef.current.send(JSON.stringify({ type: 'ping', clientTs: Date.now() }));
        } catch {}
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        triggerResync();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('online', triggerResync);
    return () => {
      alive = false;
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('online', triggerResync);
      try {
        wsRef.current?.close();
      } catch {}
    };
  }, [authRequired, config?.initialized, loadBootstrap, applyRemoteSessionCommand]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setCtrlFOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const globalCounts = useMemo(() => {
    let unconf = 0;
    let blacklist = 0;
    let anomalies = 0;
    for (const o of olts) {
      const st = snapshot.states[o.id];
      if (!st) continue;
      unconf += st.summary?.unconfiguredOnus?.length || 0;
      blacklist += st.summary?.blacklist?.length || 0;
      for (const det of Object.values(st.ponDetails || {})) {
        for (const u of det.onus || []) {
          const isIna = /INACTIVE/i.test(u.status);
          const isInv = /INVALID/i.test(u.status);
          const lowRx = u.powerLevelDbm !== null && (u.powerLevelDbm < -28 || u.powerLevelDbm > -7);
          const lowRssi = u.rssiDbm !== null && u.rssiDbm < -30;
          if (isIna || isInv || lowRx || lowRssi) anomalies++;
        }
      }
    }
    return { unconf, blacklist, anomalies };
  }, [olts, snapshot.states]);

  const handleInspectTarget = (target: InspectorTarget) => {
    setInspectorTarget(target);
    if (target.kind === 'olt' || target.kind === 'pon' || target.kind === 'uplink') {
      setSelectedOltId(target.oltId);
    }
  };

  const guardSettingsNavigation = useCallback(
    (action: () => void, message: string) => {
      if (activeTabId === 'settings' && settingsDirty) {
        setPendingTabDiscard({
          message,
          onConfirm: () => {
            setPendingTabDiscard(null);
            setSettingsDirty(false);
            action();
          }
        });
        return;
      }
      action();
    },
    [activeTabId, settingsDirty]
  );

  const openWorkspaceTab = useCallback(
    (
      kind: WorkspaceTabKind,
      opts?: {
        oltId?: string;
        iface?: string;
        highlightSerial?: string | null;
        opticalBand?: 'ALL' | OpticalBand;
        subTool?: AdvancedSubTool;
        operationsSubTab?: 'incidents' | 'alarms' | 'maintenance' | 'reports' | 'notes';
        clusterSubTab?: 'stations' | 'users';
        userFilter?: string;
      }
    ) => {
      const oltId = opts?.oltId || selectedOltId || olts[0]?.id;
      const olt = olts.find((o) => o.id === oltId);

      let tabId: string = kind;
      let title = 'Topologia Principal';

      if (kind === 'topology') {
        tabId = 'topology';
        title = 'Topologia Principal';
      } else if (kind === 'global-query') {
        tabId = 'global-query';
        title = 'Consulta ONUs (Cidade)';
      } else if (kind === 'global-unauth') {
        tabId = 'global-unauth';
        title = 'Desprovisionadas Geral';
      } else if (kind === 'global-blacklist') {
        tabId = 'global-blacklist';
        title = 'Blacklist Geral';
      } else if (kind === 'global-anomalies') {
        tabId = 'global-anomalies';
        title = 'Anomalias & Duplicadas';
      } else if (kind === 'global-macs') {
        tabId = 'global-macs';
        title = 'Tabela Global MACs';
      } else if (kind === 'optical-analysis') {
        tabId = 'optical-analysis';
        title = 'Análise Óptica';
      } else if (kind === 'advanced-tools') {
        if (!isNocOrAdmin) {
          showClusterToast('Ferramentas avançadas/migração restritas a NOC e Admin.');
          return;
        }
        tabId = 'advanced-tools';
        title = 'Migração, Lote, Diff & CLI';
      } else if (kind === 'auto-inspection') {
        tabId = 'auto-inspection';
        title = 'Auto-Inspeção da Rede';
      } else if (kind === 'network-tools') {
        tabId = 'network-tools';
        title = 'Ping, Tracert & ONU';
      } else if (kind === 'audit-logs') {
        tabId = 'audit-logs';
        title = 'Auditoria de Usuários';
      } else if (kind === 'cluster-nodes') {
        if (!isNocOrAdmin && effectiveClientRestricted) {
          showClusterToast('Acesso ao painel Cluster restrito a NOC, Admin e Servidor.');
          return;
        }
        tabId = 'cluster-nodes';
        title = 'Cluster & Nós';
      } else if (kind === 'telemetry') {
        if (effectiveClientRestricted) {
          showClusterToast('Telemetria forense restrita a Admin e Servidor.');
          return;
        }
        tabId = 'telemetry';
        title = 'Telemetria & Saúde';
      } else if (kind === 'operations') {
        tabId = 'operations';
        title = 'Centro Operacional';
      } else if (kind === 'performance') {
        tabId = 'performance';
        title = 'Status & Desempenho';
      } else if (kind === 'ssh') {
        if (!isNocOrAdmin) {
          showClusterToast('Terminal SSH restrito aos perfis NOC e Admin.');
          return;
        }
        tabId = 'ssh';
        title = 'Terminal SSH';
      } else if (kind === 'settings') {
        tabId = 'settings';
        title = 'Configurações';
      } else if (olt) {
        const oltTitle = getOltAlias(olt);
        if (kind === 'olt-shelf') {
          tabId = `olt-shelf:${olt.id}`;
          title = `${oltTitle} • Chassi`;
        } else if (kind === 'olt-onus') {
          tabId = `olt-onus:${olt.id}`;
          title = `${oltTitle} • ONUs${opts?.iface && opts.iface !== 'ALL' ? ` (${opts.iface})` : ''}`;
        } else if (kind === 'olt-unauth') {
          tabId = `olt-unauth:${olt.id}`;
          title = `${oltTitle} • Desprov.`;
        } else if (kind === 'olt-profiles') {
          tabId = `olt-profiles:${olt.id}`;
          title = `${oltTitle} • Profiles`;
        } else if (kind === 'olt-traffic') {
          tabId = `olt-traffic:${olt.id}`;
          title = `${oltTitle} • Tráfego`;
        } else if (kind === 'olt-history') {
          tabId = `olt-history:${olt.id}`;
          title = `${oltTitle} • Histórico`;
        }
      }

      const applyOpen = () => {
        if (olt) setSelectedOltId(olt.id);
        setTabs((prev) => {
          const exists = prev.find((t) => t.id === tabId);
          if (exists) {
            return prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    title,
                    iface: opts?.iface ?? t.iface,
                    highlightSerial: opts?.highlightSerial !== undefined ? opts.highlightSerial : t.highlightSerial,
                    opticalBand: opts?.opticalBand ?? t.opticalBand,
                    subTool: opts?.subTool ?? t.subTool,
                    operationsSubTab: opts?.operationsSubTab ?? t.operationsSubTab,
                    clusterSubTab: opts?.clusterSubTab ?? t.clusterSubTab,
                    userFilter: opts?.userFilter ?? t.userFilter
                  }
                : t
            );
          }
          return [
            ...prev,
            {
              id: tabId,
              kind,
              title,
              oltId: olt?.id,
              iface: opts?.iface || 'ALL',
              highlightSerial: opts?.highlightSerial || null,
              opticalBand: opts?.opticalBand || 'ALL',
              subTool: opts?.subTool,
              operationsSubTab: opts?.operationsSubTab,
              clusterSubTab: opts?.clusterSubTab,
              userFilter: opts?.userFilter
            }
          ];
        });
        setActiveTabId(tabId);
      };

      if (tabId !== activeTabId) {
        guardSettingsNavigation(
          applyOpen,
          'Há alterações não salvas em Configurações. Deseja sair da aba sem salvar?'
        );
      } else {
        applyOpen();
      }
    },
    [olts, selectedOltId, activeTabId, guardSettingsNavigation]
  );

  const closeWorkspaceTabDirect = (tabId: string) => {
    setTabs((prev) => {
      const target = prev.find((t) => t.id === tabId);
      if (!target || target.pinned) return prev;
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        setActiveTabId(next[next.length - 1]?.id || 'topology');
      }
      return next;
    });
  };

  const closeWorkspaceTab = (tabId: string) => {
    if (tabId === 'settings' && settingsDirty) {
      setPendingTabDiscard({
        message: 'Há alterações não salvas em Configurações. Deseja fechar a aba e descartar?',
        onConfirm: () => {
          setPendingTabDiscard(null);
          setSettingsDirty(false);
          closeWorkspaceTabDirect(tabId);
        }
      });
      return;
    }
    closeWorkspaceTabDirect(tabId);
  };

  const openOltInNeManager = (oltId: string, sub: NeSubTab = 'shelf', iface?: string, serial?: string) => {
    handleInspectTarget(
      iface && iface !== 'ALL' ? { kind: 'pon', oltId, iface } : { kind: 'olt', oltId }
    );
    const kindMap: Record<NeSubTab, WorkspaceTabKind> = {
      shelf: 'olt-shelf',
      onus: 'olt-onus',
      unconfigured: 'olt-unauth',
      profiles: 'olt-profiles',
      traffic: 'olt-traffic'
    };
    openWorkspaceTab(kindMap[sub], {
      oltId,
      iface: iface || 'ALL',
      highlightSerial: serial || null
    });
  };

  const handleOpenSsh = (oltId?: string) => {
    const targetId = oltId || selectedOltId || olts[0]?.id;
    if (targetId) {
      setSelectedOltId(targetId);
      const existing = sshTabs.find((t) => t.oltId === targetId);
      if (existing) {
        setActiveSshTabId(existing.tabId);
      } else {
        const tabId = `ssh-${targetId}-${Date.now()}`;
        setSshTabs((prev) => [...prev, { tabId, oltId: targetId, nonce: 1 }]);
        setActiveSshTabId(tabId);
      }
    }
    openWorkspaceTab('ssh');
  };

  const handleSelectTheme = (nextTheme: string) => {
    applyThemeToDom(nextTheme);
    React.startTransition(() => {
      setTheme(nextTheme);
    });
    writeCachedLocalPrefs({ theme: nextTheme });
    setTimeout(() => {
      void window.pywebview?.api?.save_local_prefs?.({ theme: nextTheme });
    }, 60);
  };

  const handleToggleInspector = () => {
    setInspectorOpen((prev) => {
      const next = !prev;
      writeCachedLocalPrefs({ inspectorOpen: next });
      void window.pywebview?.api?.save_local_prefs?.({ inspectorOpen: next });
      return next;
    });
  };

  const handleSaveTopologyPositions = (nextPos: Record<string, { x: number; y: number }>) => {
    setTopologyPositions(nextPos);
    api.saveLayout({ topologyPositions: nextPos }).catch(() => {});
  };

  const openEditOnu = (oltId: string, iface: string, serial: string) => {
    if (!canWriteOnu) {
      showClusterToast('Perfil RO (Somente Leitura) não permite editar ONUs.');
      return;
    }
    const idxEntry = snapshot.states[oltId]?.summary?.onuIndex?.find(
      (x) => x.serial.toLowerCase() === serial.toLowerCase()
    );
    const detOnu = snapshot.states[oltId]?.ponDetails?.[iface]?.onus?.find(
      (x) => x.serial.toLowerCase() === serial.toLowerCase()
    );
    const vlansObj = detOnu?.vlanProfiles || idxEntry?.vlanProfiles || {};
    const ethObj = detOnu?.ethernetProfiles || idxEntry?.ethernetProfiles || {};
    setOnuActionReq({
      mode: 'edit',
      oltId,
      iface: detOnu?.iface || idxEntry?.iface || iface,
      serial,
      alias: detOnu?.alias || idxEntry?.alias || '',
      flowProfile: detOnu?.flowProfile || idxEntry?.flowProfile || '',
      vlanProfile: Object.values(vlansObj)[0] || '',
      uniPort: Object.keys(vlansObj)[0] || '1',
      ethernetProfile: Object.values(ethObj)[0] || '',
      iphost: detOnu?.iphost || idxEntry?.iphost || ''
    });
  };

  const startPostProvisionVerify = async (
    oltId: string,
    iface: string,
    serial: string,
    extra?: { mgmtIp?: string; model?: string }
  ) => {
    const oltName = olts.find((o) => o.id === oltId)?.name || 'OLT';
    const isRouterCandidate = Boolean(extra?.mgmtIp || /1100|2101/i.test(extra?.model || ''));
    setPostProvToast({
      oltId,
      serial,
      oltName,
      iface,
      mgmtIp: extra?.mgmtIp,
      isRouterCandidate,
      attempt: 0,
      status: 'Aguardando ONU subir na fibra...',
      rxDbm: null,
      done: false
    });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await new Promise((r) => setTimeout(r, 4000));
      try {
        await api.collectPonPort(oltId, iface).catch(() => {});
        const sr = await api.searchBySerial(serial).catch(() => null);
        const card = sr?.card;
        if (card) {
          const isUp = card.status === 'ACTIVE';
          setPostProvToast({
            oltId,
            serial,
            oltName,
            iface,
            mgmtIp: extra?.mgmtIp || card.iphost || undefined,
            isRouterCandidate: isRouterCandidate || /1100|2101/i.test(card.model || ''),
            attempt,
            status: isUp ? 'ONU ACTIVE na OLT' : `Estado atual: ${card.status}`,
            rxDbm: card.signal?.rxDbm ?? null,
            done: isUp || attempt === 3
          });
          if (isUp) break;
        } else {
          setPostProvToast((prev) =>
            prev ? { ...prev, attempt, done: attempt === 3 } : null
          );
        }
      } catch {
        setPostProvToast((prev) =>
          prev ? { ...prev, attempt, done: attempt === 3 } : null
        );
      }
    }
    window.setTimeout(() => {
      setPostProvToast((prev) => (prev?.serial === serial ? null : prev));
    }, 12000);
  };

  const inspectOnuWithOptions = async (
    oltId: string,
    serial: string,
    iface: string,
    opts?: { refreshMacs?: boolean; initialTab?: OnuDetailTab; initialScriptScope?: OnuScriptScope }
  ) => {
    setInspectState((prev) => ({
      open: true,
      oltId,
      serial,
      iface,
      initialTab: opts?.initialTab || (prev.open && prev.serial === serial ? prev.initialTab : 'summary'),
      initialScriptScope:
        opts?.initialScriptScope || (prev.open && prev.serial === serial ? prev.initialScriptScope : 'olt'),
      loading: true,
      error: null,
      data: prev.open && prev.serial === serial ? prev.data : null
    }));
    try {
      const res = await api.inspectOnu(oltId, serial, iface, Boolean(opts?.refreshMacs));
      setInspectState((prev) => ({
        ...prev,
        loading: false,
        error: res.ok ? null : res.reason || 'Falha ao ler diagnóstico',
        data: res.diagnostic || null
      }));
    } catch (err) {
      setInspectState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err)
      }));
    }
  };

  const handleInspectOnu = (oltId: string, serial: string, iface: string) =>
    inspectOnuWithOptions(oltId, serial, iface);

  const handleOpenOnuScripts = (oltId: string, serial: string, iface: string) =>
    inspectOnuWithOptions(oltId, serial, iface, { initialTab: 'scripts', initialScriptScope: 'onu' });

  const requestRemoveOnu = (oltId: string, iface: string, serial: string) => {
    if (!canWriteOnu) {
      showClusterToast('Perfil RO (Somente Leitura) não permite remover ONUs.');
      return;
    }
    const olt = olts.find((o) => o.id === oltId);
    if (!olt) return;
    setPendingConfirm({
      title: `Remover ONU — ${olt.name} (${iface})`,
      description: `Confirma a remoção (desprovisionamento) da ONU ${serial} na porta ${iface}?`,
      commands: ['conf t', `interface ${iface}`, `no onu ${serial}`, 'end', 'copy running-config startup-config'],
      onConfirm: async () => {
        const res = await api.removeOnu(oltId, { iface, serial, saveConfig: true });
        if (res && res.ok === false) {
          throw new Error(res.reason || 'A OLT rejeitou o comando de remoção desta ONU.');
        }
        await api.collectPonPort(oltId, iface).catch(() => {});
      }
    });
  };

  const requestBatchRemove = (oltId: string, items: { iface: string; serial: string }[]) => {
    if (!isNocOrAdmin) {
      showClusterToast('Remoção em lote restrita aos perfis NOC, Admin e Servidor.');
      return;
    }
    const olt = olts.find((o) => o.id === oltId);
    if (!olt || items.length === 0) return;
    setPendingConfirm({
      title: `Remover ${items.length} ONUs em Lote — ${olt.name}`,
      description: `Confirma o desprovisionamento em lote das ${items.length} ONUs selecionadas?`,
      commands: [
        'conf t',
        ...items.slice(0, 8).map((i) => `interface ${i.iface} -> no onu ${i.serial}`),
        ...(items.length > 8 ? [`... (+${items.length - 8} ONUs)`] : []),
        'end',
        'copy running-config startup-config'
      ],
      onConfirm: async () => {
        await api.batchRemoveOnus(oltId, { items, saveConfig: true });
        const ifaces = Array.from(new Set(items.map((i) => i.iface)));
        for (const p of ifaces) {
          await api.collectPonPort(oltId, p);
        }
      }
    });
  };

  const requestSaveStartup = (oltId: string) => {
    const olt = olts.find((o) => o.id === oltId);
    if (!olt) return;
    setPendingConfirm({
      title: `Salvar Configuração na Flash — ${olt.name}`,
      description: 'Deseja gravar a running-config atual na startup-config da OLT?',
      commands: ['copy running-config startup-config'],
      onConfirm: async () => {
        await api.saveStartupConfig(oltId);
      }
    });
  };

  const requestBatchExec = (
    oltId: string,
    title: string,
    description: string,
    commands: string[],
    opts?: { riskLevel?: 'safe' | 'moderate' | 'high'; autoBackupDefault?: boolean; allowPortBounce?: boolean }
  ) => {
    const inferredHigh =
      opts?.riskLevel === 'high' ||
      commands.filter((c) => /^\s*no\s+onu\b/i.test(c)).length >= 2 ||
      (commands.filter((c) => /^\s*interface\s+gpon/i.test(c)).length >= 2 && commands.some((c) => /\bonu\b/i.test(c)));
    const level: 'safe' | 'moderate' | 'high' = opts?.riskLevel || (inferredHigh ? 'high' : 'moderate');
    setConfirmTypedText('');
    setConfirmAutoBackup(Boolean(opts?.autoBackupDefault ?? (level === 'high')));
    setPendingConfirm({
      title,
      description,
      commands,
      riskLevel: level,
      requireTypedConfirm: level === 'high',
      autoBackupDefault: Boolean(opts?.autoBackupDefault ?? (level === 'high')),
      warningBanner:
        level === 'high'
          ? 'ALTO RISCO OPERACIONAL: esta ação afeta múltiplas ONUs ou portas PON. Revise os comandos e gere backup prévio antes de prosseguir.'
          : undefined,
      onConfirm: async (confirmOpts) => {
        await api.batchExec(oltId, {
          commands,
          label: title,
          confirmedRisk: level === 'high',
          autoBackupBefore: Boolean(confirmOpts?.autoBackupBefore),
          allowPortBounce: Boolean(opts?.allowPortBounce)
        });
        await api.collectSummary(oltId);
      }
    });
  };

  const requestOnuScript = (payload: {
    host: string;
    username: string;
    password: string;
    commands: string[];
    title: string;
    allowOnuReload?: boolean;
  }) => {
    setPendingConfirm({
      title: payload.title,
      description: `Confirma o envio do script CLI via SSH para a ONU roteada ${payload.host}?`,
      warningBanner: payload.allowOnuReload
        ? 'Atenção: este script enviará "reload" + "y" exclusivamente para a ONU (não afeta a OLT). A conexão SSH com a ONU será encerrada durante a reinicialização.'
        : undefined,
      commands: payload.commands,
      onConfirm: async () => {
        await api.execOnuScript(payload);
      }
    });
  };

  const requestEnableOnu = (oltId: string, iface: string, serial: string, onDone?: () => void) => {
    const olt = olts.find((o) => o.id === oltId);
    if (!olt) return;
    setPendingConfirm({
      title: `Reabilitar ONU (LOS Fixa / Blacklist) — ${olt.name} (${iface})`,
      description: `Envia o comando de reabilitação da ONU ${serial} na porta ${iface} (recomendado quando está em Disable Serial / Blacklist).`,
      commands: [`gpon enable-onu serial ${serial} interface ${iface}`],
      onConfirm: async () => {
        await api.enableOnu(oltId, { iface, serial });
        await api.collectSummary(oltId).catch(() => {});
        await api.collectPonPort(oltId, iface).catch(() => {});
        if (onDone) onDone();
      }
    });
  };

  const requestUpdateOnuStatus = async (oltId: string, serial: string, iface?: string, onDone?: () => void) => {
    try {
      await api.updateOnuStatus(oltId, { serial });
      if (iface) await api.collectPonPort(oltId, iface).catch(() => {});
      if (onDone) onDone();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const requestRemoveDuplicatesAll = (
    serial: string,
    keepOltId?: string,
    keepIface?: string,
    onDone?: () => void
  ) => {
    const keepOlt = keepOltId ? olts.find((o) => o.id === keepOltId) : undefined;
    setPendingConfirm({
      title: `Remover Duplicatas em Todas as OLTs — ${serial}`,
      description: keepOlt
        ? `Manter cadastro principal em ${keepOlt.name} (${keepIface || 'PON atual'}) e remover (#74 no onu) as ocorrências duplicadas de ${serial} em todas as demais OLTs/PONs.`
        : `Remover (#74 no onu) as ocorrências duplicadas de ${serial} nas outras OLTs/PONs (preservando a ONU ativa).`,
      commands: [
        `Para cada OLT/PON duplicada (exceto ${keepOlt ? `${keepOlt.name} ${keepIface || ''}` : 'OLT ativa'}):`,
        'conf t -> interface <gponX/Y> -> no onu ' + serial + ' -> end -> copy running-config startup-config'
      ],
      onConfirm: async () => {
        await api.removeOnuDuplicatesAll(serial, { keepOltId, keepIface, saveConfig: true });
        if (onDone) onDone();
      }
    });
  };

  const requestDeduplicateAllActive = async (oltIdFilter?: string) => {
    if (!isNocOrAdmin) {
      showClusterToast('Desduplicação em massa restrita aos perfis NOC, Admin e Servidor.');
      return;
    }
    try {
      const dry = await api.deduplicateAllActive({ dryRun: true, oltIdFilter: oltIdFilter || '' });
      const plan = dry.plan || [];
      if (plan.length === 0) {
        showClusterToast(
          dry.skippedCount
            ? `Nenhuma duplicata inequívoca encontrada (${dry.skippedCount} ambígua(s) preservadas).`
            : 'Nenhuma ONU duplicada com exatamente 1 ocorrência ativa para limpar.'
        );
        return;
      }
      setConfirmTypedText('');
      setConfirmAutoBackup(true);
      setPendingConfirm({
        title: `Desduplicar Todas (${plan.length} seriais / ${dry.totalRemovals || 0} remoções)`,
        description: `Remove automaticamente cópias INACTIVE/INVALID em outras OLTs/PONs preservando exatamente a ocorrência ATIVA de cada cliente.${
          dry.skippedCount ? ` (${dry.skippedCount} caso(s) ambíguos serão pulados com segurança.)` : ''
        }`,
        riskLevel: plan.length >= 2 ? 'high' : 'moderate',
        requireTypedConfirm: plan.length >= 2,
        autoBackupDefault: true,
        commands: [
          ...plan.slice(0, 8).map(
            (p: any) =>
              `Manter ${p.keep?.oltName} ${p.keep?.iface} (${p.serial}) -> remover de ${(p.removeTargets || [])
                .map((r: any) => `${r.oltName} ${r.iface}`)
                .join(', ')}`
          ),
          ...(plan.length > 8 ? [`... (+${plan.length - 8} seriais)`] : []),
          'copy running-config startup-config (1x por OLT afetada)'
        ],
        onConfirm: async () => {
          const res = await api.deduplicateAllActive({ dryRun: false, saveConfig: true, oltIdFilter: oltIdFilter || '' });
          showClusterToast(
            `Desduplicação concluída: ${res.removedCount || 0} removida(s), ${res.skippedCount || 0} pulada(s).`
          );
        }
      });
    } catch (err) {
      showClusterToast(err instanceof Error ? err.message : 'Erro ao simular desduplicação em massa.');
    }
  };

  const requestClearBlacklistAll = (serial: string, onDone?: () => void) => {
    setPendingConfirm({
      title: `Remover da Blacklist em Todas as OLTs — ${serial}`,
      description: `Envia "gpon enable-onu serial ${serial} interface <porta>" em todas as OLTs onde o serial estiver listado na Blacklist.`,
      commands: [`gpon enable-onu serial ${serial} interface <gponX/Y> (em todas as OLTs com registro na blacklist)`],
      onConfirm: async () => {
        await api.clearOnuBlacklistAll(serial);
        if (onDone) onDone();
      }
    });
  };

  const requestClearBlacklistBatch = (
    items: { oltId: string; iface: string; serial: string }[],
    onDone?: () => void
  ) => {
    if (!items || items.length === 0) return;
    setPendingConfirm({
      title: `Remover ${items.length} ONU(s) da Blacklist`,
      description: `Confirma o envio de "gpon enable-onu" em lote para ${items.length} registro(s) de Blacklist?`,
      commands: [
        ...items.slice(0, 8).map((it) => {
          const oltName = olts.find((o) => o.id === it.oltId)?.name || it.oltId;
          return `[${oltName}] gpon enable-onu serial ${it.serial} interface ${it.iface}`;
        }),
        ...(items.length > 8 ? [`... (+${items.length - 8} ONUs)`] : [])
      ],
      onConfirm: async () => {
        await api.clearBlacklistBatch(items);
        if (onDone) onDone();
      }
    });
  };

  const requestMoveAndProvision = (payload: {
    oldOltId: string;
    oldOltName: string;
    oldIface: string;
    oldSerial: string;
    newProvision: {
      oltId: string;
      iface: string;
      serial: string;
      model?: string;
      alias: string;
      flowProfile: string;
      vlanProfile: string;
      uniPort: string;
      ethernetProfile: string;
      mgmtIp: string;
      mgmtMask: string;
      mgmtGw: string;
      saveConfig: boolean;
      commands: string[];
    };
  }) => {
    const oldOlt = olts.find((o) => o.id === payload.oldOltId);
    const newOlt = olts.find((o) => o.id === payload.newProvision.oltId);
    setOnuActionReq(null);
    setPendingConfirm({
      title: `Mover e Provisionar ONU ${payload.newProvision.serial}`,
      description: `Passo 1: remover (#74 no onu) em ${payload.oldOltName || oldOlt?.name || payload.oldOltId} (${payload.oldIface}). Passo 2: provisionar em ${newOlt?.name || payload.newProvision.oltId} (${payload.newProvision.iface}).`,
      warningBanner:
        'Fluxo anti-duplicidade: evita "DUPLICATED SERIAL" / Blacklist removendo primeiro a ocorrência antiga e provisionando imediatamente na nova PON.',
      commands: [
        `[Passo 1 — ${payload.oldOltName || oldOlt?.name || payload.oldOltId}] conf t`,
        `[Passo 1] interface ${payload.oldIface}`,
        `[Passo 1] no onu ${payload.oldSerial}`,
        '[Passo 1] end -> copy running-config startup-config',
        ...payload.newProvision.commands.map(
          (c) => `[Passo 2 — ${newOlt?.name || payload.newProvision.oltId}] ${c}`
        )
      ],
      onConfirm: async () => {
        const remRes = await api.removeOnu(payload.oldOltId, {
          iface: payload.oldIface,
          serial: payload.oldSerial,
          saveConfig: true
        });
        if (remRes && remRes.ok === false) {
          throw new Error(remRes.reason || 'A OLT rejeitou a remoção da ONU anterior.');
        }
        await api.collectPonPort(payload.oldOltId, payload.oldIface).catch(() => {});
        const provRes = await api.provisionOnu(payload.newProvision.oltId, {
          iface: payload.newProvision.iface,
          serial: payload.newProvision.serial,
          alias: payload.newProvision.alias,
          flowProfile: payload.newProvision.flowProfile,
          vlanProfile: payload.newProvision.vlanProfile,
          uniPort: payload.newProvision.uniPort,
          ethernetProfile: payload.newProvision.ethernetProfile,
          mgmtIp: payload.newProvision.mgmtIp,
          mgmtMask: payload.newProvision.mgmtMask,
          mgmtGw: payload.newProvision.mgmtGw,
          isEdit: false,
          saveConfig: payload.newProvision.saveConfig
        });
        if (provRes && provRes.ok === false) {
          throw new Error(provRes.reason || 'A OLT rejeitou o provisionamento da ONU.');
        }
        await api.collectPonPort(payload.newProvision.oltId, payload.newProvision.iface);
        void startPostProvisionVerify(
          payload.newProvision.oltId,
          payload.newProvision.iface,
          payload.newProvision.serial,
          { mgmtIp: payload.newProvision.mgmtIp, model: payload.newProvision.model }
        );
      }
    });
  };

  const handleSync = async () => {
    setIsSyncing(true);
    try {
      await api.syncMRemote();
    } finally {
      setTimeout(() => setIsSyncing(false), 500);
    }
  };

  const handleCollectSummary = useCallback(
    async (oltId: string) => {
      try {
        const res = await api.collectSummary(oltId);
        if (res && res.ok === false && res.reason) {
          showClusterToast(`Falha na coleta da OLT: ${res.reason}`);
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showClusterToast(`Falha ao ler OLT: ${msg}`);
        throw err;
      }
    },
    [showClusterToast]
  );

  const handleCollectPonPort = useCallback(
    async (oltId: string, iface: string) => {
      try {
        const res = await api.collectPonPort(oltId, iface);
        if (res && res.ok === false && res.reason) {
          showClusterToast(`Falha ao ler porta ${iface}: ${res.reason}`);
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showClusterToast(`Falha ao ler porta ${iface}: ${msg}`);
        throw err;
      }
    },
    [showClusterToast]
  );

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUnlockBusy(true);
    setUnlockErr(null);
    try {
      await api.unlockMaster(masterPwd);
      setMasterPwd('');
      setUnlockOpen(false);
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : 'Erro ao desbloquear');
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleAddOltSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddErr(null);
    try {
      const res = await api.addOlt({
        name: newOlt.name,
        host: newOlt.host,
        port: Number(newOlt.port) || 22,
        username: newOlt.username,
        password: newOlt.password,
        notes: newOlt.notes
      });
      setNewOlt({ name: '', host: '', port: '22', username: '', password: '', notes: '' });
      setAddOltOpen(false);
      setSelectedOltId(res.id);
    } catch (err) {
      setAddErr(err instanceof Error ? err.message : 'Erro ao adicionar OLT');
    }
  };

  const activeIncidentsByOlt = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const inc of outageRadar?.incidents || []) {
      if (inc.oltId) counts[inc.oltId] = (counts[inc.oltId] || 0) + 1;
    }
    return counts;
  }, [outageRadar?.incidents]);

  if (loading) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center gap-4" style={{ backgroundColor: 'var(--pnm-bg-canvas)', color: 'var(--pnm-text-secondary)' }}>
        <ParksBrandLogo size="lg" showWordmark />
        <div className="flex items-center gap-2">
          <div className="w-4 h-4 border-2 border-[var(--pnm-accent)] border-t-transparent rounded-full animate-spin" />
          <p className="text-xs tracking-wider uppercase font-mono">Iniciando ParksNM...</p>
        </div>
      </div>
    );
  }

  const cityName = config?.cityName || 'Rede Unificada';
  const inspectOltObj = olts.find((o) => o.id === inspectState.oltId);
  const inspectOltName = inspectOltObj ? formatOltLabel(inspectOltObj) : 'OLT';
  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];

  const tabIcon = (kind: WorkspaceTabKind) => {
    if (kind === 'topology') return <Network className="w-3 h-3 text-zinc-400" />;
    if (kind === 'global-query') return <Search className="w-3 h-3 text-zinc-400" />;
    if (kind === 'global-unauth' || kind === 'olt-unauth') return <Plus className="w-3 h-3 text-sky-400" />;
    if (kind === 'global-blacklist') return <Ban className="w-3 h-3 text-amber-400" />;
    if (kind === 'global-anomalies') return <AlertTriangle className="w-3 h-3 text-rose-400" />;
    if (kind === 'olt-shelf') return <Server className="w-3 h-3 text-zinc-300" />;
    if (kind === 'olt-onus') return <Radio className="w-3 h-3 text-emerald-400" />;
    if (kind === 'olt-profiles') return <Layers className="w-3 h-3 text-zinc-400" />;
    if (kind === 'olt-traffic' || kind === 'olt-history' || kind === 'performance') return <Activity className="w-3 h-3 text-zinc-400" />;
    if (kind === 'audit-logs') return <FileText className="w-3 h-3 text-[#e07a3f]" />;
    if (kind === 'cluster-nodes') return <Server className="w-3 h-3 text-emerald-400" />;
    if (kind === 'telemetry') return <Activity className="w-3 h-3 text-amber-400" />;
    if (kind === 'operations') return <AlertTriangle className="w-3 h-3 text-amber-400" />;
    if (kind === 'ssh') return <Terminal className="w-3 h-3 text-zinc-400" />;
    return <Settings className="w-3 h-3 text-zinc-400" />;
  };

  const renderActiveWorkspaceTab = () => {
    if (activeTab.kind === 'topology') {
      return (
        <TopologyCanvas
          cityName={cityName}
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          positions={topologyPositions}
          onSavePositions={handleSaveTopologyPositions}
          onInspect={handleInspectTarget}
          onOpenTab={openWorkspaceTab}
          onCollectSummary={handleCollectSummary}
          onPingOlt={(id) => api.pingOlt(id)}
          onRequestSaveStartup={requestSaveStartup}
          onOpenSsh={(id) => handleOpenSsh(id)}
          isBackupMode={isBackupMode}
          activeIncidentsByOlt={activeIncidentsByOlt}
        />
      );
    }

    if (activeTab.kind === 'olt-shelf') {
      const targetOlt = olts.find((o) => o.id === activeTab.oltId) || olts.find((o) => o.id === selectedOltId) || olts[0];
      if (!targetOlt) return null;
      return (
        <OltFaceplate
          olt={targetOlt}
          state={snapshot.states[targetOlt.id]}
          onInspect={handleInspectTarget}
          onOpenTab={openWorkspaceTab}
          onCollectSummary={handleCollectSummary}
          onCollectPonPort={handleCollectPonPort}
          onProvisionOnu={(oltId, iface) => setOnuActionReq({ mode: 'provision', oltId, iface, serial: '' })}
          onRequestSaveStartup={requestSaveStartup}
          onBackupConfig={async (id) => {
            await api.backupRunningConfig(id);
          }}
          onOpenSsh={(id) => handleOpenSsh(id)}
        />
      );
    }

    if (activeTab.kind === 'olt-history') {
      const targetOlt = olts.find((o) => o.id === activeTab.oltId) || olts.find((o) => o.id === selectedOltId) || olts[0];
      if (!targetOlt) return null;
      return (
        <OltHistoryView
          olt={targetOlt}
          onBackToShelf={() => openWorkspaceTab('olt-shelf', { oltId: targetOlt.id })}
          onInspectOnu={(oid, ser, ifc) =>
            void inspectOnuWithOptions(oid, ser, ifc, { initialTab: 'history' })
          }
        />
      );
    }

    if (
      activeTab.kind === 'olt-onus' ||
      activeTab.kind === 'olt-unauth' ||
      activeTab.kind === 'olt-profiles' ||
      activeTab.kind === 'olt-traffic'
    ) {
      const targetOltId = activeTab.oltId || selectedOltId || olts[0]?.id || null;
      const subMap: Record<string, NeSubTab> = {
        'olt-onus': 'onus',
        'olt-unauth': 'unconfigured',
        'olt-profiles': 'profiles',
        'olt-traffic': 'traffic'
      };
      return (
        <NeManagerView
          olts={olts}
          states={snapshot.states}
          openOltIds={targetOltId ? [targetOltId] : []}
          activeOltId={targetOltId}
          subTab={subMap[activeTab.kind] || 'onus'}
          selectedIface={activeTab.iface || 'ALL'}
          highlightSerial={activeTab.highlightSerial || null}
          unconfiguredLastAt={snapshot.progressiveSync?.unconfiguredLastAt}
          standby={Boolean(localStandby || snapshot.standby)}
          pollingProfile={serverInfo?.pollingProfile}
          presets={config?.presets}
          hideOltTabStrip
          onClearHighlight={() => {
            setTabs((prev) =>
              prev.map((t) => (t.id === activeTab.id ? { ...t, highlightSerial: null } : t))
            );
          }}
          onSelectOltTab={(id) => openWorkspaceTab(activeTab.kind, { oltId: id })}
          onCloseOltTab={() => closeWorkspaceTab(activeTab.id)}
          onChangeSubTab={(sub) => {
            if (!targetOltId) return;
            openOltInNeManager(targetOltId, sub, activeTab.iface);
          }}
          onSelectIface={(iface) => {
            setTabs((prev) =>
              prev.map((t) =>
                t.id === activeTab.id
                  ? {
                      ...t,
                      iface,
                      highlightSerial: null,
                      title: `${(() => {
                        const found = olts.find((o) => o.id === targetOltId);
                        return found ? getOltAlias(found) : 'OLT';
                      })()} • ONUs${iface !== 'ALL' ? ` (${iface})` : ''}`
                    }
                  : t
              )
            );
            if (targetOltId && iface !== 'ALL') {
              handleInspectTarget({ kind: 'pon', oltId: targetOltId, iface });
            }
          }}
          onCollectSummary={handleCollectSummary}
          onCollectPonPort={handleCollectPonPort}
          onInspectOnu={handleInspectOnu}
          onOpenOnuAction={setOnuActionReq}
          onRequestRemoveOnu={requestRemoveOnu}
          onRequestBatchRemove={requestBatchRemove}
          onRequestEnableOnu={(oltId, iface, serial) => requestEnableOnu(oltId, iface, serial)}
          onRequestClearBlacklistBatch={(items) => requestClearBlacklistBatch(items)}
          onRequestSaveStartup={requestSaveStartup}
          onBackupConfig={async (id) => {
            await api.backupRunningConfig(id);
          }}
          onOpenSsh={(id) => handleOpenSsh(id)}
        />
      );
    }

    if (
      activeTab.kind === 'global-query' ||
      activeTab.kind === 'global-unauth' ||
      activeTab.kind === 'global-blacklist' ||
      activeTab.kind === 'global-anomalies'
    ) {
      const forced =
        activeTab.kind === 'global-query'
          ? 'query'
          : activeTab.kind === 'global-unauth'
          ? 'unconfigured'
          : activeTab.kind === 'global-blacklist'
          ? 'blacklist'
          : 'anomalies';
      return (
        <CityView
          cityName={cityName}
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          forcedSubTab={forced}
          initialOpticalBand={activeTab.opticalBand || 'ALL'}
          unconfiguredLastAt={snapshot.progressiveSync?.unconfiguredLastAt}
          standby={Boolean(localStandby || snapshot.standby)}
          isBackupMode={isBackupMode}
          presets={config?.presets}
          hideHeaderTabs
          onSelectOlt={(id) => handleInspectTarget({ kind: 'olt', oltId: id })}
          onOpenNe={(id, sub) => openOltInNeManager(id, sub || 'shelf')}
          onOpenPonInNe={(id, iface, serial) => openOltInNeManager(id, 'onus', iface, serial)}
          onOpenSsh={(id) => handleOpenSsh(id)}
          onCollectSummary={handleCollectSummary}
          onPingOlt={(id) => api.pingOlt(id)}
          onProvisionUnconfigured={(oltId, iface, serial, model) =>
            setOnuActionReq({ mode: 'provision', oltId, iface, serial, model })
          }
          onInspectOnu={handleInspectOnu}
          onOpenOnuAction={setOnuActionReq}
          onRequestRemoveOnu={requestRemoveOnu}
          onRequestBatchRemove={requestBatchRemove}
          onRequestEnableOnu={(oltId, iface, serial) => requestEnableOnu(oltId, iface, serial)}
          onRequestRemoveDuplicatesAll={(serial, keepOltId, keepIface) =>
            requestRemoveDuplicatesAll(serial, keepOltId, keepIface)
          }
          onRequestDeduplicateAllActive={(oltIdFilter) => void requestDeduplicateAllActive(oltIdFilter)}
          onRequestClearBlacklistAll={(serial) => requestClearBlacklistAll(serial)}
          onRequestClearBlacklistBatch={(items) => requestClearBlacklistBatch(items)}
          onRequestResolveLosFixa={(s) => setLosFixaSerial(s)}
          onOpenOnuScripts={handleOpenOnuScripts}
        />
      );
    }

    if (activeTab.kind === 'performance') {
      return (
        <PerformanceView
          olts={olts}
          states={snapshot.states}
          downtimeEvents={snapshot.downtimeEvents}
          selectedOltId={selectedOltId}
          onSelectOlt={(id) => handleInspectTarget({ kind: 'olt', oltId: id })}
        />
      );
    }

    if (activeTab.kind === 'global-macs') {
      return (
        <MacTableView
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          onLocateOnu={(oltId, iface, serial) => openOltInNeManager(oltId, 'onus', iface, serial)}
          onInspectOnu={handleInspectOnu}
          onCollectPonPort={handleCollectPonPort}
        />
      );
    }

    if (activeTab.kind === 'optical-analysis') {
      return (
        <OpticalPowerView
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          onLocateOnu={(oltId, iface, serial) => openOltInNeManager(oltId, 'onus', iface, serial)}
          onInspectOnu={handleInspectOnu}
          onCollectPonPort={handleCollectPonPort}
        />
      );
    }

    if (activeTab.kind === 'advanced-tools') {
      return (
        <AdvancedToolsView
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          initialSubTool={activeTab.subTool}
          onRequestBatchExec={requestBatchExec}
          onBackupConfig={async (id) => {
            await api.backupRunningConfig(id);
          }}
        />
      );
    }

    if (activeTab.kind === 'auto-inspection' || activeTab.kind === 'network-tools') {
      return (
        <AutoInspectionView
          mode={activeTab.kind === 'auto-inspection' ? 'inspection' : 'network-tools'}
          olts={olts}
          states={snapshot.states}
          selectedOltId={selectedOltId}
          onRefreshProgressive={() => {
            if (isBackupMode) {
              showClusterToast('Modo Backup ativo: abra 1 OLT ou 1 porta PON por vez para consultar sob demanda.');
              return Promise.resolve();
            }
            return api.refreshProgressive();
          }}
          onRequestOnuScript={requestOnuScript}
        />
      );
    }

    if (activeTab.kind === 'ssh') {
      return (
        <SshTerminalView
          olts={olts}
          sshHosts={config?.sshHosts}
          tabs={sshTabs}
          activeTabId={activeSshTabId}
          macros={macros}
          onSelectTab={setActiveSshTabId}
          onOpenTab={(oltId) => {
            const tabId = `ssh-${oltId}-${Date.now()}`;
            setSshTabs((prev) => [...prev, { tabId, oltId, nonce: 1 }]);
            setActiveSshTabId(tabId);
          }}
          onOpenCustomTab={(spec) => {
            const tabId = `ssh-custom-${Date.now()}`;
            setSshTabs((prev) => [
              ...prev,
              {
                tabId,
                host: spec.host,
                port: spec.port,
                title: spec.title,
                user: spec.user,
                pass: spec.pass,
                sshHostId: spec.sshHostId,
                nonce: 1
              }
            ]);
            setActiveSshTabId(tabId);
          }}
          onSaveSshHost={async (payload) => {
            await api.addSshHost(payload);
            await loadBootstrap();
          }}
          onDeleteSshHost={async (id) => {
            await api.deleteSshHost(id);
            await loadBootstrap();
          }}
          onCloseTab={(tabId) => {
            setSshTabs((prev) => {
              const next = prev.filter((t) => t.tabId !== tabId);
              if (activeSshTabId === tabId) setActiveSshTabId(next[next.length - 1]?.tabId || null);
              return next;
            });
          }}
          onReconnectTab={(tabId) => {
            setSshTabs((prev) => prev.map((t) => (t.tabId === tabId ? { ...t, nonce: t.nonce + 1 } : t)));
          }}
        />
      );
    }

    if (activeTab.kind === 'audit-logs') {
      return <AuditLogView olts={olts} liveEntry={latestAuditEntry} liveEntries={liveAuditBuffer} />;
    }

    if (activeTab.kind === 'cluster-nodes') {
      return (
        <ClusterNodesView
          serverInfo={serverInfo}
          serverHealth={serverHealth}
          currentOperator={operator}
          clientMode={clientMode}
          initialSubTab={activeTab.clusterSubTab}
          initialUserFilter={activeTab.userFilter}
        />
      );
    }

    if (activeTab.kind === 'telemetry') {
      return <TelemetryView />;
    }

    if (activeTab.kind === 'operations') {
      return (
        <OperationsCenterView
          olts={olts}
          operator={operator}
          isClientRole={!isNocOrAdmin && isClientRole}
          initialSubTab={activeTab.operationsSubTab}
          onInspectOnu={(oltId, iface, ser) => void inspectOnuWithOptions(oltId, ser, iface)}
        />
      );
    }

    if (activeTab.kind === 'settings' && config) {
      return (
        <SettingsView
          config={config}
          olts={olts}
          serverInfo={serverInfo}
          currentTheme={theme}
          isClientRole={!isAdminUser && isClientRole}
          isAdminUser={isAdminUser}
          isNocOrAdmin={isNocOrAdmin}
          operator={operator}
          onSelectTheme={handleSelectTheme}
          onOpenFirstBoot={() => setFirstBootOpen(true)}
          onImportOlts={async (items) => {
            await api.importOlts(items);
            await loadBootstrap();
          }}
          onSaveConfig={async (patch) => {
            await api.saveConfig(patch);
            if (patch.cluster) {
              try {
                await window.pywebview?.api?.save_cluster_settings?.(patch.cluster as Record<string, string>);
              } catch {}
            }
            await loadBootstrap();
          }}
          onSaveOverride={async (oltId, payload) => {
            await api.saveOverride(oltId, payload);
            await loadBootstrap();
          }}
          onDeleteOlt={async (id) => {
            await api.deleteOlt(id);
          }}
          onPresetsChanged={loadBootstrap}
          onDirtyChange={setSettingsDirty}
        />
      );
    }

    return null;
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-black text-zinc-100 overflow-hidden">
      <MenuBar
        olts={olts}
        states={snapshot.states}
        selectedOltId={selectedOltId}
        progressiveSync={snapshot.progressiveSync}
        meta={meta}
        serverInfo={serverInfo}
        clientMode={clientMode}
        theme={theme}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        inspectorOpen={inspectorOpen}
        isSyncing={isSyncing}
        unconfCount={globalCounts.unconf}
        blacklistCount={globalCounts.blacklist}
        anomalyCount={globalCounts.anomalies}
        confirmedOutagesCount={outageRadar?.confirmedCount ?? 0}
        possibleOutagesCount={outageRadar?.possibleCount ?? 0}
        voalleConnected={Boolean(voalleStatus?.session?.authenticated)}
        voalleCacheEntries={voalleStatus?.cache?.totalEntries ?? 0}
        onOpenMassOutageDrawer={() => {
          setMassDrawerOpen(true);
          void refreshOutageRadarAndVoalle();
        }}
        onOpenVoalleModal={HAS_VOALLE_SYNC && serverInfo?.integrations?.voalleSync !== false ? () => setVoalleModalOpen(true) : undefined}
        onOpenTab={(kind, opts) => openWorkspaceTab(kind, opts)}
        onOpenProvisionModal={() => {
          const targetId = selectedOltId || olts[0]?.id;
          if (targetId) setOnuActionReq({ mode: 'provision', oltId: targetId, iface: 'gpon1/1', serial: '' });
        }}
        onSaveStartup={requestSaveStartup}
        onBackupConfig={async (id) => {
          await api.backupRunningConfig(id);
        }}
        onPingAll={() => {
          if (isBackupMode) {
            showClusterToast('Modo Backup ativo: clique com o botão direito na OLT desejada para Ping individual.');
            return;
          }
          void api.pingAll();
        }}
        onSync={handleSync}
        onToggleProgressive={() => {
          if (isBackupMode) {
            showClusterToast('Modo Backup ativo: varredura global desativada. Abra 1 OLT ou 1 porta PON por vez.');
            return;
          }
          void api.toggleProgressive();
        }}
        onRefreshProgressive={() => {
          if (isBackupMode) {
            showClusterToast('Modo Backup ativo: clique diretamente na OLT ou porta PON desejada para consultar sob demanda.');
            return;
          }
          void api.refreshProgressive();
        }}
        onOpenUnlock={() => {
          setUnlockErr(null);
          setUnlockOpen(true);
        }}
        onOpenFirstBoot={() => setFirstBootOpen(true)}
        onOpenAddOlt={() => {
          setAddErr(null);
          setAddOltOpen(true);
        }}
        onOpenCtrlF={() => setCtrlFOpen(true)}
        onOpenSsh={handleOpenSsh}
        onToggleInspector={handleToggleInspector}
        onSelectTheme={handleSelectTheme}
        onEnterStandby={isAdminServingLan ? undefined : () => void handleEnterStandby('Manual')}
        onRetryUpstream={() => void handleRetryUpstream()}
        onOpenServerSwitch={() => void openServerSwitchModal()}
        onOpenDownloadsPortal={() => {
          if (window.pywebview?.api?.open_downloads_portal) {
            void window.pywebview.api.open_downloads_portal();
          } else {
            window.open('/downloads', '_blank');
          }
        }}
        onCheckUpdates={
          window.pywebview?.api?.check_for_updates
            ? async () => {
                const st = await window.pywebview?.api?.check_for_updates?.('');
                if (st) setUpdateState(st);
                if (st?.status === 'up_to_date') {
                  showClusterToast(`ParksNM atualizado (v${st.currentVersion}).`);
                } else if (st?.status === 'idle') {
                  showClusterToast('Nenhum repositório de updates acessível agora.');
                }
              }
            : undefined
        }
        operator={operator}
        onLogoutOperator={async () => {
          suppressAutoLoginRef.current = true;
          try {
            await window.pywebview?.api?.clear_local_operator?.();
          } catch {}
          await api.authLogout();
          setSshTabs([]);
          setActiveSshTabId(null);
          setLocalStandby(false);
          setOperator(null);
          setAuthRequired(true);
          try {
            wsRef.current?.close();
          } catch {}
        }}
      />

      <UpdateOverlay
        updateState={updateState}
        localAppVersion={localAppVersion}
        serverInfo={serverInfo}
        onApplyNow={async (repoPassword) => {
          setUpdateState((prev) =>
            prev
              ? { ...prev, status: 'downloading', progressPct: 0, error: '' }
              : prev
          );
          await window.pywebview?.api?.apply_update_now?.(repoPassword || '');
          const pollOnce = async () => {
            const st = await window.pywebview?.api?.get_update_status?.().catch(() => null);
            if (st?.status) setUpdateState(st);
          };
          window.setTimeout(() => void pollOnce(), 200);
          window.setTimeout(() => void pollOnce(), 700);
          window.setTimeout(() => void pollOnce(), 1500);
        }}
        onRetryCheck={async () => {
          const st = await window.pywebview?.api?.check_for_updates?.('');
          if (st) setUpdateState(st);
        }}
        onDismissError={() =>
          setUpdateState((prev) => (prev ? { ...prev, status: 'idle', error: undefined } : null))
        }
        onOpenPortal={() => {
          if (window.pywebview?.api?.open_downloads_portal) {
            void window.pywebview.api.open_downloads_portal();
          } else {
            window.open('/downloads', '_blank');
          }
        }}
      />

      {isBackupMode && (
        <div
          style={{
            backgroundColor: 'var(--pnm-warn-soft)',
            borderColor: 'var(--pnm-warn-border)',
            color: 'var(--pnm-warn)'
          }}
          className="px-3 py-1 border-b text-xs flex items-center justify-between gap-3 flex-wrap shrink-0"
        >
          <span>
            <strong>Modo Backup (Sob Demanda)</strong> — Servidor e Admin offline. Consultas diretas apenas na OLT/porta aberta (1 por vez).
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void openServerSwitchModal()}
              className="pnm-btn px-2.5 py-0.5 text-[11px] font-medium"
            >
              Definir IP do Servidor
            </button>
            <button
              type="button"
              onClick={() => void handleRetryUpstream()}
              className="pnm-btn px-2.5 py-0.5 text-[11px] font-medium"
            >
              Tentar Servidor
            </button>
          </div>
        </div>
      )}

      {upstreamBanner && (
        <div
          style={{
            backgroundColor: 'var(--pnm-ok-soft)',
            borderColor: 'var(--pnm-ok-border)',
            color: 'var(--pnm-ok)'
          }}
          className="px-3 py-1 border-b text-xs flex items-center justify-between gap-3 shrink-0"
        >
          <span>
            <strong>{upstreamBanner.label}</strong> voltou online.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void reconnectToUrl(upstreamBanner.url)}
              className="pnm-btn-primary px-2.5 py-0.5 text-[11px]"
            >
              Reconectar agora
            </button>
            <button
              type="button"
              onClick={() => setUpstreamBanner(null)}
              className="text-[11px] opacity-80 hover:opacity-100 px-1.5"
            >
              Dispensar
            </button>
          </div>
        </div>
      )}

      {clusterToast && (
        <div
          style={{
            backgroundColor: 'var(--pnm-good-soft)',
            borderColor: 'var(--pnm-good-border)',
            color: 'var(--pnm-text-primary)'
          }}
          className="px-3 py-1 border-b text-xs flex items-center justify-between gap-3 shrink-0"
        >
          <span>{clusterToast}</span>
          <button
            type="button"
            onClick={() => setClusterToast(null)}
            className="text-[11px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
          >
            Fechar
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          style={{
            backgroundColor: 'var(--pnm-critical-soft)',
            borderColor: 'var(--pnm-critical-border)',
            color: 'var(--pnm-critical)'
          }}
          className="px-3 py-1 border-b text-xs flex items-center justify-between gap-3 shrink-0"
        >
          <span>{errorBanner}</span>
          <button onClick={() => openWorkspaceTab('settings')} className="underline text-[var(--pnm-text-primary)]">
            Ajustar caminho
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {viewport.isHalfOrNarrow && sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-black/70"
            aria-hidden="true"
          />
        )}

        {sidebarOpen && (
          <ResourceTree
            cityName={cityName}
            olts={olts}
            states={snapshot.states}
            inspectorTarget={inspectorTarget}
            onInspect={handleInspectTarget}
            onOpenTab={(kind, opts) => openWorkspaceTab(kind, opts)}
            onCollectSummary={handleCollectSummary}
            onCollectPonPort={handleCollectPonPort}
            onProvisionOnu={(oltId, iface) => setOnuActionReq({ mode: 'provision', oltId, iface, serial: '' })}
            onRequestSaveStartup={requestSaveStartup}
            onOpenSsh={(id) => handleOpenSsh(id)}
            onOpenMassOutages={() => setMassDrawerOpen(true)}
            confirmedOutagesCount={outageRadar?.confirmedCount ?? 0}
            possibleOutagesCount={outageRadar?.possibleCount ?? 0}
            verifyingOutagesCount={outageRadar?.verifyingCount ?? 0}
            onPingOlt={(id) => api.pingOlt(id)}
            onPingAll={() => {
              if (isBackupMode) {
                showClusterToast('Modo Backup ativo: clique com o botão direito na OLT desejada para Ping individual.');
                return;
              }
              void api.pingAll();
            }}
            onRefreshProgressive={() => {
              if (isBackupMode) {
                showClusterToast('Modo Backup ativo: clique diretamente na OLT ou porta PON desejada para consultar sob demanda.');
                return;
              }
              void api.refreshProgressive();
            }}
            onOpenAddOlt={() => setAddOltOpen(true)}
            unconfCount={globalCounts.unconf}
            blacklistCount={globalCounts.blacklist}
            clusterNodesCount={serverInfo?.connectedNodesCount ?? serverInfo?.clientsCount ?? 0}
            canSeeCluster={isAdminUser || isNocOrAdmin || !isClientRole}
            isNocOrAdmin={isNocOrAdmin}
            isDrawer={viewport.isHalfOrNarrow}
            onCloseDrawer={() => setSidebarOpen(false)}
          />
        )}

        <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {/* ParksNM MDI Workspace Tab Strip */}
          <div
            style={{ height: 'var(--pnm-tabbar-h)' }}
            className="pnm-tabstrip px-2 pt-1 flex items-end justify-between gap-2 shrink-0 select-none"
          >
            <div className="flex items-end gap-1 overflow-x-auto pnm-no-scrollbar min-w-0">
              {tabs.map((t) => {
                const isActive = t.id === activeTab.id;
                return (
                  <div
                    key={t.id}
                    onClick={() => {
                      if (t.id === activeTab.id) return;
                      guardSettingsNavigation(() => {
                        setActiveTabId(t.id);
                        if (t.oltId) setSelectedOltId(t.oltId);
                      }, 'Há alterações não salvas em Configurações. Deseja sair da aba sem salvar?');
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1 && !t.pinned) closeWorkspaceTab(t.id);
                    }}
                    className={`group pnm-tab flex items-center gap-1.5 px-2.5 py-1 text-[11px] cursor-pointer border shrink-0 transition ${
                      isActive
                        ? 'pnm-tab-active font-medium'
                        : 'border-transparent text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)] hover:bg-[var(--pnm-bg-elevated)]'
                    }`}
                  >
                    {tabIcon(t.kind)}
                    <span className="max-w-[165px] truncate">{t.title}</span>
                    {t.kind === 'settings' && settingsDirty && (
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: 'var(--pnm-warn)' }}
                        title="Alterações pendentes"
                      />
                    )}
                    {!t.pinned && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeWorkspaceTab(t.id);
                        }}
                        className="opacity-60 group-hover:opacity-100 text-[var(--pnm-text-muted)] hover:text-[var(--pnm-critical)] ml-0.5 transition-opacity"
                        title="Fechar aba"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {tabs.length > 2 && (
              <button
                type="button"
                onClick={() => {
                  const willCloseDirtySettings = tabs.some(
                    (t) => !t.pinned && t.id !== activeTab.id && t.id === 'settings' && settingsDirty
                  );
                  const doCloseOthers = () =>
                    setTabs((prev) => prev.filter((t) => t.pinned || t.id === activeTab.id));
                  if (willCloseDirtySettings) {
                    setPendingTabDiscard({
                      message: 'A aba Configurações tem alterações não salvas. Deseja fechá-la e descartar?',
                      onConfirm: () => {
                        setPendingTabDiscard(null);
                        setSettingsDirty(false);
                        doCloseOthers();
                      }
                    });
                    return;
                  }
                  doCloseOthers();
                }}
                className="pnm-pill text-[10px] font-mono text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)] px-2 py-0.5 mb-0.5 rounded border border-transparent hover:border-[var(--pnm-border-default)] shrink-0 whitespace-nowrap"
              >
                Fechar Outras
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            <Suspense
              fallback={
                <div className="h-full flex items-center justify-center text-xs font-mono text-[var(--pnm-text-muted)]">
                  Carregando módulo...
                </div>
              }
            >
              {renderActiveWorkspaceTab()}
            </Suspense>
          </div>

          <StatusDrawer
            downtimeEvents={snapshot.downtimeEvents}
            taskLogs={snapshot.taskLogs}
            onSelectOlt={(id) => openOltInNeManager(id, 'shelf')}
            meta={meta}
            progressiveSync={snapshot.progressiveSync}
            standby={Boolean(localStandby || snapshot.standby)}
            onOpenUnlock={() => {
              setUnlockErr(null);
              setUnlockOpen(true);
            }}
            onEnterStandby={isAdminServingLan ? undefined : () => void handleEnterStandby('Manual')}
            onOpenAudit={() => openWorkspaceTab('audit-logs')}
            serverAccountConfigured={
              serverInfo?.serverAccountConfigured ??
              Boolean(config?.universalUsername && config?.hasUniversalPassword)
            }
            onOpenSettings={() => openWorkspaceTab('settings')}
            streamState={streamState}
          />
        </main>

        {viewport.isHalfOrNarrow && inspectorOpen && (
          <div
            onClick={() => setInspectorOpen(false)}
            className="fixed inset-0 z-40 bg-black/70"
            aria-hidden="true"
          />
        )}

        {inspectorOpen && (
          <Suspense fallback={null}>
            <InspectorPanel
              cityName={cityName}
              target={inspectorTarget}
              olts={olts}
              states={snapshot.states}
              progressiveSync={snapshot.progressiveSync}
              onClose={handleToggleInspector}
              onOpenTab={(kind, opts) => openWorkspaceTab(kind, opts)}
              onCollectSummary={handleCollectSummary}
              onCollectPonPort={handleCollectPonPort}
              onProvisionOnu={(oltId, iface) => setOnuActionReq({ mode: 'provision', oltId, iface, serial: '' })}
              onPingOlt={(id) => api.pingOlt(id)}
              onOpenSsh={(id) => handleOpenSsh(id)}
              isDrawer={viewport.isHalfOrNarrow}
            />
          </Suspense>
        )}
      </div>

      <MicroToastHost />

      {/* Ctrl+F Search */}
      {ctrlFOpen && (
        <Suspense fallback={null}>
          <CtrlFModal
            open={ctrlFOpen}
            olts={olts}
            states={snapshot.states}
            selectedOltId={selectedOltId}
            locateProgress={locateProgress}
            isBackupMode={isBackupMode}
            onClose={() => {
              setCtrlFOpen(false);
              setLocateProgress(null);
            }}
            onNavigateToOlt={(oltId) => openOltInNeManager(oltId, 'shelf')}
            onNavigateToPon={(oltId, iface, serial) => openOltInNeManager(oltId, 'onus', iface, serial)}
            onInspectOnu={handleInspectOnu}
            onInspectOnuHistory={(oid, ser, ifc) =>
              void inspectOnuWithOptions(oid, ser, ifc, { initialTab: 'history' })
            }
            onEditOnu={openEditOnu}
            onProvisionOnu={(oltId, iface, serial, model) =>
              setOnuActionReq({ mode: 'provision', oltId, iface, serial, model })
            }
            onOpenSsh={(oltId) => handleOpenSsh(oltId)}
            onRequestEnableOnu={(oltId, iface, serial) => requestEnableOnu(oltId, iface, serial)}
            onRequestRemoveDuplicatesAll={(serial, keepOltId, keepIface) =>
              requestRemoveDuplicatesAll(serial, keepOltId, keepIface)
            }
            onRequestClearBlacklistAll={(serial) => requestClearBlacklistAll(serial)}
            onRequestResolveLosFixa={(s) => setLosFixaSerial(s)}
            onRemoveOnu={requestRemoveOnu}
            onOpenOnuScripts={handleOpenOnuScripts}
          />
        </Suspense>
      )}

      {/* ONU Diagnostic Modal */}
      {inspectState.open && (
        <Suspense fallback={null}>
          <OnuDetailModal
            open={inspectState.open}
            oltId={inspectState.oltId}
            oltName={inspectOltName}
            serial={inspectState.serial}
            iface={inspectState.iface}
            presets={config?.presets}
            initialTab={inspectState.initialTab}
            initialScriptScope={inspectState.initialScriptScope}
            loading={inspectState.loading}
            error={inspectState.error}
            data={inspectState.data}
            onClose={() => setInspectState((prev) => ({ ...prev, open: false }))}
            onRefresh={(refreshMacs) =>
              inspectOnuWithOptions(inspectState.oltId, inspectState.serial, inspectState.iface, {
                refreshMacs: Boolean(refreshMacs)
              })
            }
            onExecOltScript={
              canWriteOnu
                ? (title, description, commands, onDone) => {
                    const oltId = inspectState.oltId;
                    const curIface = inspectState.data?.summary?.iface || inspectState.iface;
                    const curSerial = inspectState.data?.summary?.serial || inspectState.serial;
                    setPendingConfirm({
                      title,
                      description,
                      commands,
                      onConfirm: async () => {
                        const res = await api.applyOnuPreset(oltId, {
                          iface: curIface,
                          serial: curSerial,
                          commands,
                          label: title
                        });
                        if (res && res.ok === false) {
                          throw new Error(res.reason || 'A OLT rejeitou os comandos desta ONU.');
                        }
                        if (onDone) onDone();
                      }
                    });
                  }
                : undefined
            }
            onRemoveOnu={
              canWriteOnu
                ? (oltId, iface, serial) => {
                    setInspectState((prev) => ({ ...prev, open: false }));
                    requestRemoveOnu(oltId, iface, serial);
                  }
                : undefined
            }
            onRequestEnableOnu={canWriteOnu ? requestEnableOnu : undefined}
            onRequestRemoveDuplicatesAll={canWriteOnu ? requestRemoveDuplicatesAll : undefined}
            onRequestClearBlacklistAll={canWriteOnu ? requestClearBlacklistAll : undefined}
            onRequestResolveLosFixa={canWriteOnu ? (s) => setLosFixaSerial(s) : undefined}
            onRequestUpdateOnuStatus={requestUpdateOnuStatus}
            onNavigateToPon={(oltId, iface, serial) => {
              setInspectState((prev) => ({ ...prev, open: false }));
              openOltInNeManager(oltId, 'onus', iface, serial);
            }}
            onRequestOnuScript={canWriteOnu ? requestOnuScript : undefined}
            onOpenEdit={
              canWriteOnu
                ? () => {
                    const d = inspectState.data;
                    const idxEntry = snapshot.states[inspectState.oltId]?.summary?.onuIndex?.find(
                      (x) => x.serial.toLowerCase() === inspectState.serial.toLowerCase()
                    );
                    setInspectState((prev) => ({ ...prev, open: false }));
                    setOnuActionReq({
                      mode: 'edit',
                      oltId: inspectState.oltId,
                      iface: d?.summary.iface || inspectState.iface,
                      serial: inspectState.serial,
                      model: d?.summary.model || undefined,
                      alias: d?.summary.alias || idxEntry?.alias || '',
                      flowProfile: d?.config?.flowProfile || idxEntry?.flowProfile || '',
                      vlanProfile: Object.values(d?.config?.vlanProfiles || idxEntry?.vlanProfiles || {})[0] || '',
                      uniPort: Object.keys(d?.config?.vlanProfiles || idxEntry?.vlanProfiles || {})[0] || '1',
                      ethernetProfile: Object.values(d?.config?.ethernetProfiles || idxEntry?.ethernetProfiles || {})[0] || '',
                      iphost: d?.summary.iphost || idxEntry?.iphost || ''
                    });
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {/* Unified ONU Action Modal (Provision / Edit / Replace / Clone) */}
      {onuActionReq && (
        <Suspense fallback={null}>
          <OnuActionModal
            request={onuActionReq}
            olts={olts}
            states={snapshot.states}
            summary={onuActionReq ? snapshot.states[onuActionReq.oltId]?.summary : null}
            presets={config?.presets}
            onOpenPon={(oltId, iface, serial) => openOltInNeManager(oltId, 'onus', iface, serial)}
            onSavePresets={
              canManagePresets
                ? async (nextPresets) => {
                    await api.bulkPresets({ action: 'replace', presets: nextPresets });
                    await loadBootstrap();
                  }
                : undefined
            }
            onRequestEnableOnu={(oltId, iface, serial) => {
              setOnuActionReq(null);
              requestEnableOnu(oltId, iface, serial);
            }}
            onRequestRemoveDuplicatesAll={(serial, keepOltId, keepIface) => {
              setOnuActionReq(null);
              requestRemoveDuplicatesAll(serial, keepOltId, keepIface);
            }}
            onRequestClearBlacklistAll={(serial) => {
              setOnuActionReq(null);
              requestClearBlacklistAll(serial);
            }}
            onOpenOnuScriptsModal={(oltId, serial, iface) => {
              setOnuActionReq(null);
              handleOpenOnuScripts(oltId, serial, iface);
            }}
            onRequestMoveAndProvision={requestMoveAndProvision}
            onClose={() => setOnuActionReq(null)}
            onReviewConfirm={(payload) => {
              setOnuActionReq(null);
              setPendingConfirm({
                title:
                  payload.mode === 'replace'
                    ? `Substituir ONU ${payload.serial} -> ${payload.newSerial}`
                    : payload.mode === 'edit'
                    ? `Alterar Configuração (${payload.serial})`
                    : `Provisionar ONU (${payload.serial})`,
                description: `Confirma o envio dos comandos abaixo na interface ${payload.iface}?`,
                commands: payload.commands,
                diff: payload.diff,
                onConfirm: async () => {
                  const targetSerial = payload.mode === 'replace' ? payload.newSerial : payload.serial;
                  if (payload.mode === 'replace') {
                    const repRes = await api.replaceOnu(payload.oltId, {
                      iface: payload.iface,
                      oldSerial: payload.serial,
                      newSerial: payload.newSerial,
                      alias: payload.alias,
                      flowProfile: payload.flowProfile,
                      vlanProfile: payload.vlanProfile,
                      uniPort: payload.uniPort,
                      ethernetProfile: payload.ethernetProfile,
                      mgmtIp: payload.mgmtIp,
                      mgmtMask: payload.mgmtMask,
                      mgmtGw: payload.mgmtGw,
                      saveConfig: payload.saveConfig
                    });
                    if (repRes && repRes.ok === false) {
                      throw new Error(repRes.reason || 'A OLT rejeitou a substituição desta ONU.');
                    }
                  } else {
                    const provRes = await api.provisionOnu(payload.oltId, {
                      iface: payload.iface,
                      serial: payload.serial,
                      alias: payload.alias,
                      flowProfile: payload.flowProfile,
                      vlanProfile: payload.vlanProfile,
                      uniPort: payload.uniPort,
                      ethernetProfile: payload.ethernetProfile,
                      mgmtIp: payload.mgmtIp,
                      mgmtMask: payload.mgmtMask,
                      mgmtGw: payload.mgmtGw,
                      isEdit: payload.mode === 'edit',
                      saveConfig: payload.saveConfig
                    });
                    if (provRes && provRes.ok === false) {
                      throw new Error(provRes.reason || 'A OLT rejeitou a gravação desta ONU.');
                    }
                  }
                  await api.collectPonPort(payload.oltId, payload.iface);
                  void startPostProvisionVerify(payload.oltId, payload.iface, targetSerial, {
                    mgmtIp: payload.mgmtIp,
                    model: payload.model
                  });
                }
              });
            }}
          />
        </Suspense>
      )}

      {/* Guided LOS Fixa Resolver Modal */}
      {losFixaSerial && (
        <Suspense fallback={null}>
          <LosFixaWizardModal
            open={Boolean(losFixaSerial)}
            serial={losFixaSerial}
            olts={olts}
            presets={config?.presets}
            onClose={() => setLosFixaSerial(null)}
            onOpenInspect={(oltId, ser, iface) => {
              setLosFixaSerial(null);
              void inspectOnuWithOptions(oltId, ser, iface);
            }}
            onCompleted={() => void loadBootstrapRef.current()}
          />
        </Suspense>
      )}

      {/* Confirmation Modal */}
      {pendingConfirm && (
        <div
          {...confirmGuard.backdropProps}
          className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-none flex items-center justify-center p-4"
        >
          <div
            {...confirmGuard.contentProps}
            className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-24px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
                <ShieldCheck className={`w-4 h-4 shrink-0 ${pendingConfirm.riskLevel === 'high' ? 'text-rose-400' : 'text-emerald-400'}`} />
                <span>{pendingConfirm.title}</span>
                {pendingConfirm.riskLevel && (
                  <span
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${
                      pendingConfirm.riskLevel === 'high'
                        ? 'bg-rose-950/60 border-rose-600/60 text-rose-300'
                        : pendingConfirm.riskLevel === 'moderate'
                        ? 'bg-amber-950/50 border-amber-700/60 text-amber-300'
                        : 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300'
                    }`}
                  >
                    {pendingConfirm.riskLevel === 'high'
                      ? 'ALTO RISCO'
                      : pendingConfirm.riskLevel === 'moderate'
                      ? 'MODERADO'
                      : 'SEGURO'}
                  </span>
                )}
              </div>
              <button
                onClick={confirmGuard.requestClose}
                disabled={confirmBusy}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-400">{pendingConfirm.description}</p>

            {pendingConfirm.warningBanner && (
              <div
                className={`rounded-lg border p-2.5 text-[11px] ${
                  pendingConfirm.riskLevel === 'high'
                    ? 'border-rose-500/45 bg-rose-950/35 text-rose-200'
                    : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                }`}
              >
                {pendingConfirm.warningBanner}
              </div>
            )}

            {pendingConfirm.diff && pendingConfirm.diff.length > 0 && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 space-y-1 text-[11px]">
                <div className="text-[10px] uppercase tracking-wider font-semibold text-amber-300">
                  Alterações detectadas (antes → depois)
                </div>
                {pendingConfirm.diff.map((d, i) => (
                  <div key={i} className="font-mono flex items-center justify-between gap-2">
                    <span className="text-zinc-400">{d.label}:</span>
                    <span>
                      <span className="text-rose-300 line-through mr-1.5">{d.before || '(vazio)'}</span>
                      <span className="text-emerald-300 font-semibold">{d.after || '(vazio)'}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="p-2.5 rounded-lg bg-black border border-zinc-800 font-mono text-[11px] text-zinc-300 space-y-1 max-h-48 overflow-y-auto">
              {pendingConfirm.commands.map((c, idx) => (
                <div key={idx}>• {c}</div>
              ))}
            </div>

            {(pendingConfirm.riskLevel === 'high' || pendingConfirm.autoBackupDefault) && (
              <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmAutoBackup}
                  onChange={(e) => setConfirmAutoBackup(e.target.checked)}
                />
                <span>Gerar backup automático da running-config antes de executar</span>
              </label>
            )}

            {pendingConfirm.requireTypedConfirm && (
              <div className="space-y-1">
                <label className="text-[11px] text-rose-300 font-medium block">
                  Digite <span className="font-mono font-bold">CONFIRMAR</span> para liberar esta operação de alto risco:
                </label>
                <input
                  type="text"
                  value={confirmTypedText}
                  onChange={(e) => setConfirmTypedText(e.target.value)}
                  placeholder="CONFIRMAR"
                  className="w-full bg-black border border-rose-800/70 rounded-lg px-2.5 py-1.5 text-xs font-mono text-zinc-100"
                />
              </div>
            )}

            {confirmError && (
              <div className="rounded-lg border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-[11px] text-rose-200">
                {confirmError}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={confirmGuard.requestClose}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  confirmBusy ||
                  (Boolean(pendingConfirm.requireTypedConfirm) && confirmTypedText.trim().toUpperCase() !== 'CONFIRMAR')
                }
                onClick={async () => {
                  setConfirmBusy(true);
                  setConfirmError(null);
                  try {
                    await pendingConfirm.onConfirm({ autoBackupBefore: confirmAutoBackup });
                    setPendingConfirm(null);
                    setConfirmTypedText('');
                  } catch (err) {
                    setConfirmError(err instanceof Error ? err.message : String(err));
                  } finally {
                    setConfirmBusy(false);
                  }
                }}
                className="px-4 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
              >
                {confirmBusy ? 'Executando...' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Downloads Confirmation Toast */}
      {exportToast && (
        <div className="fixed bottom-12 left-4 z-50 w-80 rounded-xl bg-[#09090b] border border-emerald-700/60 shadow-2xl p-3 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-emerald-300 truncate">
              Salvo em Downloads: {exportToast.filename}
            </span>
            <button
              type="button"
              onClick={() => setExportToast(null)}
              className="text-zinc-500 hover:text-zinc-200 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {exportToast.dir && (
            <div className="text-[10px] font-mono text-zinc-400 truncate">{exportToast.dir}</div>
          )}
          {exportToast.path && window.pywebview?.api?.reveal_in_downloads && (
            <button
              type="button"
              onClick={() => void revealSavedDownload(exportToast.path)}
              className="px-2.5 py-1 rounded bg-emerald-950/50 hover:bg-emerald-900/50 border border-emerald-700/60 text-[11px] text-emerald-200 font-medium"
            >
              Abrir na pasta Downloads
            </button>
          )}
        </div>
      )}

      {/* Non-blocking Post-Provision Verification Toast */}
      {postProvToast && (
        <div className="fixed bottom-12 right-4 z-40 w-80 rounded-xl bg-[#09090b] border border-zinc-700 shadow-2xl p-3 text-xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-zinc-100 font-mono">
              {postProvToast.serial} • {postProvToast.oltName} {postProvToast.iface}
            </span>
            <button
              type="button"
              onClick={() => setPostProvToast(null)}
              className="text-zinc-500 hover:text-zinc-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className={postProvToast.status.includes('ACTIVE') ? 'text-emerald-400 font-medium' : 'text-sky-300'}>
              {postProvToast.status}
            </span>
            {postProvToast.rxDbm !== null && (
              <span className="font-mono text-zinc-200">{postProvToast.rxDbm} dBm</span>
            )}
          </div>
          <div className="text-[10px] text-zinc-500 flex items-center justify-between gap-2">
            <span>
              Verificação ao vivo {postProvToast.attempt}/3 {!postProvToast.done ? '(atualizando a cada 4s)' : '(concluída)'}
            </span>
            {postProvToast.isRouterCandidate && (
              <button
                type="button"
                onClick={() => {
                  const p = postProvToast;
                  setPostProvToast(null);
                  inspectOnuWithOptions(p.oltId, p.serial, p.iface, {
                    initialTab: 'scripts',
                    initialScriptScope: 'onu'
                  });
                }}
                className="px-2 py-0.5 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-[10px] font-semibold text-sky-200 shrink-0"
              >
                Configurar ONU (#88/#73/#98/#99)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Unsaved Settings Tab Discard Guard */}
      {pendingTabDiscard && (
        <div
          {...tabDiscardGuard.backdropProps}
          className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-none flex items-center justify-center p-4"
        >
          <div
            {...tabDiscardGuard.contentProps}
            className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-24px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Alterações pendentes em Configurações</span>
              </div>
              <button
                type="button"
                onClick={tabDiscardGuard.requestClose}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-400">{pendingTabDiscard.message}</p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                autoFocus
                onClick={tabDiscardGuard.requestClose}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200"
              >
                Continuar editando
              </button>
              <button
                type="button"
                onClick={() => pendingTabDiscard.onConfirm()}
                className="px-4 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-xs font-semibold text-rose-200"
              >
                Descartar e sair
              </button>
            </div>
          </div>
        </div>
      )}

      {/* First-Boot Setup Wizard */}
      {firstBootOpen && !updateOverlayBlocking && (
        <Suspense fallback={null}>
          <FirstBootWizard
            initialCityName={cityName}
            initialOlts={olts}
            currentTheme={theme}
            initialPrimaryServerUrl={config?.cluster?.primaryServerUrl || ''}
            initialServerAccountUser={config?.universalUsername || ''}
            serverRole={serverInfo?.role}
            serverInfo={serverInfo}
            isBackupMode={isBackupMode}
            canCancel={Boolean(config?.initialized)}
            onCancel={() => setFirstBootOpen(false)}
            onChangeTheme={handleSelectTheme}
            onDirtyChange={setFirstBootDirty}
            onTestServerSsh={!effectiveClientRestricted ? (p) => api.testServerSsh(p) : undefined}
            onConnectServer={async (url) => {
              if (window.pywebview?.api?.set_primary_server) {
                return window.pywebview.api.set_primary_server(url, true, false);
              }
              const norm = url.startsWith('http') ? url : `http://${url}`;
              const sep = norm.includes('?') ? '&' : '?';
              window.location.href = norm.includes('clientMode=') ? norm : `${norm}${sep}clientMode=${encodeURIComponent(clientMode || 'client')}`;
              return { ok: true };
            }}
            onRetryServer={handleRetryUpstream}
            onComplete={async (payload) => {
              await api.setupFirstBoot(payload);
              if (payload.primaryServerUrl) {
                try {
                  await window.pywebview?.api?.save_cluster_settings?.({
                    primaryServerUrl: payload.primaryServerUrl
                  });
                } catch {}
              }
              setFirstBootOpen(false);
              await loadBootstrap();
            }}
          />
        </Suspense>
      )}

      {/* Vault Unlock Modal (only if user opted out of auto-unlock) */}
      {unlockOpen && !firstBootOpen && !updateOverlayBlocking && (
        <div
          {...unlockGuard.backdropProps}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-none flex items-center justify-center p-4"
        >
          <form
            {...unlockGuard.contentProps}
            onSubmit={handleUnlockSubmit}
            className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-24px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
                <Lock className="w-4 h-4 text-zinc-400" />
                <span>Desbloquear Cofre Local AES-256 — ParksNM</span>
                <DirtyBadge show={unlockDirty} />
              </div>
              <button
                type="button"
                disabled={unlockBusy}
                onClick={unlockGuard.requestClose}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ModalDiscardGuardBar
              open={unlockGuard.confirmDiscardOpen}
              onCancel={unlockGuard.cancelDiscard}
              onConfirm={unlockGuard.confirmDiscard}
            />

            <p className="text-xs text-zinc-400">
              Informe a senha local de criptografia definida no ParksNM para liberar as credenciais SSH na sessão.
            </p>

            <input
              type="password"
              autoFocus
              value={masterPwd}
              onChange={(e) => setMasterPwd(e.target.value)}
              placeholder="Senha mestre de desbloqueio..."
              className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-zinc-600"
            />

            {unlockErr && <p className="text-xs text-rose-400">{unlockErr}</p>}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={unlockBusy}
                onClick={unlockGuard.requestClose}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300"
              >
                Depois
              </button>
              <button
                type="submit"
                disabled={unlockBusy}
                className="px-4 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
              >
                {unlockBusy ? 'Validando...' : 'Desbloquear'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add OLT Modal */}
      {addOltOpen && (
        <div
          {...addOltGuard.backdropProps}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-none flex items-center justify-center p-4"
        >
          <form
            {...addOltGuard.contentProps}
            onSubmit={handleAddOltSubmit}
            className="pnm-modal-box w-full max-w-md max-h-[calc(100vh-24px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-5 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100 flex-wrap">
                <Plus className="w-4 h-4 text-zinc-400" />
                <span>Anexar Nova OLT</span>
                <DirtyBadge show={addOltDirty} />
              </div>
              <button
                type="button"
                onClick={addOltGuard.requestClose}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ModalDiscardGuardBar
              open={addOltGuard.confirmDiscardOpen}
              onCancel={addOltGuard.cancelDiscard}
              onConfirm={addOltGuard.confirmDiscard}
            />

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <input
                type="text"
                required
                value={newOlt.name}
                onChange={(e) => setNewOlt({ ...newOlt, name: e.target.value })}
                placeholder="Nome (ex: OLT-NOVA)"
                className="bg-black border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100 col-span-2"
              />
              <input
                type="text"
                required
                value={newOlt.host}
                onChange={(e) => setNewOlt({ ...newOlt, host: e.target.value })}
                placeholder="IP (ex: 10.5.0.2)"
                className="bg-black border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100 font-mono"
              />
              <input
                type="number"
                value={newOlt.port}
                onChange={(e) => setNewOlt({ ...newOlt, port: e.target.value })}
                placeholder="Porta SSH (22)"
                className="bg-black border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100 font-mono"
              />
              <input
                type="text"
                value={newOlt.username}
                onChange={(e) => setNewOlt({ ...newOlt, username: e.target.value })}
                placeholder="Usuário (opcional, usa universal)"
                className="bg-black border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100"
              />
              <input
                type="password"
                value={newOlt.password}
                onChange={(e) => setNewOlt({ ...newOlt, password: e.target.value })}
                placeholder="Senha (opcional, usa universal)"
                className="bg-black border border-zinc-800 rounded-lg px-3 py-2 text-zinc-100"
              />
            </div>

            {addErr && <p className="text-xs text-rose-400">{addErr}</p>}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={addOltGuard.requestClose}
                className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold"
              >
                Adicionar OLT
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Client/Admin Server Connection Switcher Modal */}
      {serverSwitchOpen && (
        <div
          {...serverSwitchGuard.backdropProps}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-none flex items-center justify-center p-4"
        >
          <div
            {...serverSwitchGuard.contentProps}
            className="pnm-modal-box w-full max-w-lg max-h-[calc(100vh-24px)] overflow-y-auto bg-[#09090b] border border-zinc-800 rounded-xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <Radio className="w-4 h-4 text-sky-400" />
                <span>Conectar / Trocar Servidor Principal</span>
              </div>
              <button
                type="button"
                disabled={serverSwitchBusy}
                onClick={serverSwitchGuard.requestClose}
                className="text-zinc-500 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-2.5 rounded-lg bg-black border border-zinc-800 text-[11px] font-mono text-zinc-400 space-y-1">
              <div>
                Papel atual: <strong className="text-zinc-200">{serverInfo?.role || 'admin'}</strong> • Host atual:{' '}
                <strong className="text-zinc-200">{serverInfo?.hostname || window.location.hostname}</strong>
              </div>
              <div>
                Failover Admin padrão: <span className="text-zinc-300">{config?.cluster?.adminHost || config?.cluster?.adminIp ? `${config?.cluster?.adminHost || 'Admin'}${config?.cluster?.adminIp ? ` (${config.cluster.adminIp})` : ''}` : 'Não configurado'}</span>
              </div>
            </div>

            <div className="space-y-1.5 text-xs">
              <label className="text-zinc-300 block">Endereço do Servidor (deixe em branco para automático na LAN)</label>
              <input
                type="text"
                autoFocus
                value={serverSwitchInput}
                onChange={(e) => setServerSwitchInput(e.target.value)}
                placeholder="Ex: 10.1.0.50:18200 ou http://servidor-olt:18200"
                className="w-full bg-black border border-zinc-800 rounded-lg px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none focus:border-sky-500/60"
              />
            </div>

            {serverSwitchErr && <p className="text-xs text-rose-400">{serverSwitchErr}</p>}
            {serverSwitchMsg && <p className="text-xs text-emerald-400">{serverSwitchMsg}</p>}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {window.pywebview?.api?.discover_server && (
                  <button
                    type="button"
                    disabled={serverSwitchBusy}
                    onClick={async () => {
                      setServerSwitchBusy(true);
                      setServerSwitchErr(null);
                      setServerSwitchMsg(null);
                      try {
                        const hit = await callPywebviewWithTimeout(
                          () => window.pywebview?.api?.discover_server?.(),
                          9000,
                          'Tempo limite ao procurar Servidor/Admin na LAN.'
                        );
                        if (hit?.ok && hit.url) {
                          const hitUrl = hit.url;
                          setServerSwitchInput(hitUrl);
                          setServerSwitchMsg(`Encontrado ${hit.hostname || hitUrl} — conectando...`);
                          const connRes = await callPywebviewWithTimeout(
                            () => window.pywebview?.api?.connect_to_server?.(hitUrl),
                            9000,
                            'Tempo limite ao abrir conexão com o servidor encontrado.'
                          );
                          if (connRes?.ok) {
                            setServerSwitchMsg(`Conectado em ${hitUrl} — abrindo...`);
                            setServerSwitchOpen(false);
                          } else {
                            setServerSwitchErr(connRes?.error || 'Servidor encontrado na rede, mas falhou ao conectar.');
                          }
                        } else {
                          setServerSwitchErr('Nenhum Servidor ou Admin respondeu na LAN (verifique o IP manual se estiver em outra sub-rede).');
                        }
                      } catch (err) {
                        setServerSwitchErr(err instanceof Error ? err.message : 'Falha na descoberta na LAN.');
                      } finally {
                        setServerSwitchBusy(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200 disabled:opacity-50"
                  >
                    Procurar na LAN
                  </button>
                )}
                {window.pywebview?.api?.set_primary_server && (
                  <button
                    type="button"
                    disabled={serverSwitchBusy}
                    onClick={async () => {
                      setServerSwitchBusy(true);
                      setServerSwitchErr(null);
                      setServerSwitchMsg(null);
                      try {
                        const res = await callPywebviewWithTimeout(
                          () => window.pywebview?.api?.set_primary_server?.('', true, false),
                          9000,
                          'Tempo limite ao ativar busca automática na LAN.'
                        );
                        setServerSwitchInput('');
                        if (res?.ok && res?.url) {
                          setServerSwitchMsg(res?.message || `Conectado automaticamente em ${res.url}.`);
                          setServerSwitchOpen(false);
                        } else if (res?.cleared) {
                          setServerSwitchMsg(
                            'Modo automático ativado, porém nenhum Servidor respondeu via broadcast nesta sub-rede. Informe o IP manualmente se estiver em outra VLAN.'
                          );
                        } else {
                          setServerSwitchErr(res?.message || 'Nenhum Servidor ou Admin respondeu automaticamente na LAN.');
                        }
                      } catch (err) {
                        setServerSwitchErr(err instanceof Error ? err.message : 'Falha ao voltar para o modo automático.');
                      } finally {
                        setServerSwitchBusy(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300 disabled:opacity-50"
                  >
                    Voltar p/ Automático (LAN)
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {window.pywebview?.api?.set_primary_server && serverSwitchInput.trim() && (
                  <button
                    type="button"
                    disabled={serverSwitchBusy}
                    onClick={async () => {
                      setServerSwitchBusy(true);
                      setServerSwitchErr(null);
                      setServerSwitchMsg(null);
                      try {
                        const res = await callPywebviewWithTimeout(
                          () => window.pywebview?.api?.set_primary_server?.(serverSwitchInput.trim(), false, true),
                          9000,
                          'Tempo limite ao salvar servidor preferencial.'
                        );
                        if (res?.ok) {
                          setServerSwitchMsg(res.message || 'Endereço salvo para reconexão automática.');
                        } else {
                          setServerSwitchErr(res?.error || 'Não foi possível salvar o endereço.');
                        }
                      } catch (err) {
                        setServerSwitchErr(err instanceof Error ? err.message : 'Erro ao salvar endereço.');
                      } finally {
                        setServerSwitchBusy(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[11px] text-sky-200 disabled:opacity-50"
                  >
                    Salvar p/ Reconexão Automática
                  </button>
                )}
                <button
                  type="button"
                  disabled={serverSwitchBusy || !serverSwitchInput.trim()}
                  onClick={async () => {
                    const val = serverSwitchInput.trim();
                    if (!val) return;
                    setServerSwitchBusy(true);
                    setServerSwitchErr(null);
                    setServerSwitchMsg(null);
                    try {
                      if (window.pywebview?.api?.set_primary_server) {
                        const res = await callPywebviewWithTimeout(
                          () => window.pywebview!.api!.set_primary_server!(val, true, false),
                          9000,
                          'Tempo limite excedido ao tentar conectar ao servidor informado.'
                        );
                        if (res?.ok) {
                          setServerSwitchMsg(`Conectado em ${res.url || val} — abrindo...`);
                          setServerSwitchOpen(false);
                        } else {
                          setServerSwitchErr(res?.error || 'Falha ao conectar no servidor informado.');
                        }
                      } else {
                        const norm = val.startsWith('http://') || val.startsWith('https://') ? val : `http://${val}`;
                        const sep = norm.includes('?') ? '&' : '?';
                        window.location.href = norm.includes('clientMode=') ? norm : `${norm}${sep}clientMode=${encodeURIComponent(clientMode || 'client')}`;
                      }
                    } catch (err) {
                      setServerSwitchErr(err instanceof Error ? err.message : 'Erro ao conectar no servidor informado.');
                    } finally {
                      setServerSwitchBusy(false);
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold disabled:opacity-50"
                >
                  {serverSwitchBusy ? 'Conectando...' : 'Conectar Agora'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        <MassOutageQuickDrawer
          open={massDrawerOpen}
          incidents={outageRadar?.incidents || []}
          verifying={outageRadar?.verifying || []}
          mutedScopes={outageRadar?.mutedScopes || []}
          busy={outageRadarBusy}
          isNocOrAdmin={isNocOrAdmin}
          onClose={() => setMassDrawerOpen(false)}
          onRefresh={() => void refreshOutageRadarAndVoalle()}
          onOpenPon={(oltId, iface) => openOltInNeManager(oltId, 'onus', iface)}
          onOpenFullCenter={() => openWorkspaceTab('operations', { operationsSubTab: 'incidents' })}
          onConfirmIncident={async (id) => {
            const res = await api.confirmOutageIncident(id);
            if (res.outageRadar?.ok) setOutageRadar(res.outageRadar);
            else void refreshOutageRadarAndVoalle();
            showClusterToast('Massiva confirmada manualmente.');
          }}
          onDismissIncident={async (id) => {
            const res = await api.dismissOutageIncident(id);
            if (res.outageRadar?.ok) setOutageRadar(res.outageRadar);
            else void refreshOutageRadarAndVoalle();
            showClusterToast('Possível massiva descartada.');
          }}
        />
      </Suspense>

      {HAS_VOALLE_SYNC && serverInfo?.integrations?.voalleSync !== false && (
        <Suspense fallback={null}>
          <VoalleConnectModal
            open={voalleModalOpen}
            operatorUsername={operator?.username || 'operador'}
            initialStatus={voalleStatus}
            onClose={() => setVoalleModalOpen(false)}
            onStatusUpdated={(next) => setVoalleStatus(next)}
          />
        </Suspense>
      )}

      {/* Mandatory Personal OLT SSH Operator Login Modal */}
      <OperatorLoginModal
        open={authRequired && !desktopBridgePending && !firstBootOpen && !updateOverlayBlocking}
        oltsForLogin={oltsForLogin}
        serverInfo={serverInfo}
        clientMode={clientMode}
        notice={loginNotice}
        prefillUsername={prefillOperatorUser}
        hasSavedCredentials={hasSavedCredentials}
        onRetryAutoLogin={async () => {
          suppressAutoLoginRef.current = false;
          const ok = await attemptSilentAutoLogin();
          if (ok) {
            setLoginNotice(null);
            setAuthRequired(false);
            await loadBootstrap();
          }
        }}
        onSuccess={async (op) => {
          suppressAutoLoginRef.current = false;
          setLoginNotice(null);
          setPrefillOperatorUser(op.username);
          setHasSavedCredentials(true);
          setOperator(op);
          setAuthRequired(false);
          await loadBootstrap();
        }}
      />

      <FinalReleaseNoticeModal
        open={eolNoticeOpen && !firstBootOpen && !unlockOpen && !authRequired}
        onAcknowledge={() => {
          try {
            window.localStorage.setItem(EOL_NOTICE_STORAGE_KEY, '1');
          } catch {}
          setEolNoticeOpen(false);
        }}
      />

      {/* Standby / Inactivity Sleep Overlay (No password needed) */}
      {(localStandby || snapshot.standby) && !firstBootOpen && !unlockOpen && !authRequired && !updateOverlayBlocking && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-none flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#09090b] border border-zinc-800 rounded-2xl p-6 space-y-4 text-center shadow-2xl">
            <div className="w-12 h-12 mx-auto rounded-full bg-zinc-900 border border-zinc-700 flex items-center justify-center text-sky-400">
              <Moon className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-zinc-100">Estação em Repouso ({standbyReason})</h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Os terminais SSH abertos nesta estação foram encerrados para liberar sessões VTY nas OLTs, sem interromper o Servidor central nem outros operadores. Suas abas e credencial local permanecem salvas — clique abaixo para retomar imediatamente.
              </p>
            </div>
            <button
              onClick={() => void handleResumeStandby()}
              disabled={resumingStandby}
              className="w-full py-2.5 px-4 rounded-xl bg-zinc-100 hover:bg-white text-black text-xs font-semibold flex items-center justify-center gap-2 transition disabled:opacity-50"
            >
              <Power className="w-4 h-4" />
              <span>{resumingStandby ? 'Retomando sessão...' : 'Retomar Sessão Agora'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
