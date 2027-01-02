import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Copy,
  Cpu,
  Download,
  EthernetPort,
  ExternalLink,
  History,
  Info,
  Loader2,
  Network,
  Play,
  RefreshCw,
  Router,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Wrench,
  X,
  XCircle
} from 'lucide-react';
import { api } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { formatOnuDiagnosticForField, formatOnuDiagnosticTechnical } from '../utils/onuFieldReport';
import { saveCsvToDownloads } from '../utils/csvExport';
import { notifyToast } from './PrecisionUi';
import { useInteractionGuard } from '../hooks/useInteractionGuard';
import { useModalGuard } from '../hooks/useModalGuard';
import { DirtyBadge, ModalDiscardGuardBar } from './ModalDiscardGuardBar';
import {
  buildOltMgmt102Commands,
  buildProvisionCommandsFromPreset,
  detectModelFamily,
  extractCleanIpv4,
  getOnuScriptCompatibility,
  matchConfiguredProfileToVoalleScript,
  rankProvisionPresets,
  VOALLE_ONU_SCRIPTS,
  VOALLE_PROVISION_PRESETS
} from '../scriptCatalog';
import type { ManualNoteItem, OnuDiagnosticData, OnuFullHistoryResponse, OnuSignalSample, ProvisionPreset, SearchOnuCard, VoalleCacheRecord } from '../types';
import { InfoTip } from './InfoTip';
import { HAS_VOALLE_SYNC } from './EnterpriseConnectors';
import { SyncedSignalErrorChart, UptimeStatusStrip } from './TactileHistoryCharts';

export type OnuDetailTab = 'summary' | 'history' | 'optical' | 'tcont' | 'macs' | 'scripts';
export type OnuScriptScope = 'olt' | 'onu';

interface OnuDetailModalProps {
  open: boolean;
  oltId?: string;
  oltName: string;
  serial: string;
  iface: string;
  presets?: ProvisionPreset[];
  loading: boolean;
  error: string | null;
  data: OnuDiagnosticData | null;
  initialTab?: OnuDetailTab;
  initialScriptScope?: OnuScriptScope;
  onClose: () => void;
  onRefresh: (refreshMacs?: boolean) => void;
  onOpenEdit?: () => void;
  onExecOltScript?: (title: string, description: string, commands: string[], onDone?: () => void) => void;
  onRemoveOnu?: (oltId: string, iface: string, serial: string) => void;
  onRequestEnableOnu?: (oltId: string, iface: string, serial: string, onDone?: () => void) => void;
  onRequestRemoveDuplicatesAll?: (serial: string, keepOltId?: string, keepIface?: string, onDone?: () => void) => void;
  onRequestClearBlacklistAll?: (serial: string, onDone?: () => void) => void;
  onRequestResolveLosFixa?: (serial: string) => void;
  onRequestUpdateOnuStatus?: (oltId: string, serial: string, iface?: string, onDone?: () => void) => void;
  onNavigateToPon?: (oltId: string, iface: string, serial?: string) => void;
  onRequestOnuScript?: (payload: {
    host: string;
    username: string;
    password: string;
    commands: string[];
    title: string;
    allowOnuReload?: boolean;
  }) => void;
}

function formatDurationPt(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '--';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  if (h < 24) return rm > 0 ? `${h}h ${rm}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
}

function parseCounterNum(v: string): number | null {
  const n = Number(String(v || '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

export const OnuDetailModal: React.FC<OnuDetailModalProps> = ({
  open,
  oltId,
  oltName,
  serial,
  iface,
  presets,
  loading,
  error,
  data,
  initialTab = 'summary',
  initialScriptScope = 'olt',
  onClose,
  onRefresh,
  onOpenEdit,
  onExecOltScript,
  onRemoveOnu,
  onRequestEnableOnu,
  onRequestRemoveDuplicatesAll,
  onRequestClearBlacklistAll,
  onRequestResolveLosFixa,
  onRequestUpdateOnuStatus,
  onNavigateToPon,
  onRequestOnuScript
}) => {
  const [tab, setTab] = useState<OnuDetailTab>(initialTab);
  const [scriptScope, setScriptScope] = useState<OnuScriptScope>(initialScriptScope);
  const [copiedMode, setCopiedMode] = useState<'field' | 'tech' | null>(null);
  const [copiedLos, setCopiedLos] = useState(false);

  // Live locate state for LOS Fixa assistant
  const [locateBusy, setLocateBusy] = useState(false);
  const [locateCard, setLocateCard] = useState<SearchOnuCard | null>(null);
  const [forceShowLosAssist, setForceShowLosAssist] = useState(false);
  const [voalleHit, setVoalleHit] = useState<VoalleCacheRecord | null>(null);

  // Live Delta state
  const [prevPerf, setPrevPerf] = useState<{
    collectedAt: string;
    counters: { name: string; value: string }[];
    portCounters: { portId: number; rxPackets: number; rxBytes: number }[];
  } | null>(null);
  const captureNextRef = useRef<typeof prevPerf>(null);

  // OLT Script tab state
  const availableOltPresets = presets && presets.length > 0 ? presets : VOALLE_PROVISION_PRESETS;
  const [selectedOltPresetId, setSelectedOltPresetId] = useState<string>('voalle_70');
  const [oltSaveConfig, setOltSaveConfig] = useState(true);
  const [mgmtIpInput, setMgmtIpInput] = useState('');
  const [onuManualNotes, setOnuManualNotes] = useState<ManualNoteItem[]>([]);
  const [signalHistory, setSignalHistory] = useState<OnuSignalSample[]>([]);
  const [historyDays, setHistoryDays] = useState<number>(30);
  const [fullHistory, setFullHistory] = useState<OnuFullHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedUptimeBucket, setSelectedUptimeBucket] = useState<string | null>(null);
  const [showTechFacts, setShowTechFacts] = useState(false);
  const [quickNoteText, setQuickNoteText] = useState('');
  const [quickNoteType, setQuickNoteType] = useState<'info' | 'vip' | 'infra_warning'>('info');
  const [quickNoteBusy, setQuickNoteBusy] = useState(false);
  const [mgmtMaskInput, setMgmtMaskInput] = useState('22');
  const [mgmtGwInput, setMgmtGwInput] = useState('10.1.0.5');
  const [mgmtSave, setMgmtSave] = useState(true);

  // ONU SSH Script tab state
  const [selectedOnuScriptId, setSelectedOnuScriptId] = useState<string>('voalle_88');
  const [onuHost, setOnuHost] = useState('');
  const [ipAutoPulled, setIpAutoPulled] = useState(false);
  const [onuUser, setOnuUser] = useState('admin');
  const [onuPass, setOnuPass] = useState('admin');
  const [pppUser, setPppUser] = useState('');
  const [pppPass, setPppPass] = useState('');
  const [vlanId, setVlanId] = useState('30');
  const [dmzIp, setDmzIp] = useState('192.168.1.100');
  const [natRuleName, setNatRuleName] = useState('REDIR');
  const [sipUser, setSipUser] = useState('');
  const [sipPass, setSipPass] = useState('');
  const [sipServer, setSipServer] = useState('201.131.71.194');
  const [includeReload, setIncludeReload] = useState(true);
  const autoBaselineRef = useRef({
    mgmtIp: '',
    mgmtMask: '22',
    mgmtGw: '10.1.0.5',
    onuHost: '',
    pppUser: ''
  });

  useInteractionGuard('onu-detail-modal', open, oltId ? 'olt' : 'global', oltId);

  useEffect(() => {
    if (open) {
      let active = true;
      const targetSerial = data?.summary?.serial || serial;
      const targetAlias = data?.summary?.alias || '';
      if (HAS_VOALLE_SYNC && (targetSerial || targetAlias)) {
        void api
          .lookupVoalleCache(targetSerial, targetAlias)
          .then((res) => {
            if (active) setVoalleHit(res?.hit || null);
          })
          .catch(() => {
            if (active) setVoalleHit(null);
          });
      } else {
        setVoalleHit(null);
      }
      autoBaselineRef.current = {
        mgmtIp: '',
        mgmtMask: '22',
        mgmtGw: '10.1.0.5',
        onuHost: '',
        pppUser: ''
      };
      setTab(initialTab || 'summary');
      setScriptScope(initialScriptScope || 'olt');
      setPrevPerf(null);
      captureNextRef.current = null;
      setLocateCard(null);
      setLocateBusy(false);
      setForceShowLosAssist(false);
      setMgmtIpInput('');
      setMgmtMaskInput('22');
      setMgmtGwInput('10.1.0.5');
      setMgmtSave(true);
      setOltSaveConfig(true);
      setOnuHost('');
      setIpAutoPulled(false);
      setOnuUser('admin');
      setOnuPass('admin');
      setPppUser('');
      setPppPass('');
      setVlanId('30');
      setDmzIp('192.168.1.100');
      setNatRuleName('REDIR');
      setSipUser('');
      setSipPass('');
      setSipServer('201.131.71.194');
      setIncludeReload(true);
      setSelectedOnuScriptId('voalle_88');
      setSelectedOltPresetId('voalle_70');
    }
  }, [open, serial]);

  useEffect(() => {
    if (!open || !serial) {
      setOnuManualNotes([]);
      setSignalHistory([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      api.getManualNotes({ scopeType: 'onu', scopeKey: serial }).catch(() => ({ ok: true, notes: [] })),
      api.getOnuSignalHistory(serial, 15).catch(() => ({ ok: true, history: [] }))
    ]).then(([mn, sh]) => {
      if (cancelled) return;
      setOnuManualNotes(mn.notes || []);
      setSignalHistory(sh.history || []);
    });
    return () => {
      cancelled = true;
    };
  }, [open, serial]);

  useEffect(() => {
    if (!open || !serial) {
      setFullHistory(null);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    void api
      .getOnuHistory(serial, historyDays)
      .then((res) => {
        if (!cancelled && res?.ok) setFullHistory(res);
      })
      .catch(() => {
        if (!cancelled) setFullHistory(null);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, serial, historyDays]);

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (open && initialScriptScope) setScriptScope(initialScriptScope);
  }, [initialScriptScope]);

  useEffect(() => {
    if (!data) return;
    if (captureNextRef.current && captureNextRef.current.collectedAt !== data.collectedAt) {
      setPrevPerf(captureNextRef.current);
      captureNextRef.current = null;
    }
    const cleanIp = extractCleanIpv4(data.summary.iphost || data.config?.iphost);
    const cidr = data.summary.iphostCidr || data.config?.iphostCidr || '';
    const gw = data.summary.iphostGw || data.config?.iphostGw || '';
    if (cleanIp) {
      setMgmtIpInput((prev) => {
        if (!prev) {
          if (!autoBaselineRef.current.mgmtIp) autoBaselineRef.current.mgmtIp = cleanIp;
          return cleanIp;
        }
        return prev;
      });
      setOnuHost((prev) => {
        if (!prev) {
          if (!autoBaselineRef.current.onuHost) autoBaselineRef.current.onuHost = cleanIp;
          setIpAutoPulled(true);
          return cleanIp;
        }
        return prev;
      });
    }
    if (cidr) {
      setMgmtMaskInput((prev) => {
        if (prev === '22') {
          if (autoBaselineRef.current.mgmtMask === '22') autoBaselineRef.current.mgmtMask = cidr;
          return cidr;
        }
        return prev;
      });
    }
    if (gw) {
      setMgmtGwInput((prev) => {
        if (prev === '10.1.0.5') {
          if (autoBaselineRef.current.mgmtGw === '10.1.0.5') autoBaselineRef.current.mgmtGw = gw;
          return gw;
        }
        return prev;
      });
    }
    if (data.summary.alias) {
      setPppUser((prev) => {
        if (!prev) {
          if (!autoBaselineRef.current.pppUser) autoBaselineRef.current.pppUser = data.summary.alias.trim();
          return data.summary.alias;
        }
        return prev;
      });
    }
    const fam = detectModelFamily(data.summary.model, data.summary.serial).family;
    if (fam === 'parks2101') {
      setSelectedOnuScriptId((prev) => (prev === 'voalle_88' ? 'voalle_98' : prev));
    }
    const matched = matchConfiguredProfileToVoalleScript(data.config, data.summary.model, data.summary.serial);
    if (matched) {
      setSelectedOltPresetId(matched.id);
    } else {
      const ranked = rankProvisionPresets(availableOltPresets, data.summary.model, data.summary.serial);
      if (ranked[0]) setSelectedOltPresetId(ranked[0].preset.id);
    }
  }, [data]);

  const s = data?.summary;
  const cfg = data?.config;
  const info = data?.info;
  const perf = data?.performance;
  const health = data?.health;
  const tracker = data?.tracker;
  const ponContext = data?.ponContext;
  const losAnalysis = health?.losAnalysis || null;
  const effIface = s?.iface || iface;

  const detectedFamily = useMemo(
    () => detectModelFamily(s?.model, s?.serial || serial),
    [s?.model, s?.serial, serial]
  );

  const matchedVoalleScript = useMemo(
    () => matchConfiguredProfileToVoalleScript(cfg, s?.model, s?.serial || serial),
    [cfg, s?.model, s?.serial, serial]
  );

  const rankedOltPresets = useMemo(
    () => rankProvisionPresets(availableOltPresets, s?.model, s?.serial || serial),
    [availableOltPresets, s?.model, s?.serial, serial]
  );
  const recommendedOltPresets = useMemo(
    () => rankedOltPresets.filter((x) => x.compat.level === 'recommended'),
    [rankedOltPresets]
  );
  const otherOltPresets = useMemo(
    () => rankedOltPresets.filter((x) => x.compat.level !== 'recommended'),
    [rankedOltPresets]
  );
  const selectedOltPreset =
    availableOltPresets.find((p) => p.id === selectedOltPresetId) || availableOltPresets[0];

  const rankedOnuScripts = useMemo(() => {
    return VOALLE_ONU_SCRIPTS.map((script) => ({
      script,
      compat: getOnuScriptCompatibility(script, s?.model, s?.serial || serial)
    })).sort((a, b) => {
      const w = (lvl: string) => (lvl === 'recommended' ? 0 : lvl === 'compatible' ? 1 : 2);
      return w(a.compat.level) - w(b.compat.level);
    });
  }, [s?.model, s?.serial, serial]);

  const recommendedOnuScripts = useMemo(
    () => rankedOnuScripts.filter((x) => x.compat.level === 'recommended'),
    [rankedOnuScripts]
  );
  const otherOnuScripts = useMemo(
    () => rankedOnuScripts.filter((x) => x.compat.level !== 'recommended'),
    [rankedOnuScripts]
  );

  const selectedOnuScript = useMemo(
    () => VOALLE_ONU_SCRIPTS.find((x) => x.id === selectedOnuScriptId) || VOALLE_ONU_SCRIPTS[0],
    [selectedOnuScriptId]
  );

  const onuScriptCmds = useMemo(
    () =>
      selectedOnuScript.buildCommands({
        pppUser,
        pppPass,
        vlanId,
        dmzIp,
        natRuleName,
        sipUser,
        sipPass,
        sipServer,
        includeReload
      }),
    [selectedOnuScript, pppUser, pppPass, vlanId, dmzIp, natRuleName, sipUser, sipPass, sipServer, includeReload]
  );

  const oltProfileCmds = useMemo(() => {
    if (!selectedOltPreset) return [];
    return buildProvisionCommandsFromPreset({
      iface: effIface,
      serial: s?.serial || serial,
      alias: s?.alias || '',
      preset: selectedOltPreset,
      isEdit: true,
      mgmtIp: selectedOltPreset.requiresMgmtIp ? mgmtIpInput : '',
      mgmtMask: mgmtMaskInput || selectedOltPreset.defaultMask || '20',
      mgmtGw: mgmtGwInput || selectedOltPreset.defaultGw || '10.1.0.5',
      saveConfig: oltSaveConfig
    });
  }, [selectedOltPreset, effIface, s?.serial, s?.alias, serial, mgmtIpInput, mgmtMaskInput, mgmtGwInput, oltSaveConfig]);

  const hasPhyPonErrors = useMemo(() => {
    for (const c of perf?.counters || []) {
      if (
        /^(bip8\s+errors|fec\s+codewords\s+uncorrected|unreceived\s+burst|rx\s+ploams\s+with\s+crc\s+error|rx\s+omci\s+packets\s+with\s+crc\s+error|rdi\s+errors)$/i.test(
          c.name || ''
        )
      ) {
        const n = parseCounterNum(c.value);
        if (n && n > 0) return true;
      }
    }
    return false;
  }, [perf?.counters]);

  const isDirty = useMemo(() => {
    if (!open) return false;
    const b = autoBaselineRef.current;
    return (
      pppUser.trim() !== b.pppUser ||
      Boolean(pppPass.trim()) ||
      Boolean(sipUser.trim()) ||
      Boolean(sipPass.trim()) ||
      mgmtIpInput.trim() !== b.mgmtIp ||
      mgmtMaskInput !== b.mgmtMask ||
      mgmtGwInput !== b.mgmtGw ||
      onuHost.trim() !== b.onuHost ||
      onuUser !== 'admin' ||
      onuPass !== 'admin' ||
      vlanId !== '30' ||
      dmzIp !== '192.168.1.100' ||
      natRuleName !== 'REDIR' ||
      sipServer !== '201.131.71.194' ||
      !oltSaveConfig ||
      !mgmtSave ||
      !includeReload
    );
  }, [
    open,
    pppUser,
    pppPass,
    sipUser,
    sipPass,
    mgmtIpInput,
    mgmtMaskInput,
    mgmtGwInput,
    onuHost,
    onuUser,
    onuPass,
    vlanId,
    dmzIp,
    natRuleName,
    sipServer,
    oltSaveConfig,
    mgmtSave,
    includeReload
  ]);

  const guard = useModalGuard({
    open,
    isDirty,
    onClose
  });

  if (!open) return null;

  const isActive = !/INACTIVE|INVALID/i.test(s?.status || '') && /ACTIVE/i.test(s?.status || '');
  const sameOltBl =
    tracker?.sameOltBlacklist ??
    (oltId ? (tracker?.blacklist || []).filter((b) => b.oltId === oltId) : tracker?.blacklist || []);
  const otherOltBl =
    tracker?.otherOltBlacklist ?? (oltId ? (tracker?.blacklist || []).filter((b) => b.oltId !== oltId) : []);
  const otherProvisionedLocs = ponContext?.sameSerialOtherLocations || [];
  const isLosState = Boolean(
    !isActive && (losAnalysis || /INACTIVE|INVALID/i.test(s?.status || '') || sameOltBl.length > 0)
  );

  const statusColor = (st: string) => {
    if (/INACTIVE/i.test(st)) return 'text-rose-400';
    if (/INVALID/i.test(st)) return 'text-amber-400';
    if (/^ACTIVE/i.test(st)) return 'text-emerald-400';
    return 'text-zinc-300';
  };

  const rxColor = (v: number | null | undefined) => {
    if (v === null || v === undefined) return 'text-zinc-300';
    if (v <= -28 || v > -7) return 'text-rose-400';
    if (v <= -25.5) return 'text-amber-300';
    return 'text-emerald-400';
  };

  const handleDeltaCompare = () => {
    if (perf && data) {
      captureNextRef.current = {
        collectedAt: data.collectedAt,
        counters: perf.counters.map((c) => ({ ...c })),
        portCounters: perf.portCounters.map((p) => ({ ...p }))
      };
    }
    onRefresh(false);
  };

  const handleLocateLive = async () => {
    if (locateBusy) return;
    setLocateBusy(true);
    try {
      await api.locateOnuLive(s?.serial || serial);
      const sr = await api.searchBySerial(s?.serial || serial);
      setLocateCard(sr.card || null);
    } catch {
    } finally {
      setLocateBusy(false);
    }
  };

  const handleCopyDiagnostic = async (mode: 'field' | 'tech' = 'field') => {
    if (!data) return;
    const reportInput = {
      data,
      oltName,
      iface: effIface,
      serialFallback: serial,
      matchedScriptLabel: matchedVoalleScript?.label || null,
      voalle: voalleHit,
      formatDurationPt
    };
    const text =
      mode === 'field'
        ? formatOnuDiagnosticForField(reportInput)
        : formatOnuDiagnosticTechnical(reportInput);
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedMode(mode);
      notifyToast(
        mode === 'field'
          ? 'Diagnóstico traduzido copiado para OS / Técnico de Campo'
          : 'Diagnóstico técnico N2 copiado',
        'ok'
      );
      window.setTimeout(() => setCopiedMode((prev) => (prev === mode ? null : prev)), 2200);
    } else {
      notifyToast('Não foi possível copiar para a área de transferência.', 'warn');
    }
  };

  const handleCopyLosChecklist = async () => {
    const lines = [
      `=== Checklist LOS Fixa — ${oltName} ${effIface} ===`,
      `ONU: ${s?.alias || '--'} (${s?.serial || serial}) • Modelo: ${s?.model || '--'}`,
      `Status: ${s?.status || '--'} | Motivo: ${info?.deactivationReason || 'None'} | DisableSN: ${info?.disabledDueToSn || 'No'}`,
      ponContext
        ? `PON ${ponContext.iface}: ${ponContext.activeOnus}/${ponContext.totalOnus} ativas • SFP TX: ${ponContext.sfpTxPowerDbm ?? '--'} dBm • Quedas 30m: ${ponContext.recentDropsSamePon}`
        : '',
      losAnalysis ? `Diagnóstico: ${losAnalysis.title}\n${losAnalysis.summary}` : '',
      losAnalysis?.steps?.length ? `Passos:\n${losAnalysis.steps.map((st, i) => `${i + 1}. ${st}`).join('\n')}` : ''
    ].filter(Boolean);
    const ok = await copyTextToClipboard(lines.join('\n'));
    if (ok) {
      setCopiedLos(true);
      notifyToast('Checklist LOS copiado', 'ok');
      window.setTimeout(() => setCopiedLos(false), 2000);
    } else {
      notifyToast('Falha ao copiar checklist LOS', 'warn');
    }
  };

  const healthBoxStyle =
    health?.level === 'critical'
      ? 'bg-rose-950/35 border-rose-500/45 text-rose-100'
      : health?.level === 'warn'
      ? 'bg-amber-950/30 border-amber-500/45 text-amber-100'
      : 'bg-emerald-950/25 border-emerald-500/40 text-emerald-100';

  const healthBadgeStyle =
    health?.level === 'critical'
      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
      : health?.level === 'warn'
      ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';

  const cleanIphostDisplay = s?.iphost
    ? `${s.iphost}${s.iphostCidr ? `/${s.iphostCidr}` : ''}`
    : '';

  return (
    <div
      {...guard.backdropProps}
      className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-2 sm:p-4"
    >
      <div
        {...guard.contentProps}
        className="pnm-modal-box w-full max-w-4xl bg-[#09090b] border border-zinc-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100vh-16px)]"
      >
        {/* Header (Row 1: identity + close pinned top-right | Row 2: compact action bar) */}
        <div className="px-4 py-2.5 border-b border-zinc-800 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold text-zinc-100 font-mono truncate">
                  {s?.alias || serial}
                </span>
                <span className="text-xs font-mono text-zinc-500 inline-flex items-center gap-1">
                  ({s?.serial || serial})
                  <button
                    type="button"
                    onClick={() => void copyTextToClipboard(String(s?.serial || serial || ''))}
                    className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition"
                    title="Copiar serial"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                </span>
                {s?.status && (
                  <span className={`text-[11px] font-mono font-semibold ${statusColor(s.status)}`}>
                    {s.status}
                  </span>
                )}
                {health && (
                  <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${healthBadgeStyle}`}>
                    {health.level === 'critical' ? 'CRÍTICO' : health.level === 'warn' ? 'ATENÇÃO' : 'SAUDÁVEL'} •{' '}
                    {health.score}/100
                  </span>
                )}
                {cleanIphostDisplay && (
                  <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] font-mono text-sky-300">
                    IPHOST: {cleanIphostDisplay}
                  </span>
                )}
                <DirtyBadge show={isDirty} />
              </div>
              <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                {oltName} • {effIface} • Modelo: {s?.model || '--'} • FW: {s?.firmwareVersion || '--'}
              </div>
            </div>
            <button
              type="button"
              onClick={guard.requestClose}
              className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-zinc-800 shrink-0"
              title="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => onRefresh(false)}
              disabled={loading}
              className="px-2.5 h-7 rounded bg-zinc-100 hover:bg-white text-black text-[11px] font-semibold disabled:opacity-40 inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Lendo...' : 'Atualizar'}
            </button>
            {onOpenEdit && (
              <button
                type="button"
                onClick={onOpenEdit}
                className="px-2.5 h-7 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200 inline-flex items-center gap-1"
              >
                <SlidersHorizontal className="w-3 h-3" /> Editar Config
              </button>
            )}
            {data && isLosState && (
              <button
                type="button"
                onClick={() => {
                  setTab('summary');
                  setForceShowLosAssist(true);
                }}
                className="px-2.5 h-7 rounded border text-[11px] font-medium inline-flex items-center gap-1 bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/45 text-rose-200"
                title="Abrir assistente guiado de resolução de LOS Fixa / Blacklist / Conflito"
              >
                <Wrench className="w-3 h-3" /> Resolver LOS Fixa
              </button>
            )}
            {data && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCopyDiagnostic('field')}
                  className="pnm-btn-primary px-2.5 h-7 text-[11px] inline-flex items-center gap-1"
                  title="Copiar diagnóstico traduzido em português claro para colar na Ordem de Serviço ou enviar ao técnico de campo"
                >
                  {copiedMode === 'field' ? (
                    <>
                      <Check className="w-3 h-3" /> Copiado p/ OS!
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="w-3 h-3" /> Copiar p/ OS
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyDiagnostic('tech')}
                  className="px-2.5 h-7 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                  title="Copiar diagnóstico técnico completo N2 (BIP8, FEC, CRC, VLAN, MACs e histórico)"
                >
                  {copiedMode === 'tech' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" /> Copiado N2!
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="w-3 h-3" /> Técnico N2
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void saveCsvToDownloads(
                      `ParksNM_Diagnostico_${s?.serial || serial}`,
                      ['Campo', 'Valor'],
                      [
                        ['ColetadoEm', data.collectedAt || ''],
                        ['OLT', oltName],
                        ['Interface', effIface],
                        ['Alias', s?.alias || ''],
                        ['Serial', s?.serial || serial],
                        ['Status', s?.status || ''],
                        ['Modelo', s?.model || ''],
                        ['Firmware', s?.firmwareVersion || ''],
                        ['IPHOST', s?.iphost ? `${s.iphost}${s.iphostCidr ? `/${s.iphostCidr}` : ''}` : ''],
                        ['RxONU_dBm', s?.powerLevelDbm ?? ''],
                        ['RSSI_OLT_dBm', s?.rssiDbm ?? ''],
                        ['Distancia_m', s?.distanceM ?? ''],
                        ['UltimaQueda', info?.deactivationReason || ''],
                        ['Ranging', info?.rangingTime || ''],
                        ['HealthScore', health?.score ?? ''],
                        ['MACs', (data.macs || []).map((m) => `${m.mac}(V${m.vlan})`).join('; ')],
                        ['FlowProfile', cfg?.flowProfile || '']
                      ]
                    );
                  }}
                  className="px-2.5 h-7 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                  title="Salvar diagnóstico completo desta ONU em CSV (Downloads)"
                >
                  <Download className="w-3 h-3" /> CSV
                </button>
              </>
            )}
          </div>
        </div>

        {guard.confirmDiscardOpen && (
          <div className="px-4 py-2 border-b border-zinc-800 bg-black">
            <ModalDiscardGuardBar
              open={guard.confirmDiscardOpen}
              onCancel={guard.cancelDiscard}
              onConfirm={guard.confirmDiscard}
            />
          </div>
        )}

        {/* Sub-tabs */}
        <div className="px-4 py-1.5 bg-black border-b border-zinc-800/80 flex flex-wrap items-center gap-1 text-xs">
          {[
            { id: 'summary', label: 'Resumo & Saúde', icon: <Cpu className="w-3.5 h-3.5" /> },
            { id: 'history', label: `Histórico (SQL)${fullHistory?.dropSummary?.drops7d ? ` • ${fullHistory.dropSummary.drops7d}` : ''}`, icon: <History className="w-3.5 h-3.5" /> },
            { id: 'optical', label: 'Óptico & Erros BIP8/FEC', icon: <Activity className="w-3.5 h-3.5" /> },
            { id: 'tcont', label: 'T-CONT / Alloc & GEM', icon: <ShieldAlert className="w-3.5 h-3.5" /> },
            { id: 'macs', label: `MACs (${data?.macs?.length ?? 0})`, icon: <Network className="w-3.5 h-3.5" /> },
            { id: 'scripts', label: 'Scripts & Ações', icon: <Terminal className="w-3.5 h-3.5" /> }
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as OnuDetailTab)}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition ${
                tab === t.id ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {loading && !data ? (
            <div className="h-56 flex flex-col items-center justify-center text-zinc-400 gap-2">
              <Loader2 className="w-6 h-6 animate-spin" />
              <span>Consultando configuração, summary, information, performance e MACs na OLT...</span>
            </div>
          ) : error && !data ? (
            <div className="p-4 rounded-lg bg-rose-950/20 border border-rose-900/50 text-rose-300">{error}</div>
          ) : (
            data && (
              <>
                {tab === 'summary' && (
                  <div className="space-y-3.5">
                    {/* Assistente de Resolução LOS Fixa (somente quando a ONU NÃO está ACTIVE) */}
                    {!isActive && (losAnalysis || forceShowLosAssist) && (
                      <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Wrench className="w-4 h-4 text-rose-300 shrink-0" />
                            <span className="font-semibold text-sm text-rose-100">
                              {losAnalysis?.title || 'Verificação & Recuperação de LOS Fixa'}
                            </span>
                          </div>
                          {ponContext && ponContext.totalOnus > 0 && (
                            <span className="px-2 py-0.5 rounded bg-black/50 border border-white/10 font-mono text-[10px] text-zinc-300">
                              {ponContext.iface}: {ponContext.activeOnus}/{ponContext.totalOnus} ativas •{' '}
                              {ponContext.inactiveOnus + ponContext.invalidOnus} offline
                              {ponContext.sfpTxPowerDbm !== null ? ` • SFP TX ${ponContext.sfpTxPowerDbm} dBm` : ''}
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] text-zinc-200 leading-relaxed">
                          {losAnalysis?.summary ||
                            'Use os botões abaixo caso esta ONU esteja apresentando LOS fixa no equipamento ou dúvida de localização na rede.'}
                        </p>

                        {losAnalysis?.steps && losAnalysis.steps.length > 0 && (
                          <ol className="list-decimal list-inside space-y-1 text-[11px] text-zinc-300 bg-black/35 rounded-lg p-2.5 border border-white/5">
                            {losAnalysis.steps.map((st, idx) => (
                              <li key={idx}>{st}</li>
                            ))}
                          </ol>
                        )}

                        {losAnalysis?.conflictTargets && losAnalysis.conflictTargets.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10px] uppercase tracking-wider text-amber-300 font-semibold">
                              Outras Ocorrências Detectadas para {s?.serial || serial}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {losAnalysis.conflictTargets.map((ct, idx) => (
                                <div
                                  key={`${ct.oltId}-${ct.iface}-${idx}`}
                                  className="px-2.5 py-1 rounded-lg bg-amber-950/35 border border-amber-500/35 flex items-center gap-2 text-[11px] text-amber-100"
                                >
                                  <span className="font-mono">
                                    {ct.oltName} • {ct.iface} ({ct.status})
                                  </span>
                                  {onNavigateToPon && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onNavigateToPon(ct.oltId, ct.iface, s?.serial || serial);
                                        onClose();
                                      }}
                                      className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                                    >
                                      <ExternalLink className="w-2.5 h-2.5" /> Abrir
                                    </button>
                                  )}
                                  {onRemoveOnu && ct.status !== 'UNCONFIGURED' && (
                                    <button
                                      type="button"
                                      onClick={() => onRemoveOnu(ct.oltId, ct.iface, s?.serial || serial)}
                                      className="px-1.5 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[10px] text-rose-200"
                                    >
                                      Remover duplicata (#74)
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {locateCard && (
                          <div className="px-3 py-2 rounded-lg bg-sky-950/35 border border-sky-500/35 text-[11px] text-sky-100 space-y-1">
                            <div className="font-semibold">
                              Varredura ao vivo nas 12 OLTs: Veredito = {locateCard.verdict}
                            </div>
                            {locateCard.unconfigured.length > 0 && (
                              <div className="text-emerald-300 font-mono">
                                Desprovisionada em:{' '}
                                {locateCard.unconfigured.map((u) => `${u.oltName} ${u.iface} (${u.model})`).join(', ')}
                              </div>
                            )}
                            {(locateCard.provisionedLocations || []).length > 0 && (
                              <div className="font-mono text-zinc-200">
                                Provisionada em:{' '}
                                {(locateCard.provisionedLocations || [])
                                  .map((l) => `${l.oltName} ${l.iface} (${l.status})`)
                                  .join(' • ')}
                              </div>
                            )}
                            {locateCard.blacklist.length > 0 && (
                              <div className="text-rose-300 font-mono">
                                Blacklist: {locateCard.blacklist.map((b) => `${b.oltName} ${b.slot}/${b.port} (${b.cause})`).join(', ')}
                              </div>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          {onRequestResolveLosFixa && (
                            <button
                              type="button"
                              onClick={() => onRequestResolveLosFixa(s?.serial || serial)}
                              className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 font-semibold inline-flex items-center gap-1.5"
                            >
                              <Wrench className="w-3.5 h-3.5" /> Resolver LOS Fixa (Guiado em Todas OLTs)
                            </button>
                          )}
                          {onRequestEnableOnu && oltId && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestEnableOnu(oltId, effIface, s?.serial || serial, () => onRefresh(false))
                              }
                              className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 font-semibold inline-flex items-center gap-1.5"
                            >
                              <Wrench className="w-3.5 h-3.5" /> Reabilitar ONU nesta OLT (gpon enable-onu)
                            </button>
                          )}
                          {onRequestClearBlacklistAll && (tracker?.blacklist?.length || 0) > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestClearBlacklistAll(s?.serial || serial, () => onRefresh(false))
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-amber-200 font-semibold inline-flex items-center gap-1.5"
                            >
                              <Ban className="w-3.5 h-3.5" /> Remover da Blacklist em todas as OLTs ({tracker?.blacklist?.length})
                            </button>
                          )}
                          {onRequestRemoveDuplicatesAll && otherProvisionedLocs.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestRemoveDuplicatesAll(s?.serial || serial, oltId, effIface, () => onRefresh(false))
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-rose-200 font-semibold inline-flex items-center gap-1.5"
                            >
                              <Trash2 className="w-3.5 h-3.5" /> Remover duplicatas de todas as outras OLTs ({otherProvisionedLocs.length})
                            </button>
                          )}
                          {onRequestUpdateOnuStatus && oltId && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestUpdateOnuStatus(oltId, s?.serial || serial, effIface, () => onRefresh(false))
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 inline-flex items-center gap-1.5"
                            >
                              <RefreshCw className="w-3 h-3" /> Forçar Leitura OMCI
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={locateBusy}
                            onClick={handleLocateLive}
                            className="px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {locateBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                            <span>{locateBusy ? 'Procurando 12 OLTs...' : 'Procurar nas 12 OLTs ao vivo'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleCopyLosChecklist}
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 inline-flex items-center gap-1"
                          >
                            {copiedLos ? <Check className="w-3 h-3 text-emerald-400" /> : <ClipboardCopy className="w-3 h-3" />}
                            <span>{copiedLos ? 'Checklist copiado' : 'Copiar Checklist LOS'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Vínculo Voalle ERP (somente quando conector estiver ativo) */}
                    {HAS_VOALLE_SYNC && voalleHit && (
                      <div className="rounded-xl border border-zinc-800 bg-black/55 p-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-400">
                              Voalle ERP
                            </span>
                            <span className="text-xs font-semibold text-zinc-100 truncate">
                              {voalleHit.clientName || voalleHit.alias || '--'}
                            </span>
                            {voalleHit.contractId && (
                              <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[10px] text-zinc-200">
                                Contrato #{voalleHit.contractId}
                              </span>
                            )}
                            {voalleHit.contractStatus && (
                              <span
                                className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${
                                  voalleHit.contractStatus === 'active'
                                    ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-300'
                                    : voalleHit.contractStatus === 'blocked'
                                    ? 'bg-amber-950/60 border-amber-700/60 text-amber-300'
                                    : 'bg-rose-950/60 border-rose-700/60 text-rose-300'
                                }`}
                              >
                                {voalleHit.contractStatusLabel || voalleHit.contractStatus}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-400 flex flex-wrap gap-3">
                            {voalleHit.cto && <span>CTO: <strong className="text-zinc-200">{voalleHit.cto}</strong></span>}
                            {voalleHit.neighborhood && <span>Bairro: <strong className="text-zinc-200">{voalleHit.neighborhood}</strong></span>}
                            {(voalleHit.openTicketsCount ?? 0) > 0 || voalleHit.lastTicketProtocol ? (
                              <span className="text-amber-300">
                                Chamado: {voalleHit.lastTicketProtocol || `${voalleHit.openTicketsCount} aberto(s)`}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Diagnóstico Automático Banner (compacto, sem caixas duplicadas ou vazias) */}
                    {health && (
                      <div className={`rounded-xl border p-3 space-y-2 ${healthBoxStyle}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {health.level === 'critical' ? (
                              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                            ) : health.level === 'warn' ? (
                              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            )}
                            <InfoTip term="saúde da onu" value={`${health.score}/100`}>
                              <span className="font-semibold text-[13px]">{health.headline}</span>
                            </InfoTip>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] font-mono shrink-0">
                            <span>Índice: <strong>{health.score}/100</strong></span>
                            {health.opticalDeltaDb !== null && (
                              <span className="opacity-80">• Δ Óptico: {health.opticalDeltaDb} dB</span>
                            )}
                            {fullHistory && (
                              <button
                                type="button"
                                onClick={() => setTab('history')}
                                className="px-2 py-0.5 rounded bg-black/40 border border-white/15 hover:border-sky-400/50 text-sky-300 text-[10px]"
                              >
                                SQL {fullHistory.stabilityScore}/100
                              </button>
                            )}
                          </div>
                        </div>

                        {health.deactivationHint && (
                          <div className="px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/10 text-[11px]">
                            <span className="font-semibold text-amber-300">Causa provável da queda: </span>
                            <span className="text-zinc-200">{health.deactivationHint}</span>
                          </div>
                        )}

                        {(() => {
                          const hyps = Array.isArray(data?.diagnosticHypotheses) && data.diagnosticHypotheses.length > 0
                            ? data.diagnosticHypotheses
                            : (health.findings || []).filter((f) => f.severity !== 'ok').map((f) => ({
                                code: f.code || 'OBS',
                                severity: f.severity,
                                hypothesis: f.title,
                                detail: f.detail,
                                recommendedAction: f.action,
                                confidencePct: f.severity === 'critical' ? 85 : f.severity === 'warn' ? 70 : 55,
                                evidence: [] as string[]
                              }));
                          const facts = Array.isArray(data?.verifiedFacts) ? data.verifiedFacts : [];
                          return (
                            <>
                              {hyps.length > 0 && (
                                <div className="space-y-1.5">
                                  {hyps.map((h, idx) => (
                                    <div
                                      key={`${h.code}-${idx}`}
                                      className="px-2.5 py-1.5 rounded-lg bg-black/45 border border-white/10 text-[11px] flex items-start gap-2"
                                    >
                                      {h.severity === 'critical' ? (
                                        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                                      ) : h.severity === 'warn' ? (
                                        <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                                      ) : (
                                        <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="font-medium text-zinc-100">{h.hypothesis}</span>
                                          {typeof h.confidencePct === 'number' && (
                                            <span className="text-[10px] font-mono text-amber-300 shrink-0">{h.confidencePct}%</span>
                                          )}
                                        </div>
                                        <div className="text-zinc-400 text-[10px] leading-snug">{h.detail}</div>
                                        {h.recommendedAction && (
                                          <div className="text-sky-300 text-[10px] mt-0.5">→ {h.recommendedAction}</div>
                                        )}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {facts.length > 0 && (
                                <div className="pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() => setShowTechFacts((v) => !v)}
                                    className="text-[10px] font-mono text-emerald-300/90 hover:text-emerald-200 underline underline-offset-2"
                                  >
                                    {showTechFacts ? 'Ocultar fatos técnicos (leitura OLT)' : `Ver fatos técnicos (${facts.length} leituras verificadas)`}
                                  </button>
                                  {showTechFacts && (
                                    <div className="mt-1.5 grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                                      {facts.map((ft) => (
                                        <div key={ft.key} className="px-2 py-1 rounded bg-black/55 border border-emerald-500/20">
                                          <div className="text-[9px] text-zinc-500">{ft.label}</div>
                                          <div className="font-mono text-zinc-100 truncate">
                                            {ft.value !== null && ft.value !== undefined && ft.value !== ''
                                              ? `${ft.value}${ft.unit ? ` ${ft.unit}` : ''}`
                                              : '--'}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}

                    {/* 4 Balanced KPI Cards */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-stretch">
                      <div className="p-2.5 rounded-lg bg-black border border-zinc-800 flex flex-col justify-between min-h-[78px]">
                        <div className="text-[10px] text-zinc-500">
                          <InfoTip term="power level" value={s?.powerLevelDbm}>
                            <span>Power Level (ONU)</span>
                          </InfoTip>
                        </div>
                        <div className={`text-base font-mono font-semibold ${rxColor(s?.powerLevelDbm)}`}>
                          {s?.powerLevelDbm !== null && s?.powerLevelDbm !== undefined ? `${s.powerLevelDbm} dBm` : '--'}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500 truncate">
                          {fullHistory?.opticalSummary?.minRxDbm !== null && fullHistory?.opticalSummary?.minRxDbm !== undefined
                            ? `${historyDays}d: ${fullHistory.opticalSummary.minRxDbm} / ${fullHistory.opticalSummary.maxRxDbm}`
                            : 'Sem histórico SQL ainda'}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-black border border-zinc-800 flex flex-col justify-between min-h-[78px]">
                        <div className="text-[10px] text-zinc-500 flex items-center justify-between gap-1">
                          <InfoTip term="rssi" value={s?.rssiDbm}>
                            <span>RSSI (OLT)</span>
                          </InfoTip>
                          {health?.opticalDeltaDb !== null && health?.opticalDeltaDb !== undefined && (
                            <InfoTip term="assimetria óptica" value={`${health.opticalDeltaDb} dB`}>
                              <span
                                className={`font-mono text-[10px] px-1 rounded ${
                                  health.opticalDeltaDb >= 4.5
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-zinc-900 text-zinc-400'
                                }`}
                              >
                                Δ{health.opticalDeltaDb}dB
                              </span>
                            </InfoTip>
                          )}
                        </div>
                        <div className={`text-base font-mono font-semibold ${rxColor(s?.rssiDbm)}`}>
                          {s?.rssiDbm !== null && s?.rssiDbm !== undefined ? `${s.rssiDbm} dBm` : '--'}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500 truncate">
                          {fullHistory?.opticalSummary?.avgRssiDbm !== null && fullHistory?.opticalSummary?.avgRssiDbm !== undefined
                            ? `Méd. ${historyDays}d: ${fullHistory.opticalSummary.avgRssiDbm} dBm`
                            : 'Uplink GPON (OLT)'}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-black border border-zinc-800 flex flex-col justify-between min-h-[78px]">
                        <div className="text-[10px] text-zinc-500">
                          <InfoTip term="lan state">
                            <span>Porta LAN / UNI</span>
                          </InfoTip>
                        </div>
                        {s?.lanPorts && s.lanPorts.length > 0 ? (
                          <div className="grid grid-cols-2 gap-1 mt-0.5">
                            {s.lanPorts.map((lp) => {
                              const shortState = lp.statusUnknown
                                ? 'N/D'
                                : lp.linkUp === false
                                ? 'Off'
                                : lp.speedMbps
                                ? lp.speedMbps >= 1000
                                  ? '1G'
                                  : `${lp.speedMbps}M`
                                : 'Up';
                              return (
                                <span
                                  key={lp.port}
                                  className={`inline-flex items-center justify-center gap-0.5 px-1 h-[20px] rounded font-mono text-[10px] font-semibold border truncate ${
                                    lp.statusUnknown
                                      ? 'bg-zinc-900 text-zinc-400 border-zinc-800'
                                      : lp.linkUp === false
                                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                      : lp.duplex === 'Half' || (lp.speedMbps !== null && lp.speedMbps < 1000)
                                      ? 'bg-amber-500/15 text-amber-200 border-amber-500/35'
                                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  }`}
                                  title={lp.raw}
                                >
                                  #{lp.port} {shortState}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="text-sm font-mono text-zinc-400">--</div>
                        )}
                      </div>

                      <div className="p-2.5 rounded-lg bg-black border border-zinc-800 flex flex-col justify-between min-h-[78px]">
                        <div className="text-[10px] text-zinc-500 flex items-center justify-between gap-1">
                          <InfoTip term="ativa há" value={formatDurationPt(tracker?.statusDurationSec)}>
                            <span>Estado &amp; Dist.</span>
                          </InfoTip>
                          <span className="text-[10px] font-mono text-zinc-400">
                            {s?.distanceM !== null && s?.distanceM !== undefined ? `${s.distanceM} m` : '--'}
                          </span>
                        </div>
                        <div className="text-base font-mono font-semibold text-zinc-100 truncate">
                          {formatDurationPt(tracker?.statusDurationSec)}
                        </div>
                        <button
                          type="button"
                          onClick={() => setTab('history')}
                          className="text-left text-[10px] font-mono text-sky-400 hover:text-sky-300 truncate"
                        >
                          {fullHistory
                            ? `Quedas 7d: ${fullHistory.dropSummary.drops7d} • Flaps 24h: ${fullHistory.flaps.flaps24h} →`
                            : 'Abrir histórico SQL →'}
                        </button>
                      </div>
                    </div>

                    {/* Configuração OLT + Identidade */}
                    <div className="bg-black border border-zinc-800 rounded-lg p-3 space-y-2.5 font-mono">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-900 pb-2">
                        <span className="text-[10px] font-sans uppercase tracking-wider text-zinc-500">
                          Configuração Aplicada na OLT (show gpon onu)
                        </span>
                        {matchedVoalleScript && (
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] font-sans text-sky-300">
                            Perfil equivalente: <strong>{matchedVoalleScript.label}</strong>
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]">
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="flow profile" value={cfg?.flowProfile}>
                              <span>Flow Profile:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-emerald-300 font-semibold">{cfg?.flowProfile || '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="vlan" value={Object.values(cfg?.vlanProfiles || {})[0]}>
                              <span>VLAN Profile:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-zinc-200">
                            {cfg?.vlanProfiles && Object.keys(cfg.vlanProfiles).length > 0
                              ? Object.entries(cfg.vlanProfiles)
                                  .map(([p, v]) => `UNI${p}:${v}`)
                                  .join(', ')
                              : '(nenhum)'}
                          </span>
                        </div>
                        <div>
                          <span className="text-zinc-500">Ethernet:</span>{' '}
                          <span className="text-zinc-200">
                            {cfg?.ethernetProfiles && Object.keys(cfg.ethernetProfiles).length > 0
                              ? Object.entries(cfg.ethernetProfiles)
                                  .map(([p, v]) => `UNI${p}:${v}`)
                                  .join(', ')
                              : '--'}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-3">
                          <span className="text-zinc-500">
                            <InfoTip term="iphost" value={cleanIphostDisplay || '--'}>
                              <span>IPHOST (Gerência ONU):</span>
                            </InfoTip>
                          </span>{' '}
                          {cleanIphostDisplay ? (
                            <span className="text-sky-300 font-semibold">
                              {cleanIphostDisplay}
                              {s?.iphostGw ? ` • GW ${s.iphostGw}` : ''}
                              {s?.wanMac ? ` • WAN MAC ${s.wanMac}` : ''}
                            </span>
                          ) : (
                            <span className="text-zinc-500">Sem IP de gerência configurado</span>
                          )}
                        </div>
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="tr-069" value={cfg?.tr069Profile}>
                              <span>TR-069:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-zinc-200">{cfg?.tr069Profile || '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">ONU Index:</span>{' '}
                          <span className="text-zinc-200">{s?.onuIndex ?? '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="upstream fec" value={s?.upstreamFec}>
                              <span>Upstream FEC:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-zinc-200">{s?.upstreamFec || info?.upstreamFec || '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="ranging time" value={info?.rangingTime}>
                              <span>Ranging Time:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-zinc-200">{info?.rangingTime || '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">
                            <InfoTip term="última atualização" value={s?.lastUpdate}>
                              <span>Leitura OLT:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className="text-zinc-200">{s?.lastUpdate || '--'}</span>
                        </div>
                        <div>
                          <span className="text-zinc-500">DisableSN (O7):</span>{' '}
                          <span className={/^yes$/i.test(info?.disabledDueToSn || '') ? 'text-rose-300 font-semibold' : 'text-zinc-200'}>
                            {info?.disabledDueToSn || '--'}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-3">
                          <span className="text-zinc-500">
                            <InfoTip term="deactivation reason" value={info?.deactivationReason}>
                              <span>Motivo da Última Queda:</span>
                            </InfoTip>
                          </span>{' '}
                          <span className={info?.deactivationReason && info.deactivationReason !== 'None' ? 'text-amber-300' : 'text-zinc-200'}>
                            {info?.deactivationReason || '--'}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-3 flex flex-wrap items-center gap-3 text-[11px] pt-1 border-t border-zinc-900">
                          <span className="text-zinc-500">Coleta do Diagnóstico:</span>
                          <span className="text-zinc-200 font-mono">
                            {data.collectedAt ? new Date(data.collectedAt).toLocaleString('pt-BR') : s?.lastUpdate || '--'}
                          </span>
                          {(data as any).activeIncident && (
                            <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[10px]">
                              Incidente Massivo: {(data as any).activeIncident.title}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {Array.isArray((data as any).dropHistory) && (data as any).dropHistory.length > 0 && (
                      <div className="p-3 rounded-lg bg-black/70 border border-zinc-800/80 space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                          Histórico de Quedas desta ONU ({(data as any).dropHistory.length})
                        </div>
                        <div className="space-y-1 max-h-32 overflow-y-auto font-mono text-[11px]">
                          {((data as any).dropHistory as any[]).map((d) => (
                            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-900 pb-1 last:border-b-0">
                              <span className="text-zinc-300">{new Date(d.droppedAt).toLocaleString('pt-BR')}</span>
                              <span className="text-amber-300">{d.deactivationReason || d.rootCause || 'queda'}</span>
                              <span className="text-zinc-400">
                                {d.recoveredAt ? `Retornou (${d.durationSec || 0}s)` : 'Offline'}
                                {d.prevRxDbm != null ? ` • RX ant: ${d.prevRxDbm} dBm` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {data.configErrors && (
                      <div className="p-3 rounded-lg bg-amber-950/20 border border-amber-900/50">
                        <div className="text-[10px] uppercase text-amber-300 mb-1">Config Errors (OMCI)</div>
                        <pre className="font-mono text-[11px] text-amber-200 whitespace-pre-wrap">{data.configErrors}</pre>
                      </div>
                    )}

                    {/* Notas Manuais Universais & Histórico Óptico SQLite */}
                    <div className="p-3 rounded-lg bg-black/70 border border-zinc-800/80 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                          Notas Manuais da Equipe ({onuManualNotes.length})
                        </div>
                        {signalHistory.length > 0 && (
                          <div className="text-[10px] font-mono text-zinc-500">
                            Amostras SQLite: {signalHistory.slice(0, 4).map((h) => `${h.rxDbm ?? '--'}dBm`).join(' → ')}
                          </div>
                        )}
                      </div>
                      {onuManualNotes.length > 0 && (
                        <div className="space-y-1">
                          {onuManualNotes.map((mn) => (
                            <div key={mn.id} className="flex items-center justify-between gap-2 text-[11px] bg-zinc-950 border border-zinc-800 rounded px-2 py-1">
                              <div className="min-w-0 truncate text-zinc-200">
                                <span className={`mr-1.5 px-1 py-0.2 rounded text-[9px] font-mono uppercase ${mn.noteType === 'vip' ? 'bg-emerald-950 text-emerald-300' : 'bg-zinc-800 text-zinc-300'}`}>
                                  {mn.noteType}
                                </span>
                                {mn.title ? `${mn.title}: ` : ''}{mn.content}
                              </div>
                              <span className="text-[10px] font-mono text-zinc-500 shrink-0">{mn.updatedBy}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <select
                          value={quickNoteType}
                          onChange={(e) => setQuickNoteType(e.target.value as any)}
                          className="bg-zinc-950 border border-zinc-800 rounded px-1.5 py-1 text-[11px] text-zinc-200"
                        >
                          <option value="info">Nota</option>
                          <option value="vip">VIP</option>
                          <option value="infra_warning">Infra</option>
                        </select>
                        <input
                          type="text"
                          value={quickNoteText}
                          onChange={(e) => setQuickNoteText(e.target.value)}
                          placeholder="Adicionar nota universal para esta ONU..."
                          className="flex-1 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-[11px] text-zinc-100"
                        />
                        <button
                          type="button"
                          disabled={quickNoteBusy || !quickNoteText.trim()}
                          onClick={async () => {
                            setQuickNoteBusy(true);
                            try {
                              await api.saveManualNote({
                                scopeType: 'onu',
                                scopeKey: s?.serial || serial,
                                noteType: quickNoteType,
                                title: quickNoteType === 'vip' ? 'Cliente VIP' : 'Nota ONU',
                                content: quickNoteText.trim()
                              });
                              setQuickNoteText('');
                              const refreshed = await api.getManualNotes({ scopeType: 'onu', scopeKey: s?.serial || serial });
                              setOnuManualNotes(refreshed.notes || []);
                              notifyToast('Nota salva no servidor', 'ok');
                            } catch (err) {
                              notifyToast(err instanceof Error ? err.message : 'Erro ao salvar nota', 'warn');
                            } finally {
                              setQuickNoteBusy(false);
                            }
                          }}
                          className="px-2 py-1 rounded bg-[#e07a3f] text-black text-[11px] font-semibold disabled:opacity-40"
                        >
                          Salvar
                        </button>
                      </div>
                    </div>

                    {/* Barra discreta de limpeza em outras OLTs quando a ONU já está ACTIVE e operando normalmente */}
                    {isActive && (otherProvisionedLocs.length > 0 || otherOltBl.length > 0) && (
                      <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                        <div className="space-y-0.5">
                          <div className="text-zinc-300 font-medium">
                            Limpeza opcional em outras OLTs (não afeta esta ONU ativa):
                          </div>
                          <div className="text-[10px] text-zinc-500 font-mono">
                            {otherProvisionedLocs.length > 0 &&
                              `Duplicada em: ${otherProvisionedLocs.map((l) => `${l.oltName} ${l.iface} (${l.status})`).join(', ')}`}
                            {otherProvisionedLocs.length > 0 && otherOltBl.length > 0 ? ' • ' : ''}
                            {otherOltBl.length > 0 &&
                              `Blacklist antiga em outra OLT: ${otherOltBl.map((b) => `${b.oltName} ${b.slot}/${b.port}`).join(', ')}`}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {onRequestRemoveDuplicatesAll && otherProvisionedLocs.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestRemoveDuplicatesAll(s?.serial || serial, oltId, effIface, () => onRefresh(false))
                              }
                              className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                            >
                              <Trash2 className="w-3 h-3 text-rose-400" /> Remover duplicatas das outras OLTs ({otherProvisionedLocs.length})
                            </button>
                          )}
                          {onRequestClearBlacklistAll && otherOltBl.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                onRequestClearBlacklistAll(s?.serial || serial, () => onRefresh(false))
                              }
                              className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                            >
                              <Wrench className="w-3 h-3 text-amber-400" /> Remover da Blacklist nas outras OLTs ({otherOltBl.length})
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {tab === 'history' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-black border border-zinc-800 rounded-lg px-3 py-2">
                      <div className="text-[11px] text-zinc-400">
                        <span className="font-semibold text-zinc-200">Histórico Completo no SQLite Central</span>
                        <span className="ml-2 text-[10px] text-zinc-500">
                          Retenção 90d • compactação inteligente 6h após 14 dias
                        </span>
                      </div>
                      <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[11px] font-mono">
                        {[
                          { d: 1, label: '24h' },
                          { d: 7, label: '7d' },
                          { d: 30, label: '30d' },
                          { d: 90, label: '90d' }
                        ].map((opt) => (
                          <button
                            key={opt.d}
                            type="button"
                            onClick={() => setHistoryDays(opt.d)}
                            className={`px-2.5 h-6 rounded transition ${
                              historyDays === opt.d ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {historyLoading && !fullHistory ? (
                      <div className="h-40 flex items-center justify-center text-zinc-400 gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" /> Carregando série histórica SQLite...
                      </div>
                    ) : fullHistory && (
                      <>
                        {Array.isArray(fullHistory.duplicateLocations) && fullHistory.duplicateLocations.length > 0 && (
                          <div className="px-3 py-2 rounded-lg border border-cyan-500/40 bg-cyan-950/25 text-[11px] text-cyan-200 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              <strong>Duplicidade isolada:</strong> também cadastrada inativa em{' '}
                              <span className="font-mono">
                                {fullHistory.duplicateLocations.map((d) => `${d.oltName} ${d.iface} (${d.status})`).join(', ')}
                              </span>
                              . Não é contabilizada como queda deste cliente.
                            </span>
                          </div>
                        )}

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="p-2.5 rounded-lg bg-black border border-zinc-800">
                            <div className="text-[10px] text-zinc-500 uppercase">Estabilidade SQL</div>
                            <div className={`text-base font-mono font-semibold mt-0.5 ${
                              fullHistory.classification === 'estavel'
                                ? 'text-emerald-400'
                                : fullHistory.classification === 'atencao'
                                ? 'text-amber-300'
                                : 'text-rose-400'
                            }`}>
                              {fullHistory.stabilityScore}/100
                            </div>
                            <div className="text-[10px] font-mono text-zinc-400 uppercase">
                              {fullHistory.classification.replace('_', ' ')}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-black border border-zinc-800">
                            <div className="text-[10px] text-zinc-500 uppercase">Causas (Fibra / Energia)</div>
                            <div className="text-base font-mono font-semibold mt-0.5">
                              <span className="text-rose-400">{fullHistory.causeBreakdown?.fibraLos ?? 0}</span>
                              <span className="text-zinc-600 mx-1">/</span>
                              <span className="text-amber-300">{fullHistory.causeBreakdown?.energiaDyingGasp ?? 0}</span>
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500">
                              PON/OLT: {fullHistory.causeBreakdown?.quedaPonOlt ?? 0} • Indet.: {fullHistory.causeBreakdown?.indeterminada ?? 0}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-black border border-zinc-800">
                            <div className="text-[10px] text-zinc-500 uppercase">Erros Físicos ({historyDays}d)</div>
                            <div className={`text-base font-mono font-semibold mt-0.5 ${
                              (fullHistory.errorSummary?.totalFecUncorrDelta || 0) > 0 || (fullHistory.errorSummary?.totalCrcDelta || 0) > 0
                                ? 'text-rose-400'
                                : (fullHistory.errorSummary?.totalBip8Delta || 0) > 0
                                ? 'text-amber-300'
                                : 'text-emerald-400'
                            }`}>
                              Δ {fullHistory.errorSummary?.totalBip8Delta ?? 0} / {fullHistory.errorSummary?.totalFecUncorrDelta ?? 0}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500">
                              BIP8 / FEC n/c • CRC Δ{fullHistory.errorSummary?.totalCrcDelta ?? 0}
                            </div>
                          </div>
                          <div className="p-2.5 rounded-lg bg-black border border-zinc-800">
                            <div className="text-[10px] text-zinc-500 uppercase">Quedas &amp; Sinal ({historyDays}d)</div>
                            <div className="text-sm font-mono font-semibold text-sky-300 mt-1">
                              {fullHistory.dropSummary.drops7d} quedas • {fullHistory.opticalSummary.avgRxDbm ?? '--'} dBm
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500">
                              Downtime 30d: {formatDurationPt(fullHistory.dropSummary.totalDowntimeSec30d)}
                            </div>
                          </div>
                        </div>

                        {Array.isArray(fullHistory.uptimeBuckets) && fullHistory.uptimeBuckets.length > 0 && (
                          <div className="p-3 rounded-lg bg-black border border-zinc-800">
                            <UptimeStatusStrip
                              buckets={fullHistory.uptimeBuckets}
                              selectedBucket={selectedUptimeBucket}
                              onSelectBucket={setSelectedUptimeBucket}
                            />
                          </div>
                        )}

                        <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-1.5">
                          <div className="text-[11px] font-semibold text-zinc-200">
                            Sinal Óptico, Pinos de Queda &amp; Erros Físicos Sincronizados
                          </div>
                          <SyncedSignalErrorChart
                            opticalSeries={fullHistory.opticalSeries}
                            errorSeries={fullHistory.errorSeries || []}
                            drops={fullHistory.drops}
                          />
                        </div>

                        {(() => {
                          const visibleDrops = selectedUptimeBucket
                            ? fullHistory.drops.filter((d) => String(d.droppedAt || '').startsWith(selectedUptimeBucket))
                            : fullHistory.drops;
                          return (
                        <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-semibold text-zinc-200">
                              Timeline de Quedas Reais ({visibleDrops.length}{selectedUptimeBucket ? ` • filtro ${selectedUptimeBucket}` : ''})
                            </div>
                            {selectedUptimeBucket && (
                              <button
                                type="button"
                                onClick={() => setSelectedUptimeBucket(null)}
                                className="text-[10px] font-mono text-sky-400 hover:text-sky-300"
                              >
                                Limpar filtro
                              </button>
                            )}
                          </div>
                          {visibleDrops.length === 0 ? (
                            <div className="text-[11px] text-zinc-500 py-3 text-center">
                              Nenhuma queda real registrada neste recorte.
                            </div>
                          ) : (
                            <div className="max-h-52 overflow-y-auto">
                              <table className="w-full text-[11px] font-mono">
                                <thead className="text-[10px] text-zinc-500 uppercase border-b border-zinc-800">
                                  <tr>
                                    <th className="py-1 text-left">Queda</th>
                                    <th className="py-1 text-left">Retorno</th>
                                    <th className="py-1 text-right">Duração</th>
                                    <th className="py-1 text-left pl-3">Causa</th>
                                    <th className="py-1 text-left">PON</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-zinc-900">
                                  {visibleDrops.map((d) => (
                                    <tr key={d.id} className="hover:bg-zinc-900/50">
                                      <td className="py-1 text-zinc-200">{new Date(d.droppedAt).toLocaleString('pt-BR')}</td>
                                      <td className="py-1 text-zinc-400">
                                        {d.recoveredAt ? new Date(d.recoveredAt).toLocaleString('pt-BR') : <span className="text-rose-400">Offline</span>}
                                      </td>
                                      <td className="py-1 text-right text-amber-300">{formatDurationPt(d.durationSec)}</td>
                                      <td className="py-1 pl-3 text-zinc-300">{d.cause || 'pendente'}</td>
                                      <td className="py-1 text-zinc-500">{d.iface}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                          );
                        })()}

                        {fullHistory.findings && fullHistory.findings.length > 0 && (
                          <div className="p-3 rounded-lg bg-black border border-zinc-800 space-y-1.5">
                            <div className="text-[11px] font-semibold text-zinc-200">
                              Achados Autônomos SQL ({fullHistory.findings.length})
                            </div>
                            <div className="space-y-1">
                              {fullHistory.findings.map((f: any, idx: number) => (
                                <div key={f.id || idx} className="px-2.5 py-1.5 rounded bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2 text-[11px]">
                                  <span className="text-zinc-200 truncate">{f.title}</span>
                                  <span className={`font-mono text-[10px] uppercase shrink-0 ${f.state === 'resolved' ? 'text-emerald-400' : 'text-amber-300'}`}>
                                    {f.state}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {tab === 'optical' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-black border border-zinc-800 rounded-lg px-3 py-2">
                      <div className="text-[11px] text-zinc-400">
                        <InfoTip term="delta ao vivo">
                          <span className="font-medium text-zinc-200">Comparação ao Vivo dos Contadores</span>
                        </InfoTip>
                        {prevPerf ? (
                          <span className="ml-2 font-mono text-[10px] text-emerald-300">
                            Delta ativo (comparado com leitura anterior)
                          </span>
                        ) : (
                          <span className="ml-2 text-[10px] text-zinc-500">
                            Clique para medir se os erros ou pacotes estão variando agora na OLT.
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={handleDeltaCompare}
                        disabled={loading}
                        className="px-2.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                        <span>Comparar Agora (Delta ao Vivo)</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono">
                      {(() => {
                        const counters = perf?.counters || [];
                        const totalByKey = new Map<string, number>();
                        for (const item of counters) {
                          const k = item.name.trim().toLowerCase();
                          totalByKey.set(k, (totalByKey.get(k) || 0) + 1);
                        }
                        const seenByKey = new Map<string, number>();
                        return counters.map((c, idx) => {
                          const k = c.name.trim().toLowerCase();
                          const occ = (seenByKey.get(k) || 0) + 1;
                          seenByKey.set(k, occ);
                          const displayName = (totalByKey.get(k) || 0) > 1 ? `${c.name} (${occ})` : c.name;
                          const numVal = parseCounterNum(c.value);
                          const isBerOnly = /^ber\s+reported$/i.test(c.name.trim());
                          const isErr = isBerOnly
                            ? Boolean(hasPhyPonErrors && numVal && numVal > 0) || Boolean(numVal && numVal > 10)
                            : /error|unreceived|uncorrected|rdi/i.test(c.name) && Boolean(numVal && numVal > 0);

                          let deltaVal: number | null = null;
                          if (prevPerf && prevPerf.counters[idx] && prevPerf.counters[idx].name === c.name) {
                            const prevNum = parseCounterNum(prevPerf.counters[idx].value);
                            if (numVal !== null && prevNum !== null) {
                              deltaVal = numVal - prevNum;
                            }
                          }

                          return (
                            <div key={idx} className="p-2.5 rounded-lg bg-black border border-zinc-800 flex flex-col">
                              <InfoTip term={c.name} value={c.value} className="w-full justify-between">
                                <span className="text-[10px] text-zinc-500 truncate">{displayName}</span>
                              </InfoTip>
                              <div className="flex items-baseline justify-between gap-2 mt-0.5">
                                <span className={`text-sm font-semibold ${isErr ? 'text-amber-300' : 'text-zinc-100'}`}>
                                  {c.value}
                                </span>
                                {deltaVal !== null && (
                                  <span
                                    className={`text-[10px] px-1.5 rounded ${
                                      deltaVal === 0
                                        ? 'bg-emerald-500/10 text-emerald-400'
                                        : /error|unreceived|uncorrected|rdi/i.test(c.name)
                                        ? 'bg-amber-500/20 text-amber-300 font-semibold'
                                        : 'bg-sky-500/15 text-sky-300'
                                    }`}
                                  >
                                    {deltaVal >= 0 ? `+${deltaVal}` : deltaVal}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                )}

                {tab === 'tcont' && (
                  <div className="space-y-4">
                    <div>
                      <h5 className="text-[11px] uppercase tracking-wider text-zinc-500 mb-2">
                        <InfoTip term="alloc id">
                          <span>Alloc IDs (T-CONT / Banda Alocada)</span>
                        </InfoTip>
                      </h5>
                      <div className="overflow-x-auto border border-zinc-800 rounded-lg">
                        <table className="w-full text-left border-collapse font-mono">
                          <thead className="bg-black text-[10px] text-zinc-500 border-b border-zinc-800">
                            <tr>
                              <th className="py-2 px-3">Alloc ID</th>
                              <th className="py-2 px-3">Tipo</th>
                              <th className="py-2 px-3">Fixa NRT</th>
                              <th className="py-2 px-3">Garantida</th>
                              <th className="py-2 px-3">Máxima</th>
                              <th className="py-2 px-3">Estado</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-900">
                            {(info?.allocIds || []).map((a) => (
                              <tr key={a.allocId}>
                                <td className="py-2 px-3 text-zinc-100">{a.allocId}</td>
                                <td className="py-2 px-3 text-zinc-300">{a.type}</td>
                                <td className="py-2 px-3 text-zinc-400">{a.fixedKbps}</td>
                                <td className="py-2 px-3 text-zinc-400">{a.guaranteedKbps}</td>
                                <td className="py-2 px-3 text-zinc-200">{a.maxKbps}</td>
                                <td className="py-2 px-3 text-emerald-400">{a.state}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div>
                      <h5 className="text-[11px] uppercase tracking-wider text-zinc-500 mb-2">
                        <InfoTip term="gem / port id">
                          <span>GEM Ports & Contadores RX</span>
                        </InfoTip>
                      </h5>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono">
                        {(perf?.portCounters || []).map((pc) => {
                          const prevPort = prevPerf?.portCounters.find((p) => p.portId === pc.portId);
                          const pktDelta = prevPort ? pc.rxPackets - prevPort.rxPackets : null;
                          return (
                            <div key={pc.portId} className="p-2.5 rounded-lg bg-black border border-zinc-800">
                              <div className="flex items-center justify-between">
                                <span className="text-zinc-200 font-semibold">Port ID {pc.portId}</span>
                                {pktDelta !== null && (
                                  <span className="text-[10px] px-1.5 rounded bg-sky-500/15 text-sky-300">
                                    {pktDelta >= 0 ? `+${pktDelta} pkt` : `${pktDelta} pkt`}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-zinc-400 mt-1">
                                Packets: {pc.rxPackets.toLocaleString('pt-BR')}
                              </div>
                              <div className="text-[11px] text-zinc-500">
                                Bytes: {(pc.rxBytes / (1024 * 1024)).toFixed(2)} MB
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {tab === 'macs' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-400">
                        Tabela MAC aprendida na interface <span className="font-mono text-zinc-200">{effIface}</span> (Scripts #86)
                      </span>
                      <button
                        type="button"
                        onClick={() => onRefresh(true)}
                        disabled={loading}
                        className="px-2.5 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        {loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                        <span>Buscar MAC agora (#86)</span>
                      </button>
                    </div>

                    {(data.macs || []).length === 0 ? (
                      <div className="py-10 px-4 text-center rounded-lg bg-black border border-zinc-800 space-y-2">
                        <div className="text-zinc-300 font-medium">
                          Nenhum MAC aprendido encontrado para {serial} em {effIface}.
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          Se a ONU está ACTIVE, clique em &quot;Buscar MAC agora (#86)&quot; acima ou revise o Flow Profile / VLAN Translation.
                        </div>
                      </div>
                    ) : (
                      <div className="border border-zinc-800 rounded-lg overflow-hidden">
                        <table className="w-full text-left border-collapse font-mono">
                          <thead className="bg-black text-[10px] text-zinc-500 border-b border-zinc-800">
                            <tr>
                              <th className="py-2 px-3">
                                <InfoTip term="macs aprendidos">
                                  <span>MAC Address</span>
                                </InfoTip>
                              </th>
                              <th className="py-2 px-3">VLAN</th>
                              <th className="py-2 px-3">
                                <InfoTip term="gem / port id">
                                  <span>GEM Port</span>
                                </InfoTip>
                              </th>
                              <th className="py-2 px-3">Static</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-900">
                            {data.macs.map((m, i) => (
                              <tr key={i}>
                                <td className="py-2 px-3 text-zinc-100">{m.mac}</td>
                                <td className="py-2 px-3 text-zinc-300">{m.vlan}</td>
                                <td className="py-2 px-3 text-zinc-400">{m.gemPort}</td>
                                <td className="py-2 px-3 text-zinc-400">{m.isStatic ? 'YES' : 'NO'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {tab === 'scripts' && (
                  <div className="space-y-4">
                    {/* Seletor explícito: Executar na OLT vs Executar na ONU */}
                    <div className="flex items-center gap-1.5 p-1 rounded-xl bg-black border border-zinc-800">
                      <button
                        type="button"
                        onClick={() => setScriptScope('olt')}
                        className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition ${
                          scriptScope === 'olt'
                            ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                            : 'text-zinc-500 hover:text-zinc-200'
                        }`}
                      >
                        <Server className="w-3.5 h-3.5 text-sky-400" />
                        <span>Executar na OLT ({oltName})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setScriptScope('onu')}
                        className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition ${
                          scriptScope === 'onu'
                            ? 'bg-zinc-800 text-zinc-100 shadow-sm'
                            : 'text-zinc-500 hover:text-zinc-200'
                        }`}
                      >
                        <Router className="w-3.5 h-3.5 text-emerald-400" />
                        <span>
                          Executar na ONU ({cleanIphostDisplay || onuHost || 'Sem IP Gerência'})
                        </span>
                      </button>
                    </div>

                    {scriptScope === 'olt' && (
                      <div className="space-y-4">
                        {/* Scripts de Perfil na OLT (Recomendados + Outros) */}
                        <div className="p-3.5 rounded-xl bg-black border border-zinc-800 space-y-3">
                          <div>
                            <div className="text-xs font-semibold text-zinc-100">
                              Scripts de Configuração na OLT — {detectedFamily.label}
                            </div>
                            <div className="text-[11px] text-zinc-500">
                              Aplica um perfil de serviço diretamente na ONU via CLI da OLT (mantenha o serial já provisionado).
                            </div>
                          </div>

                          {recommendedOltPresets.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] uppercase tracking-wider font-semibold text-emerald-400">
                                Recomendados para {detectedFamily.label}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                                {recommendedOltPresets.map(({ preset: pr, compat }) => {
                                  const sel = pr.id === selectedOltPreset?.id;
                                  return (
                                    <button
                                      key={pr.id}
                                      type="button"
                                      onClick={() => setSelectedOltPresetId(pr.id)}
                                      className={`text-left p-2 rounded-lg border transition ${
                                        sel
                                          ? 'bg-zinc-900 border-emerald-500/70 ring-1 ring-emerald-500/30'
                                          : 'bg-[#09090b] border-zinc-800 hover:border-zinc-700'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="font-semibold text-[11px] text-zinc-100 truncate">{pr.label}</span>
                                        {pr.voalleId && (
                                          <span className="text-[10px] font-mono text-zinc-500">#{pr.voalleId}</span>
                                        )}
                                      </div>
                                      <div className="text-[10px] text-emerald-300 mt-0.5 truncate">{compat.badge}</div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {otherOltPresets.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
                                Outros Scripts na OLT (Todos os modelos)
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                                {otherOltPresets.map(({ preset: pr, compat }) => {
                                  const sel = pr.id === selectedOltPreset?.id;
                                  return (
                                    <button
                                      key={pr.id}
                                      type="button"
                                      onClick={() => setSelectedOltPresetId(pr.id)}
                                      className={`text-left p-2 rounded-lg border transition ${
                                        sel
                                          ? 'bg-zinc-900 border-sky-500/60 ring-1 ring-sky-500/25'
                                          : 'bg-[#09090b] border-zinc-800/80 opacity-85 hover:opacity-100 hover:border-zinc-700'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="font-semibold text-[11px] text-zinc-200 truncate">{pr.label}</span>
                                        {pr.voalleId && (
                                          <span className="text-[10px] font-mono text-zinc-500">#{pr.voalleId}</span>
                                        )}
                                      </div>
                                      <div className="text-[10px] text-zinc-500 mt-0.5 truncate">{compat.badge}</div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {selectedOltPreset?.requiresMgmtIp && (
                            <div className="text-[11px] text-sky-300 bg-sky-950/20 border border-sky-500/30 rounded-lg px-2.5 py-1.5">
                              Este script envia o IP de Gerência ({mgmtIpInput || 'informe abaixo no bloco #102'}).
                            </div>
                          )}

                          <pre className="max-h-28 rounded-lg bg-[#09090b] border border-zinc-800 p-2 font-mono text-[10px] text-zinc-400 overflow-auto">
                            {oltProfileCmds.join('\n')}
                          </pre>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={oltSaveConfig}
                                onChange={(e) => setOltSaveConfig(e.target.checked)}
                              />
                              <span>Salvar na memória (copy running-config startup-config)</span>
                            </label>
                            {onExecOltScript && selectedOltPreset && (
                              <button
                                type="button"
                                onClick={() =>
                                  onExecOltScript(
                                    `${selectedOltPreset.label} — ${s?.serial || serial}`,
                                    `Confirma aplicar "${selectedOltPreset.label}" na OLT ${oltName} (${effIface})?`,
                                    oltProfileCmds,
                                    () => onRefresh(false)
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-[11px] font-semibold"
                              >
                                Aplicar Perfil na OLT
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Gerência & Recuperação na OLT (#102, enable-onu, update-status, #74) */}
                        <div className="p-3.5 rounded-xl bg-black border border-zinc-800 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-xs font-semibold text-zinc-100">
                                ONU Geral - Adicionar IP Gerencia (#102) &amp; Ações na OLT
                              </div>
                              <div className="text-[11px] text-zinc-500">
                                Atribui IP IPHOST, reabilita serial em LOS Fixa ou remove da PON ({effIface}).
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {onRequestEnableOnu && oltId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onRequestEnableOnu(oltId, effIface, s?.serial || serial, () => onRefresh(false))
                                  }
                                  className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[11px] font-medium inline-flex items-center gap-1"
                                >
                                  <Wrench className="w-3 h-3" /> Reabilitar ONU (enable-onu)
                                </button>
                              )}
                              {onRequestUpdateOnuStatus && oltId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onRequestUpdateOnuStatus(oltId, s?.serial || serial, effIface, () => onRefresh(false))
                                  }
                                  className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-[11px] inline-flex items-center gap-1"
                                >
                                  <RefreshCw className="w-3 h-3" /> Atualizar Status
                                </button>
                              )}
                              {onRemoveOnu && oltId && (
                                <button
                                  type="button"
                                  onClick={() => onRemoveOnu(oltId, effIface, s?.serial || serial)}
                                  className="px-2.5 py-1 rounded bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/40 text-rose-300 text-[11px] font-medium inline-flex items-center gap-1"
                                  title="Preset #74 — Parks - Remover ONU"
                                >
                                  <Trash2 className="w-3 h-3" /> Parks - Remover ONU (#74)
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-12 gap-2">
                            <div className="col-span-5">
                              <label className="text-[10px] text-zinc-500">IP Gerência</label>
                              <input
                                type="text"
                                value={mgmtIpInput}
                                onChange={(e) => setMgmtIpInput(e.target.value)}
                                placeholder="10.1.x.x"
                                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                              />
                            </div>
                            <div className="col-span-2">
                              <label className="text-[10px] text-zinc-500">CIDR</label>
                              <input
                                type="text"
                                value={mgmtMaskInput}
                                onChange={(e) => setMgmtMaskInput(e.target.value)}
                                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2 py-1.5 font-mono text-zinc-100 text-center"
                              />
                            </div>
                            <div className="col-span-5">
                              <label className="text-[10px] text-zinc-500">Gateway</label>
                              <input
                                type="text"
                                value={mgmtGwInput}
                                onChange={(e) => setMgmtGwInput(e.target.value)}
                                className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={mgmtSave}
                                onChange={(e) => setMgmtSave(e.target.checked)}
                              />
                              <span>Salvar configuração na OLT (copy running-config startup-config)</span>
                            </label>
                            {onExecOltScript && (
                              <button
                                type="button"
                                disabled={!/^\d+\.\d+\.\d+\.\d+$/.test(mgmtIpInput.trim())}
                                onClick={() => {
                                  const cmds = buildOltMgmt102Commands({
                                    iface: effIface,
                                    serial: s?.serial || serial,
                                    mgmtIp: mgmtIpInput.trim(),
                                    mgmtMask: mgmtMaskInput,
                                    mgmtGw: mgmtGwInput,
                                    saveConfig: mgmtSave
                                  });
                                  onExecOltScript(
                                    `ONU Geral - Adicionar IP Gerencia (#102) — ${s?.serial || serial}`,
                                    `Confirma a aplicação do IP ${mgmtIpInput.trim()}/${mgmtMaskInput || '22'} nesta ONU em ${oltName} (${effIface})?`,
                                    cmds,
                                    () => {
                                      setOnuHost(mgmtIpInput.trim());
                                      setIpAutoPulled(true);
                                      onRefresh(false);
                                    }
                                  );
                                }}
                                className="px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-[11px] font-semibold disabled:opacity-40"
                              >
                                Aplicar IP Gerência (#102)
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {scriptScope === 'onu' && (
                      <div className="p-3.5 rounded-xl bg-black border border-zinc-800 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-zinc-100">
                              Comandos Direto na ONU via SSH (IP de Gerência / IPHOST)
                            </div>
                            <div className="text-[11px] text-zinc-500">
                              Conecta direto no equipamento do cliente (não roda na OLT). Modelo: {detectedFamily.label}.
                            </div>
                          </div>
                          {ipAutoPulled && onuHost ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-mono text-emerald-300">
                              IP IPHOST puxado da OLT: {onuHost}
                            </span>
                          ) : !onuHost ? (
                            <button
                              type="button"
                              onClick={() => setScriptScope('olt')}
                              className="px-2.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[10px] text-amber-200 font-medium"
                            >
                              ONU sem IPHOST — Definir na OLT (#102) →
                            </button>
                          ) : null}
                        </div>

                        {recommendedOnuScripts.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] uppercase tracking-wider font-semibold text-emerald-400">
                              Recomendados para {detectedFamily.label}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                              {recommendedOnuScripts.map(({ script: sc, compat }) => {
                                const isSelected = sc.id === selectedOnuScript.id;
                                return (
                                  <button
                                    key={sc.id}
                                    type="button"
                                    onClick={() => setSelectedOnuScriptId(sc.id)}
                                    className={`text-left p-2.5 rounded-lg border transition ${
                                      isSelected
                                        ? 'bg-zinc-900 border-emerald-500/70 ring-1 ring-emerald-500/30'
                                        : 'bg-[#09090b] border-zinc-800 hover:border-zinc-700'
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-1.5">
                                      <span className="text-[11px] font-semibold text-zinc-100 leading-tight">
                                        {sc.label}
                                      </span>
                                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">#{sc.voalleId}</span>
                                    </div>
                                    <div className="mt-1.5">
                                      <span className="px-1.5 py-0.5 rounded text-[9px] font-medium border bg-emerald-500/15 text-emerald-300 border-emerald-500/35">
                                        {compat.badge}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {otherOnuScripts.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500">
                              {recommendedOnuScripts.length > 0
                                ? 'Outros Scripts na ONU'
                                : 'Scripts Disponíveis para Execução Direta na ONU'}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                              {otherOnuScripts.map(({ script: sc, compat }) => {
                                const isSelected = sc.id === selectedOnuScript.id;
                                return (
                                  <button
                                    key={sc.id}
                                    type="button"
                                    onClick={() => setSelectedOnuScriptId(sc.id)}
                                    className={`text-left p-2.5 rounded-lg border transition ${
                                      isSelected
                                        ? 'bg-zinc-900 border-sky-500/60 ring-1 ring-sky-500/30'
                                        : 'bg-[#09090b] border-zinc-800 hover:border-zinc-700'
                                    }`}
                                  >
                                    <div className="flex items-start justify-between gap-1.5">
                                      <span className="text-[11px] font-semibold text-zinc-100 leading-tight">
                                        {sc.label}
                                      </span>
                                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">#{sc.voalleId}</span>
                                    </div>
                                    <div className="mt-1.5">
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[9px] font-medium border ${
                                          compat.level === 'incompatible'
                                            ? 'bg-zinc-900 text-zinc-500 border-zinc-800'
                                            : 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                                        }`}
                                      >
                                        {compat.badge}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {(() => {
                          const c = getOnuScriptCompatibility(selectedOnuScript, s?.model, s?.serial || serial);
                          if (c.level !== 'incompatible') return null;
                          return (
                            <div className="px-3 py-2 rounded-lg bg-amber-950/30 border border-amber-500/40 text-[11px] text-amber-200 flex items-center gap-2">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                              <span>{c.reason}</span>
                            </div>
                          );
                        })()}

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] text-zinc-500">IP Gerência (IPHOST)</label>
                            <input
                              type="text"
                              value={onuHost}
                              onChange={(e) => {
                                setOnuHost(e.target.value);
                                setIpAutoPulled(false);
                              }}
                              placeholder="10.1.x.x"
                              className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-zinc-500">Usuário SSH ONU</label>
                            <input
                              type="text"
                              value={onuUser}
                              onChange={(e) => setOnuUser(e.target.value)}
                              className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-zinc-500">Senha SSH ONU</label>
                            <input
                              type="password"
                              value={onuPass}
                              onChange={(e) => setOnuPass(e.target.value)}
                              className="w-full mt-1 bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-zinc-100"
                            />
                          </div>
                        </div>

                        {(selectedOnuScript.id === 'voalle_88' || selectedOnuScript.id === 'voalle_98') && (
                          <div className="grid grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={pppUser}
                              onChange={(e) => setPppUser(e.target.value)}
                              placeholder="Usuário PPPoE"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                            <input
                              type="text"
                              value={pppPass}
                              onChange={(e) => setPppPass(e.target.value)}
                              placeholder="Senha PPPoE"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                            <input
                              type="text"
                              value={vlanId}
                              onChange={(e) => setVlanId(e.target.value)}
                              placeholder="VLAN (30)"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                          </div>
                        )}

                        {selectedOnuScript.id === 'voalle_90' && (
                          <input
                            type="text"
                            value={dmzIp}
                            onChange={(e) => setDmzIp(e.target.value)}
                            placeholder="IP Destino DMZ (192.168.1.100)"
                            className="w-full bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                          />
                        )}

                        {selectedOnuScript.id === 'voalle_91' && (
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-zinc-400">Regra NAT para remover:</span>
                            {['REDIR', 'DMZ'].map((r) => (
                              <button
                                key={r}
                                type="button"
                                onClick={() => setNatRuleName(r)}
                                className={`px-2 py-1 rounded text-[11px] font-mono border ${
                                  natRuleName === r
                                    ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                                    : 'bg-[#09090b] border-zinc-800 text-zinc-400'
                                }`}
                              >
                                {r}
                              </button>
                            ))}
                          </div>
                        )}

                        {selectedOnuScript.id === 'voalle_99' && (
                          <div className="grid grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={sipUser}
                              onChange={(e) => setSipUser(e.target.value)}
                              placeholder="Usuário SIP Pulse"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                            <input
                              type="text"
                              value={sipPass}
                              onChange={(e) => setSipPass(e.target.value)}
                              placeholder="Senha SIP Pulse"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                            <input
                              type="text"
                              value={sipServer}
                              onChange={(e) => setSipServer(e.target.value)}
                              placeholder="Servidor SIP (201.131.71.194)"
                              className="bg-[#09090b] border border-zinc-800 rounded-lg px-2.5 py-1.5 font-mono text-zinc-100"
                            />
                          </div>
                        )}

                        {selectedOnuScript.id === 'voalle_73' && (
                          <label className="flex items-center gap-2 text-[11px] text-amber-200 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={includeReload}
                              onChange={(e) => setIncludeReload(e.target.checked)}
                            />
                            <span>Reiniciar a ONU ao concluir (&quot;reload&quot; + &quot;y&quot; apenas para esta ONU)</span>
                          </label>
                        )}

                        <pre className="max-h-36 rounded-lg bg-[#09090b] border border-zinc-800 p-2.5 font-mono text-[10px] text-zinc-400 overflow-auto">
                          {onuScriptCmds.join('\n')}
                        </pre>

                        <div className="flex justify-end">
                          {onRequestOnuScript && (
                            <button
                              type="button"
                              disabled={!/^\d+\.\d+\.\d+\.\d+$|^[a-zA-Z0-9._-]+$/.test(onuHost.trim())}
                              onClick={() =>
                                onRequestOnuScript({
                                  host: extractCleanIpv4(onuHost) || onuHost.trim(),
                                  username: onuUser,
                                  password: onuPass,
                                  commands: onuScriptCmds,
                                  title: `${selectedOnuScript.label} (#${selectedOnuScript.voalleId}) — ${
                                    extractCleanIpv4(onuHost) || onuHost.trim()
                                  }`,
                                  allowOnuReload: Boolean(selectedOnuScript.supportsOnuReload && includeReload)
                                })
                              }
                              className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"
                            >
                              <Play className="w-3.5 h-3.5" /> Revisar &amp; Enviar para ONU
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
};
