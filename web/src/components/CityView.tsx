import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Globe,
  Lock,
  MapPin,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Wifi
} from 'lucide-react';
import type { OltDevice, OltRuntimeState, OnuMacEntry, ProvisionPreset } from '../types';
import type { OnuActionRequest } from './OnuActionModal';
import { api } from '../api';
import { ContextMenu } from './ContextMenu';
import { UnconfiguredTable } from './UnconfiguredTable';
import { InfoTip } from './InfoTip';
import { FreshnessBadge } from './FreshnessBadge';
import { CopyableMono, EthernetPortBadges, OpticalSignalMeter, notifyToast } from './PrecisionUi';
import { copyTextToClipboard } from '../utils/clipboard';
import { saveCsvToDownloads } from '../utils/csvExport';
import { formatOltCompact, formatOltLabel } from '../utils/oltDisplay';

interface CityViewProps {
  cityName: string;
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  onSelectOlt: (id: string) => void;
  onOpenNe: (id: string, subTab?: 'shelf' | 'onus' | 'unconfigured' | 'profiles' | 'traffic') => void;
  onOpenPonInNe: (id: string, iface: string, serial?: string) => void;
  onOpenSsh: (id: string) => void;
  onCollectSummary: (id: string) => void;
  onPingOlt: (id: string) => void;
  onProvisionUnconfigured: (oltId: string, iface: string, serial: string, model?: string) => void;
  onInspectOnu: (oltId: string, serial: string, iface: string) => void;
  onOpenOnuAction: (req: OnuActionRequest) => void;
  onRequestRemoveOnu: (oltId: string, iface: string, serial: string) => void;
  onRequestBatchRemove: (oltId: string, items: { iface: string; serial: string }[]) => void;
  onRequestEnableOnu?: (oltId: string, iface: string, serial: string) => void;
  onRequestRemoveDuplicatesAll?: (serial: string, keepOltId?: string, keepIface?: string) => void;
  onRequestDeduplicateAllActive?: (oltIdFilter?: string) => void;
  onRequestClearBlacklistAll?: (serial: string) => void;
  onRequestClearBlacklistBatch?: (items: { oltId: string; iface: string; serial: string }[]) => void;
  onRequestResolveLosFixa?: (serial: string) => void;
  onOpenOnuScripts?: (oltId: string, serial: string, iface: string) => void;
  forcedSubTab?: 'topology' | 'query' | 'unconfigured' | 'anomalies' | 'blacklist';
  initialOpticalBand?: 'ALL' | OpticalBand;
  hideHeaderTabs?: boolean;
  unconfiguredLastAt?: string | null;
  standby?: boolean;
  isBackupMode?: boolean;
  presets?: ProvisionPreset[];
}

type OpticalBand = 'excellent' | 'good' | 'warn' | 'critical' | 'inactive';

interface GlobalOnuRow {
  olt: OltDevice;
  iface: string;
  onuIndex: number;
  serial: string;
  alias: string;
  status: string;
  powerLevelDbm: number | null;
  rssiDbm: number | null;
  flowProfile: string;
  vlanProfiles: Record<string, string>;
  ethernetProfiles: Record<string, string>;
  iphost: string;
  macs: OnuMacEntry[];
  hasPortDetail: boolean;
  band: OpticalBand;
}

function classifyOptical(status: string, powerLevelDbm: number | null): OpticalBand {
  if (/INACTIVE|INVALID/i.test(status) || powerLevelDbm === null) return 'inactive';
  if (powerLevelDbm < -28 || powerLevelDbm > -7) return 'critical';
  if (powerLevelDbm < -25.5) return 'warn';
  if (powerLevelDbm < -24) return 'good';
  return 'excellent';
}

function formatKbps(kbps: number) {
  if (kbps >= 1000000) return `${(kbps / 1000000).toFixed(2)} Gbps`;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} Kbps`;
}

export const CityView: React.FC<CityViewProps> = ({
  cityName,
  olts,
  states,
  selectedOltId,
  onSelectOlt,
  onOpenNe,
  onOpenPonInNe,
  onOpenSsh,
  onCollectSummary,
  onPingOlt,
  onProvisionUnconfigured,
  onInspectOnu,
  onOpenOnuAction,
  onRequestRemoveOnu,
  onRequestBatchRemove,
  onRequestEnableOnu,
  onRequestRemoveDuplicatesAll,
  onRequestDeduplicateAllActive,
  onRequestClearBlacklistAll,
  onRequestClearBlacklistBatch,
  onRequestResolveLosFixa,
  onOpenOnuScripts,
  forcedSubTab,
  initialOpticalBand,
  hideHeaderTabs,
  unconfiguredLastAt,
  standby,
  isBackupMode = false,
  presets
}) => {
  const [subTab, setSubTab] = useState<'topology' | 'query' | 'unconfigured' | 'anomalies'>(
    forcedSubTab === 'blacklist' ? 'anomalies' : forcedSubTab || 'topology'
  );
  const [ctx, setCtx] = useState<{ x: number; y: number; olt: OltDevice } | null>(null);
  const [globalOnuCtx, setGlobalOnuCtx] = useState<{ x: number; y: number; row: GlobalOnuRow } | null>(null);
  const [anomKind, setAnomKind] = useState<'signals' | 'blacklist' | 'dup_serial' | 'dup_alias'>(
    forcedSubTab === 'blacklist' ? 'blacklist' : 'signals'
  );
  const [anomScope, setAnomScope] = useState<'all' | 'olt' | 'pon' | 'onu'>('all');
  const [anomSev, setAnomSev] = useState<'all' | 'critical' | 'warn'>('all');
  const [anomDiagLoading, setAnomDiagLoading] = useState(false);
  const [anomDiagData, setAnomDiagData] = useState<{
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
  } | null>(null);
  const [anomFilter, setAnomFilter] = useState('');
  const [anomOltId, setAnomOltId] = useState('ALL');
  const [blStatusFilter, setBlStatusFilter] = useState<'ALL' | 'BLOCKING' | 'RESIDUAL'>('ALL');
  const [refreshingBl, setRefreshingBl] = useState(false);
  const [blNotice, setBlNotice] = useState<string | null>(null);

  const loadAnomaliesDiagnostics = React.useCallback(async () => {
    setAnomDiagLoading(true);
    try {
      const res = await api.getAnomaliesDiagnostics({
        scope: 'all',
        severity: 'all',
        limit: 500
      });
      if (res && res.ok) {
        setAnomDiagData(res);
      }
    } catch {
    } finally {
      setAnomDiagLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'anomalies' && forcedSubTab !== 'blacklist' && anomKind === 'signals') {
      void loadAnomaliesDiagnostics();
    }
  }, [subTab, forcedSubTab, anomKind, loadAnomaliesDiagnostics]);

  // Global Query filters (UNM2000 OnuQueryTopComponent + CleanAbnormalOnuTopComponent)
  const [qText, setQText] = useState('');
  const [qOltId, setQOltId] = useState('ALL');
  const [qStatus, setQStatus] = useState('ALL');
  const [qFlow, setQFlow] = useState('ALL');
  const [qBand, setQBand] = useState<'ALL' | OpticalBand>(initialOpticalBand || 'ALL');
  const [qPage, setQPage] = useState(1);
  const [selectedGlobalKeys, setSelectedGlobalKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (forcedSubTab === 'blacklist') {
      setSubTab('anomalies');
      setAnomKind('blacklist');
    } else if (forcedSubTab) {
      setSubTab(forcedSubTab);
    }
  }, [forcedSubTab]);

  useEffect(() => {
    if (initialOpticalBand) {
      setQBand(initialOpticalBand);
      setQPage(1);
    }
  }, [initialOpticalBand]);

  const cityStats = useMemo(() => {
    let onlineOlts = 0;
    let actOnus = 0;
    let inaOnus = 0;
    let invOnus = 0;
    let totOnus = 0;
    let unconfCount = 0;
    let uplinkInKbps = 0;
    let uplinkOutKbps = 0;

    const opticalCounts: Record<OpticalBand, number> = {
      excellent: 0,
      good: 0,
      warn: 0,
      critical: 0,
      inactive: 0
    };

    const flowNamesSet = new Set<string>();
    const globalOnus: GlobalOnuRow[] = [];
    const allUnconfigured: { olt: OltDevice; iface: string; serial: string; model: string }[] = [];
    const anomalies: {
      olt: OltDevice;
      iface: string;
      serial: string;
      alias: string;
      status: string;
      rx: number | null;
      rssi: number | null;
      reason: string;
    }[] = [];

    for (const o of olts) {
      const st = states[o.id];
      if (!st) continue;
      if (st.status === 'online' || st.status === 'degraded') onlineOlts++;
      const sum = st.summary;
      if (sum) {
        for (const p of sum.ponSummary || []) {
          actOnus += p.act;
          inaOnus += p.ina;
          invOnus += p.inv;
          totOnus += p.tot;
        }
        for (const u of sum.unconfiguredOnus || []) {
          unconfCount++;
          allUnconfigured.push({ olt: o, ...u });
        }
        for (const iface of sum.interfaces || []) {
          if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(iface.iface) && iface.lineProtocol === 'up') {
            uplinkInKbps += iface.inputRateKbps;
            uplinkOutKbps += iface.outputRateKbps;
          }
        }
        for (const fp of sum.flowProfileNames || []) flowNamesSet.add(fp);
      }

      const detailByKey = new Map<string, GlobalOnuRow>();
      for (const [iface, det] of Object.entries(st.ponDetails || {})) {
        for (const u of det.onus || []) {
          const band = classifyOptical(u.status, u.powerLevelDbm);
          opticalCounts[band]++;
          if (u.flowProfile) flowNamesSet.add(u.flowProfile);

          const row: GlobalOnuRow = {
            olt: o,
            iface,
            onuIndex: u.onuIndex,
            serial: u.serial,
            alias: u.alias || '',
            status: u.status,
            powerLevelDbm: u.powerLevelDbm,
            rssiDbm: u.rssiDbm,
            flowProfile: u.flowProfile || '',
            vlanProfiles: u.vlanProfiles || {},
            ethernetProfiles: u.ethernetProfiles || {},
            iphost: u.iphost || '',
            macs: u.macs || [],
            hasPortDetail: true,
            band
          };
          detailByKey.set(`${iface}:${u.serial.toLowerCase()}`, row);
          globalOnus.push(row);

          const isIna = /INACTIVE/i.test(u.status);
          const isInv = /INVALID/i.test(u.status);
          const lowRx = u.powerLevelDbm !== null && (u.powerLevelDbm < -28 || u.powerLevelDbm > -7);
          const lowRssi = u.rssiDbm !== null && u.rssiDbm < -30;
          if (isIna || isInv || lowRx || lowRssi) {
            anomalies.push({
              olt: o,
              iface,
              serial: u.serial,
              alias: u.alias || '',
              status: u.status,
              rx: u.powerLevelDbm,
              rssi: u.rssiDbm,
              reason: isInv ? 'INVALID' : isIna ? 'INACTIVE' : lowRx ? 'Sinal RX Crítico' : 'RSSI Baixo'
            });
          }
        }
      }

      // Merge un-scanned ports from onuIndex so Global ONU Query has 100% visibility immediately
      for (const idx of sum?.onuIndex || []) {
        const key = `${idx.iface}:${idx.serial.toLowerCase()}`;
        if (!detailByKey.has(key)) {
          if (idx.flowProfile) flowNamesSet.add(idx.flowProfile);
          globalOnus.push({
            olt: o,
            iface: idx.iface,
            onuIndex: idx.onuIndex,
            serial: idx.serial,
            alias: idx.alias || '',
            status: 'ÍNDICE (Sinal pendente)',
            powerLevelDbm: null,
            rssiDbm: null,
            flowProfile: idx.flowProfile || '',
            vlanProfiles: idx.vlanProfiles || {},
            ethernetProfiles: idx.ethernetProfiles || {},
            iphost: idx.iphost || '',
            macs: [],
            hasPortDetail: false,
            band: 'inactive'
          });
        }
      }
    }

    const totalOpticalMeasured =
      opticalCounts.excellent +
      opticalCounts.good +
      opticalCounts.warn +
      opticalCounts.critical +
      opticalCounts.inactive;

    const serialLocMap = new Map<string, GlobalOnuRow[]>();
    const aliasLocMap = new Map<string, GlobalOnuRow[]>();
    for (const r of globalOnus) {
      const sKey = r.serial.trim().toLowerCase();
      if (sKey) {
        if (!serialLocMap.has(sKey)) serialLocMap.set(sKey, []);
        serialLocMap.get(sKey)!.push(r);
      }
      const aRaw = (r.alias || '').trim();
      const aKey = aRaw.toLowerCase();
      if (aKey && aKey !== '-' && aKey !== '--' && aKey.length >= 2) {
        if (!aliasLocMap.has(aKey)) aliasLocMap.set(aKey, []);
        aliasLocMap.get(aKey)!.push(r);
      }
    }

    const blacklistItems: {
      olt: OltDevice;
      iface: string;
      serial: string;
      cause: string;
      liveLocations: GlobalOnuRow[];
    }[] = [];
    for (const o of olts) {
      const bl = states[o.id]?.summary?.blacklist || [];
      for (const b of bl) {
        const sKey = (b.serial || '').trim().toLowerCase();
        const slotStr = String(b.slot || '').trim();
        const iface = slotStr.startsWith('gpon')
          ? `${slotStr}/${b.port}`
          : slotStr && b.port
            ? `gpon${slotStr}/${b.port}`
            : 'gpon';
        blacklistItems.push({
          olt: o,
          iface,
          serial: b.serial,
          cause: b.cause || 'Blacklist',
          liveLocations: sKey ? serialLocMap.get(sKey) || [] : []
        });
      }
    }

    const duplicateSerials: {
      serial: string;
      locations: GlobalOnuRow[];
    }[] = [];
    for (const [, rows] of serialLocMap.entries()) {
      const distinctLocs = new Set(rows.map((r) => `${r.olt.id}:${r.iface}`));
      if (rows.length >= 2 && distinctLocs.size >= 2) {
        duplicateSerials.push({
          serial: rows[0].serial,
          locations: rows
        });
      }
    }

    const duplicateAliases: {
      alias: string;
      locations: GlobalOnuRow[];
    }[] = [];
    for (const [, rows] of aliasLocMap.entries()) {
      const distinctOnus = new Set(rows.map((r) => `${r.olt.id}:${r.iface}:${r.serial.toLowerCase()}`));
      if (distinctOnus.size >= 2) {
        duplicateAliases.push({
          alias: rows[0].alias,
          locations: rows
        });
      }
    }

    const totalIssuesCount =
      anomalies.length + blacklistItems.length + duplicateSerials.length + duplicateAliases.length;

    return {
      onlineOlts,
      actOnus,
      inaOnus,
      invOnus,
      totOnus,
      unconfCount,
      uplinkInKbps,
      uplinkOutKbps,
      opticalCounts,
      totalOpticalMeasured,
      flowNames: Array.from(flowNamesSet).sort(),
      globalOnus,
      allUnconfigured,
      anomalies,
      blacklistItems,
      duplicateSerials,
      duplicateAliases,
      totalIssuesCount
    };
  }, [olts, states]);

  const filteredGlobalOnus = useMemo(() => {
    const q = qText.trim().toLowerCase();
    return cityStats.globalOnus.filter((r) => {
      if (qOltId !== 'ALL' && r.olt.id !== qOltId) return false;
      if (qFlow !== 'ALL' && r.flowProfile !== qFlow) return false;
      if (qBand !== 'ALL') {
        if (!r.hasPortDetail && qBand !== 'inactive') return false;
        if (r.band !== qBand) return false;
      }
      const isIna = /INACTIVE/i.test(r.status);
      const isInv = /INVALID/i.test(r.status);
      const isAct = !isIna && /^ACTIVE/i.test(r.status);
      if (qStatus === 'ACTIVE' && !isAct) return false;
      if (qStatus === 'INACTIVE' && !isIna) return false;
      if (qStatus === 'INVALID' && !isInv) return false;
      if (qStatus === 'ABNORMAL' && !isIna && !isInv) return false;
      if (qStatus === 'INDEX_ONLY' && r.hasPortDetail) return false;
      if (q) {
        const matchVlan = Object.values(r.vlanProfiles || {}).some((v) => v.toLowerCase().includes(q));
        const matchMac = r.macs.some((m) => m.mac.toLowerCase().includes(q));
        if (
          !r.serial.toLowerCase().includes(q) &&
          !r.alias.toLowerCase().includes(q) &&
          !r.iface.toLowerCase().includes(q) &&
          !r.olt.name.toLowerCase().includes(q) &&
          !r.flowProfile.toLowerCase().includes(q) &&
          !matchVlan &&
          !matchMac &&
          String(r.onuIndex) !== q
        ) {
          return false;
        }
      }
      return true;
    });
  }, [cityStats.globalOnus, qText, qOltId, qStatus, qFlow, qBand]);

  const PAGE_SIZE = 100;
  const totalPages = Math.max(1, Math.ceil(filteredGlobalOnus.length / PAGE_SIZE));
  const safePage = Math.min(qPage, totalPages);
  const pagedGlobalOnus = filteredGlobalOnus.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const checkedGlobalRows = useMemo(
    () =>
      filteredGlobalOnus.filter((r) => selectedGlobalKeys[`${r.olt.id}:${r.iface}:${r.serial}`]),
    [filteredGlobalOnus, selectedGlobalKeys]
  );

  const selectedBatchOltId = useMemo(() => {
    const ids = new Set(checkedGlobalRows.map((r) => r.olt.id));
    return ids.size === 1 ? Array.from(ids)[0] : null;
  }, [checkedGlobalRows]);

  const exportGlobalCsv = () => {
    if (filteredGlobalOnus.length === 0) return;
    void saveCsvToDownloads(
      'ParksNM_Consulta_Global_ONUs',
      ['OLT', 'Porta', 'ID', 'Alias', 'Serial', 'Status', 'PowerLevel_dBm', 'RSSI_dBm', 'FlowProfile', 'VLAN', 'Ethernet', 'MACs'],
      filteredGlobalOnus.map((u) => [
        u.olt.name,
        u.iface,
        u.onuIndex,
        u.alias,
        u.serial,
        u.status,
        u.powerLevelDbm ?? '',
        u.rssiDbm ?? '',
        u.flowProfile,
        Object.values(u.vlanProfiles || {}).join(';'),
        Object.values(u.ethernetProfiles || {}).join(';'),
        u.macs.map((m) => `${m.mac}(V${m.vlan})`).join(';')
      ])
    );
  };

  const statusBadge = (st?: OltRuntimeState) => {
    if (!st || st.status === 'checking') return { label: 'Verificando', dot: 'bg-zinc-500', text: 'text-zinc-400' };
    if (st.status === 'online') return { label: 'Online', dot: 'bg-emerald-400', text: 'text-emerald-400' };
    if (st.status === 'degraded') return { label: 'Latência', dot: 'bg-amber-400', text: 'text-amber-400' };
    return { label: 'Offline', dot: 'bg-rose-500', text: 'text-rose-400' };
  };

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* City Summary Strip */}
      <div className="px-4 py-2.5 bg-[#09090b] border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="pnm-toolbar">
          <div className="flex items-center gap-2 shrink-0">
            <Globe className="w-4 h-4 text-zinc-300" />
            <span className="text-xs font-semibold text-zinc-100">{cityName}</span>
            <FreshnessBadge
              timestamp={olts.map((o) => states[o.id]?.summary?.collectedAt || states[o.id]?.lastCheckAt).filter(Boolean).sort().reverse()[0]}
              label="Rede"
              compact
            />
          </div>

          {!hideHeaderTabs && (
            <div className="pnm-toolbar bg-black p-0.5 rounded-lg border border-zinc-800">
              <button
                onClick={() => setSubTab('topology')}
                className={`pnm-ctrl-sm rounded-md transition ${
                  subTab === 'topology' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Topologia ({olts.length})
              </button>
              <button
                onClick={() => {
                  setSubTab('query');
                  setQPage(1);
                }}
                className={`pnm-ctrl-sm rounded-md transition ${
                  subTab === 'query' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Consulta ONUs ({cityStats.globalOnus.length})
              </button>
              <button
                onClick={() => setSubTab('unconfigured')}
                className={`pnm-ctrl-sm rounded-md transition ${
                  subTab === 'unconfigured' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Desprovisionadas ({cityStats.unconfCount})
              </button>
              <button
                onClick={() => setSubTab('anomalies')}
                className={`pnm-ctrl-sm rounded-md transition ${
                  subTab === 'anomalies' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                Anomalias ({cityStats.totalIssuesCount})
              </button>
            </div>
          )}
        </div>

        <div className="hidden xl:flex items-center gap-4 text-[11px] font-mono text-zinc-400">
          <span>
            OLTs: <strong className="text-emerald-400">{cityStats.onlineOlts}</strong>/{olts.length}
          </span>
          <InfoTip term="act / ina / tot">
            <span>
              ONUs: <strong className="text-emerald-400">{cityStats.actOnus}</strong> ACT •{' '}
              <strong className="text-rose-400">{cityStats.inaOnus}</strong> INA •{' '}
              <strong className="text-amber-400">{cityStats.invOnus}</strong> INV ({cityStats.totOnus})
            </span>
          </InfoTip>
          <span className="flex items-center gap-1">
            <ArrowDownUp className="w-3 h-3 text-zinc-500" />
            RX {formatKbps(cityStats.uplinkInKbps)} / TX {formatKbps(cityStats.uplinkOutKbps)}
          </span>
        </div>
      </div>

      {/* City Optical Power Breakdown Bar (UNM2000 OpticalPowerAnalysisAction equivalent) */}
      {cityStats.totalOpticalMeasured > 0 && (
        <div className="px-4 py-1.5 bg-[#050507] border-b border-zinc-900 flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono">
          <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-md">
            <InfoTip term="power level">
              <span className="text-zinc-500 shrink-0">Potência Óptica ({cityStats.totalOpticalMeasured}):</span>
            </InfoTip>
            <div className="flex-1 h-1.5 rounded-full overflow-hidden flex" style={{ backgroundColor: 'var(--pnm-border-default)' }}>
              {[
                { key: 'excellent' as const, color: 'var(--pnm-ok)' },
                { key: 'good' as const, color: 'var(--pnm-good)' },
                { key: 'warn' as const, color: 'var(--pnm-warn)' },
                { key: 'critical' as const, color: 'var(--pnm-critical)' },
                { key: 'inactive' as const, color: 'var(--pnm-offline)' }
              ].map((seg) => {
                const pct = (cityStats.opticalCounts[seg.key] / cityStats.totalOpticalMeasured) * 100;
                return pct > 0 ? <div key={seg.key} style={{ width: `${pct}%`, backgroundColor: seg.color }} /> : null;
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { band: 'excellent', label: 'Excelente ≥-24', cls: 'text-emerald-400 border-emerald-900/60' },
                { band: 'good', label: 'Bom -25.5..-24', cls: 'text-emerald-300 border-zinc-800' },
                { band: 'warn', label: 'Atenção -28..-25.5', cls: 'text-amber-300 border-amber-900/60' },
                { band: 'critical', label: 'Crítico <-28', cls: 'text-rose-400 border-rose-900/60' },
                { band: 'inactive', label: 'INA / INV', cls: 'text-zinc-400 border-zinc-800' }
              ] as const
            ).map((b) => (
              <button
                key={b.band}
                onClick={() => {
                  setSubTab('query');
                  setQBand(b.band);
                  setQStatus('ALL');
                  setQPage(1);
                }}
                title="Clique para filtrar na Consulta Global de ONUs"
                className={`px-2 py-0.5 rounded bg-black border text-[10px] hover:bg-zinc-900 transition ${b.cls}`}
              >
                {b.label}: <strong>{cityStats.opticalCounts[b.band]}</strong>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Content */}
      {subTab === 'topology' && (
        <div className="flex-1 overflow-auto oled-grid-bg p-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 max-w-7xl mx-auto">
            {olts.map((olt) => {
              const st = states[olt.id];
              const badge = statusBadge(st);
              const isSelected = selectedOltId === olt.id;
              const sum = st?.summary;

              let act = 0;
              let ina = 0;
              let tot = 0;
              if (sum?.ponSummary) {
                for (const p of sum.ponSummary) {
                  act += p.act;
                  ina += p.ina;
                  tot += p.tot;
                }
              }

              let upIn = 0;
              let upOut = 0;
              if (sum?.interfaces) {
                for (const iface of sum.interfaces) {
                  if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(iface.iface) && iface.lineProtocol === 'up') {
                    upIn += iface.inputRateKbps;
                    upOut += iface.outputRateKbps;
                  }
                }
              }

              return (
                <div
                  key={olt.id}
                  onClick={() => onSelectOlt(olt.id)}
                  onDoubleClick={() => onOpenNe(olt.id, 'shelf')}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onSelectOlt(olt.id);
                    setCtx({ x: e.clientX, y: e.clientY, olt });
                  }}
                  className={`rounded-xl p-3.5 bg-[#09090b] border transition cursor-pointer ${
                    isSelected ? 'border-zinc-400 bg-[#111113]' : 'border-zinc-800/80 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-black border border-zinc-800 flex items-center justify-center shrink-0">
                        <Server className="w-4 h-4 text-zinc-300" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
                          <span className="text-xs font-semibold text-zinc-100 truncate">{olt.name}</span>
                          {olt.passwordLocked && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
                        </div>
                        <div className="text-[11px] font-mono text-zinc-500">
                          {olt.host}:{olt.port}
                        </div>
                      </div>
                    </div>

                    <span className={`text-[11px] font-mono ${badge.text}`}>
                      {st?.latencyMs !== null && st?.latencyMs !== undefined ? `${st.latencyMs}ms` : badge.label}
                    </span>
                  </div>

                  {/* Summary metrics */}
                  <div className="mt-3 pt-2.5 border-t border-zinc-900 space-y-1 text-[11px] font-mono text-zinc-500">
                    <div className="flex items-center justify-between">
                      <span>Disp: {st?.availabilityPct ?? 100}%</span>
                      <span>
                        {sum ? `CPU ${sum.cpu.fiveSec ?? '--'}% • RAM ${sum.memory.usedPct ?? '--'}%` : st?.sshBusy ? 'Lendo...' : 'Sem cache'}
                      </span>
                    </div>
                    {sum && (
                      <div className="flex items-center justify-between text-zinc-400">
                        <span>
                          ONUs: <strong className="text-emerald-400">{act}</strong>/
                          <strong className="text-rose-400">{ina}</strong>/{tot}
                        </span>
                        <span>
                          {upIn > 0 || upOut > 0 ? `↓${formatKbps(upIn)} ↑${formatKbps(upOut)}` : sum.uptime.uptime?.split(',')[0] || ''}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="mt-2.5 pt-2 border-t border-zinc-900/70 flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNe(olt.id, 'shelf');
                        }}
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-[10px]"
                      >
                        Abrir NE
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenNe(olt.id, 'onus');
                        }}
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-[10px]"
                      >
                        ONUs
                      </button>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSsh(olt.id);
                      }}
                      title="Terminal SSH"
                      className="p-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300"
                    >
                      <Terminal className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === 'query' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {/* Global Query & Abnormal Cleanup Toolbar */}
          <div className="px-4 py-2 bg-black border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={qText}
                  onChange={(e) => {
                    setQText(e.target.value);
                    setQPage(1);
                  }}
                  placeholder="Buscar Alias, Serial, MAC, Flow, VLAN, Porta..."
                  className="bg-[#09090b] border border-zinc-800 rounded-md pl-7 pr-2.5 py-1 text-xs text-zinc-200 w-60 focus:outline-none focus:border-zinc-600"
                />
              </div>

              <select
                value={qOltId}
                onChange={(e) => {
                  setQOltId(e.target.value);
                  setQPage(1);
                }}
                className="bg-[#09090b] border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
              >
                <option value="ALL">Todas OLTs ({olts.length})</option>
                {olts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>

              <select
                value={qStatus}
                onChange={(e) => {
                  setQStatus(e.target.value);
                  setQPage(1);
                }}
                className="bg-[#09090b] border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
              >
                <option value="ALL">Todos Status</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="INACTIVE">INACTIVE</option>
                <option value="INVALID">INVALID</option>
                <option value="ABNORMAL">Anormais (INA + INV)</option>
                <option value="INDEX_ONLY">Apenas em Índice</option>
              </select>

              <select
                value={qFlow}
                onChange={(e) => {
                  setQFlow(e.target.value);
                  setQPage(1);
                }}
                className="bg-[#09090b] border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
              >
                <option value="ALL">Todos Flow Profiles</option>
                {cityStats.flowNames.map((fp) => (
                  <option key={fp} value={fp}>
                    {fp}
                  </option>
                ))}
              </select>

              <select
                value={qBand}
                onChange={(e) => {
                  setQBand(e.target.value as 'ALL' | OpticalBand);
                  setQPage(1);
                }}
                className="bg-[#09090b] border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-300"
              >
                <option value="ALL">Todas Bandas RX</option>
                <option value="excellent">Excelente (≥ -24 dBm)</option>
                <option value="good">Bom (-25.5 a -24 dBm)</option>
                <option value="warn">Atenção (-28 a -25.5 dBm)</option>
                <option value="critical">Crítico (&lt; -28 dBm)</option>
                <option value="inactive">INA / INV / Sem Sinal</option>
              </select>

              {(qText || qOltId !== 'ALL' || qStatus !== 'ALL' || qFlow !== 'ALL' || qBand !== 'ALL') && (
                <button
                  onClick={() => {
                    setQText('');
                    setQOltId('ALL');
                    setQStatus('ALL');
                    setQFlow('ALL');
                    setQBand('ALL');
                    setQPage(1);
                  }}
                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300"
                >
                  Limpar Filtros
                </button>
              )}

              <button
                onClick={() => {
                  const firstAbnOlt =
                    qOltId !== 'ALL'
                      ? qOltId
                      : filteredGlobalOnus.find((r) => /INVALID|INACTIVE/i.test(r.status))?.olt.id;
                  if (!firstAbnOlt) return;
                  const next: Record<string, boolean> = {};
                  for (const r of filteredGlobalOnus) {
                    if (r.olt.id === firstAbnOlt && /INVALID|INACTIVE/i.test(r.status)) {
                      next[`${r.olt.id}:${r.iface}:${r.serial}`] = true;
                    }
                  }
                  setSelectedGlobalKeys(next);
                }}
                title="Seleciona INVALIDs/INACTIVEs de uma OLT por vez para limpeza segura"
                className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-amber-300"
              >
                Marcar Anormais
              </button>

              {checkedGlobalRows.length > 0 && (
                <>
                  <button
                    disabled={!selectedBatchOltId}
                    onClick={() => {
                      if (!selectedBatchOltId) return;
                      onRequestBatchRemove(
                        selectedBatchOltId,
                        checkedGlobalRows.map((r) => ({ iface: r.iface, serial: r.serial }))
                      );
                    }}
                    title={
                      selectedBatchOltId
                        ? 'Remover ONUs selecionadas em lote'
                        : 'Selecione ONUs de uma única OLT por lote'
                    }
                    className="px-2.5 py-1 rounded bg-rose-950/50 hover:bg-rose-950/70 border border-rose-900 text-rose-300 text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                  >
                    <Trash2 className="w-3 h-3" /> Remover {checkedGlobalRows.length}
                    {selectedBatchOltId ? '' : ' (1 OLT/lote)'}
                  </button>
                  <button
                    onClick={() => setSelectedGlobalKeys({})}
                    className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-400"
                  >
                    Limpar Seleção
                  </button>
                </>
              )}
            </div>

            <button
              onClick={exportGlobalCsv}
              disabled={filteredGlobalOnus.length === 0}
              className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 flex items-center gap-1 disabled:opacity-40"
            >
              <Download className="w-3 h-3" /> CSV ({filteredGlobalOnus.length})
            </button>
          </div>

          <div className="flex-1 overflow-auto">
            {pagedGlobalOnus.length === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-xs text-zinc-500">
                <Search className="w-8 h-8 text-zinc-700 mb-2" />
                <span>Nenhuma ONU encontrada para os filtros atuais.</span>
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#09090b] text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-2 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={
                          pagedGlobalOnus.length > 0 &&
                          pagedGlobalOnus.every((r) => selectedGlobalKeys[`${r.olt.id}:${r.iface}:${r.serial}`])
                        }
                        onChange={(e) => {
                          const next = { ...selectedGlobalKeys };
                          for (const r of pagedGlobalOnus) {
                            const key = `${r.olt.id}:${r.iface}:${r.serial}`;
                            if (e.target.checked) next[key] = true;
                            else delete next[key];
                          }
                          setSelectedGlobalKeys(next);
                        }}
                      />
                    </th>
                    <th className="py-2 px-2">OLT</th>
                    <th className="py-2 px-2">Porta</th>
                    <th className="py-2 px-2">ID</th>
                    <th className="py-2 px-3">Alias</th>
                    <th className="py-2 px-3">Serial</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3">Power Level</th>
                    <th className="py-2 px-3">RSSI</th>
                    <th className="py-2 px-3">Flow Profile</th>
                    <th className="py-2 px-3">VLAN</th>
                    <th className="py-2 px-3">Ethernet</th>
                    <th className="py-2 px-3">MACs</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {pagedGlobalOnus.map((r) => {
                    const key = `${r.olt.id}:${r.iface}:${r.serial}`;
                    const isIna = /INACTIVE|LOS/i.test(r.status);
                    const isInv = /INVALID/i.test(r.status);
                    const isAct = !isIna && /^ACTIVE/i.test(r.status);
                    const statusColor = isIna
                      ? 'var(--pnm-critical)'
                      : isInv
                      ? 'var(--pnm-warn)'
                      : isAct
                      ? 'var(--pnm-ok)'
                      : 'var(--pnm-text-muted)';

                    return (
                      <tr
                        key={key}
                        onDoubleClick={() => onOpenPonInNe(r.olt.id, r.iface, r.serial)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setGlobalOnuCtx({ x: e.clientX, y: e.clientY, row: r });
                        }}
                        className="pnm-row-interactive cursor-pointer"
                      >
                        <td className="py-1.5 px-3" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedGlobalKeys[key])}
                            onChange={(e) => {
                              const next = { ...selectedGlobalKeys };
                              if (e.target.checked) next[key] = true;
                              else delete next[key];
                              setSelectedGlobalKeys(next);
                            }}
                          />
                        </td>
                        <td className="py-1.5 px-2 font-semibold text-[var(--pnm-text-primary)]">{r.olt.name}</td>
                        <td className="py-1.5 px-2 font-mono pnm-num text-[var(--pnm-text-secondary)]">{r.iface}</td>
                        <td className="py-1.5 px-2 font-mono pnm-num text-[var(--pnm-text-muted)]">{r.onuIndex}</td>
                        <td className="py-1.5 px-3 text-[var(--pnm-text-primary)] font-medium">{r.alias || '--'}</td>
                        <td className="py-1.5 px-3 text-[var(--pnm-text-secondary)]">
                          <CopyableMono value={r.serial} toastLabel="Serial" />
                        </td>
                        <td className="py-1.5 px-3">
                          <span
                            className="inline-flex items-center gap-1.5 font-mono pnm-num text-[11px] whitespace-nowrap"
                            style={{ color: statusColor }}
                          >
                            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: statusColor }} />
                            {r.status}
                          </span>
                        </td>
                        <td className="py-1.5 px-3"><OpticalSignalMeter dbm={r.powerLevelDbm} compact /></td>
                        <td className="py-1.5 px-3"><OpticalSignalMeter dbm={r.rssiDbm} compact /></td>
                        <td className="py-1.5 px-3 font-mono text-[var(--pnm-text-secondary)]">{r.flowProfile || '--'}</td>
                        <td className="py-1.5 px-3 font-mono text-[var(--pnm-text-muted)]">
                          {Object.entries(r.vlanProfiles || {})
                            .map(([p, v]) => `${p}:${v}`)
                            .join(' ') || '--'}
                        </td>
                        <td className="py-1.5 px-3">
                          <EthernetPortBadges ethernetProfiles={r.ethernetProfiles} />
                        </td>
                        <td className="py-1.5 px-3 font-mono pnm-num text-[var(--pnm-text-muted)]">
                          {r.macs.length > 0 ? (
                            <CopyableMono
                              value={r.macs[0].mac}
                              label={`${r.macs[0].mac}${r.macs.length > 1 ? ` (+${r.macs.length - 1})` : ''}`}
                              toastLabel="MAC"
                            />
                          ) : (
                            '--'
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="px-4 py-1.5 bg-[#09090b] border-t border-zinc-800/80 flex items-center justify-between text-[11px] font-mono text-zinc-400">
            <span>
              Página {safePage} de {totalPages} • {filteredGlobalOnus.length} ONUs encontradas
            </span>
            <div className="flex items-center gap-1">
              <button
                disabled={safePage <= 1}
                onClick={() => setQPage((p) => Math.max(1, p - 1))}
                className="p-1 rounded bg-black border border-zinc-800 hover:bg-zinc-900 disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={safePage >= totalPages}
                onClick={() => setQPage((p) => Math.min(totalPages, p + 1))}
                className="p-1 rounded bg-black border border-zinc-800 hover:bg-zinc-900 disabled:opacity-40"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'unconfigured' && (
        <div className="flex-1 overflow-auto p-4">
          <UnconfiguredTable
            olts={olts}
            states={states}
            unconfiguredLastAt={unconfiguredLastAt}
            standby={standby}
            isBackupMode={isBackupMode}
            presets={presets}
            onProvision={onProvisionUnconfigured}
            onRequestClearBlacklistAll={onRequestClearBlacklistAll}
            onRequestRemoveDuplicatesAll={onRequestRemoveDuplicatesAll}
          />
        </div>
      )}

      {subTab === 'anomalies' && (() => {
        const qAnom = anomFilter.trim().toLowerCase();
        const isDedicatedBlacklist = forcedSubTab === 'blacklist';
        const isItemAlreadyActive = (b: { liveLocations: GlobalOnuRow[] }) =>
          b.liveLocations.some((l) => /^ACTIVE/i.test(l.status) && !/INACTIVE|INVALID/i.test(l.status));

        const blBlockingTotal = cityStats.blacklistItems.filter((b) => !isItemAlreadyActive(b)).length;
        const blResidualTotal = cityStats.blacklistItems.length - blBlockingTotal;

        const filteredSignals = cityStats.anomalies.filter(
          (a) =>
            (anomOltId === 'ALL' || a.olt.id === anomOltId) &&
            (!qAnom ||
              a.serial.toLowerCase().includes(qAnom) ||
              a.alias.toLowerCase().includes(qAnom) ||
              a.olt.name.toLowerCase().includes(qAnom) ||
              a.iface.toLowerCase().includes(qAnom) ||
              a.reason.toLowerCase().includes(qAnom))
        );
        const filteredBlacklist = cityStats.blacklistItems.filter((b) => {
          if (anomOltId !== 'ALL' && b.olt.id !== anomOltId) return false;
          const activeSomewhere = isItemAlreadyActive(b);
          if (blStatusFilter === 'BLOCKING' && activeSomewhere) return false;
          if (blStatusFilter === 'RESIDUAL' && !activeSomewhere) return false;
          if (!qAnom) return true;
          return (
            b.serial.toLowerCase().includes(qAnom) ||
            b.olt.name.toLowerCase().includes(qAnom) ||
            b.iface.toLowerCase().includes(qAnom) ||
            b.cause.toLowerCase().includes(qAnom) ||
            b.liveLocations.some((l) => l.alias.toLowerCase().includes(qAnom))
          );
        });
        const filteredDupSerials = cityStats.duplicateSerials.filter(
          (d) =>
            (anomOltId === 'ALL' || d.locations.some((l) => l.olt.id === anomOltId)) &&
            (!qAnom ||
              d.serial.toLowerCase().includes(qAnom) ||
              d.locations.some(
                (l) =>
                  l.olt.name.toLowerCase().includes(qAnom) ||
                  l.iface.toLowerCase().includes(qAnom) ||
                  l.alias.toLowerCase().includes(qAnom)
              ))
        );
        const filteredDupAliases = cityStats.duplicateAliases.filter(
          (d) =>
            (anomOltId === 'ALL' || d.locations.some((l) => l.olt.id === anomOltId)) &&
            (!qAnom ||
              d.alias.toLowerCase().includes(qAnom) ||
              d.locations.some(
                (l) =>
                  l.serial.toLowerCase().includes(qAnom) ||
                  l.olt.name.toLowerCase().includes(qAnom) ||
                  l.iface.toLowerCase().includes(qAnom)
              ))
        );

        const handleRefreshBlacklistNow = async () => {
          if (refreshingBl) return;
          setRefreshingBl(true);
          setBlNotice(null);
          try {
            const targetOlt = isBackupMode && anomOltId !== 'ALL' ? anomOltId : undefined;
            const res = await api.refreshUnconfiguredAll(targetOlt);
            if (res && !res.ok && res.message) {
              setBlNotice(res.message);
            }
          } catch {
          } finally {
            setRefreshingBl(false);
          }
        };

        return (
          <div className="flex-1 overflow-auto p-4 space-y-3">
            {blNotice && (
              <div className="px-3 py-2 rounded-lg bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200 flex items-center justify-between gap-2">
                <span>{blNotice}</span>
                <button type="button" onClick={() => setBlNotice(null)} className="text-[11px] text-amber-300 hover:text-white">
                  Fechar
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[#09090b] border border-zinc-800 rounded-xl px-3 py-2">
              {isDedicatedBlacklist ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-amber-300 flex items-center gap-1.5 mr-2">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Blacklist Geral ({cityStats.blacklistItems.length})
                  </span>
                  <button
                    onClick={() => setBlStatusFilter('ALL')}
                    className={`px-2.5 py-1 rounded-md border transition ${
                      blStatusFilter === 'ALL'
                        ? 'bg-zinc-800 border-zinc-600 text-white font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Todas ({cityStats.blacklistItems.length})
                  </button>
                  <button
                    onClick={() => setBlStatusFilter('BLOCKING')}
                    className={`px-2.5 py-1 rounded-md border transition ${
                      blStatusFilter === 'BLOCKING'
                        ? 'bg-rose-500/20 border-rose-500/50 text-rose-200 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Bloqueando Cliente / Sem Subir ({blBlockingTotal})
                  </button>
                  <button
                    onClick={() => setBlStatusFilter('RESIDUAL')}
                    className={`px-2.5 py-1 rounded-md border transition ${
                      blStatusFilter === 'RESIDUAL'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Resíduo (ONU já Ativa) ({blResidualTotal})
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    onClick={() => setAnomKind('signals')}
                    className={`px-2.5 py-1 rounded-md border transition flex items-center gap-1.5 ${
                      anomKind === 'signals'
                        ? 'bg-rose-500/15 border-rose-500/40 text-rose-300 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <AlertTriangle className="w-3 h-3" />
                    Diagnóstico 3 Camadas ({anomDiagData?.summary?.total ?? cityStats.anomalies.length})
                  </button>
                  <button
                    onClick={() => setAnomKind('blacklist')}
                    className={`px-2.5 py-1 rounded-md border transition flex items-center gap-1.5 ${
                      anomKind === 'blacklist'
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <ShieldAlert className="w-3 h-3" />
                    Blacklist ({cityStats.blacklistItems.length})
                  </button>
                  <button
                    onClick={() => setAnomKind('dup_serial')}
                    className={`px-2.5 py-1 rounded-md border transition flex items-center gap-1.5 ${
                      anomKind === 'dup_serial'
                        ? 'bg-purple-500/15 border-purple-500/40 text-purple-300 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Server className="w-3 h-3" />
                    Em Outra OLT / Duplicadas ({cityStats.duplicateSerials.length})
                  </button>
                  <button
                    onClick={() => setAnomKind('dup_alias')}
                    className={`px-2.5 py-1 rounded-md border transition flex items-center gap-1.5 ${
                      anomKind === 'dup_alias'
                        ? 'bg-sky-500/15 border-sky-500/40 text-sky-300 font-semibold'
                        : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Wifi className="w-3 h-3" />
                    Alias Duplicado ({cityStats.duplicateAliases.length})
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={anomOltId}
                  onChange={(e) => setAnomOltId(e.target.value)}
                  className="bg-black border border-zinc-800 rounded-md px-2.5 py-1 text-[11px] text-zinc-200"
                >
                  <option value="ALL">Todas OLTs ({olts.length})</option>
                  {olts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {formatOltLabel(o)}
                    </option>
                  ))}
                </select>
                <div className="relative min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={anomFilter}
                    onChange={(e) => setAnomFilter(e.target.value)}
                    placeholder="Filtrar serial, cliente, OLT..."
                    className="w-full pl-8 pr-3 py-1 rounded-md bg-black border border-zinc-800 text-[11px] text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-zinc-600"
                  />
                </div>
                {anomKind === 'blacklist' && (
                  <button
                    type="button"
                    disabled={refreshingBl}
                    onClick={handleRefreshBlacklistNow}
                    className="px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${refreshingBl ? 'animate-spin text-sky-400' : 'text-zinc-400'}`} />
                    <span>{refreshingBl ? 'Lendo 12 OLTs...' : 'Atualizar Blacklists'}</span>
                  </button>
                )}
              </div>
            </div>

            {anomKind === 'signals' && (() => {
              const diagItemsRaw =
                anomDiagData?.items && anomDiagData.items.length > 0
                  ? anomDiagData.items
                  : filteredSignals.map((a, idx) => ({
                      id: `fallback:${a.olt.id}:${a.iface}:${a.serial}:${idx}`,
                      scope: 'onu' as const,
                      severity: /INACTIVE|CRÍTICO|Baixo/i.test(a.reason) ? ('critical' as const) : ('warn' as const),
                      category: 'onu_signal',
                      oltId: a.olt.id,
                      oltName: formatOltLabel(a.olt),
                      iface: a.iface,
                      serial: a.serial,
                      alias: a.alias || '',
                      title: `${a.reason} — ${a.alias || a.serial}`,
                      whatHappened: `ONU ${a.serial}${a.alias ? ` (${a.alias})` : ''} na ${a.iface} com ${a.reason}.`,
                      probableCause: /INACTIVE/i.test(a.status)
                        ? 'Falta de energia no cliente ou perda de sinal óptico.'
                        : 'Atenuação de fibra, conector sujo/dobrado ou cadastro pendente.',
                      recommendedAction: 'Inspecionar ONU e copiar diagnóstico traduzido para OS se precisar de campo.',
                      metrics: [
                        { label: 'RX', value: a.rx !== null ? `${a.rx.toFixed(2)} dBm` : '--', tone: 'critical' },
                        { label: 'RSSI', value: a.rssi !== null ? `${a.rssi.toFixed(2)} dBm` : '--', tone: 'warn' }
                      ]
                    }));

              const byScopeCounts = anomDiagData?.summary?.byScope || {
                olt: diagItemsRaw.filter((i) => i.scope === 'olt').length,
                pon: diagItemsRaw.filter((i) => i.scope === 'pon').length,
                onu: diagItemsRaw.filter((i) => i.scope === 'onu').length
              };

              const visibleAnomalies = diagItemsRaw.filter((it) => {
                if (anomScope !== 'all' && it.scope !== anomScope) return false;
                if (anomSev !== 'all' && it.severity !== anomSev) return false;
                if (anomOltId !== 'ALL' && it.oltId !== anomOltId) return false;
                if (qAnom) {
                  const hay = `${it.title} ${it.whatHappened} ${it.oltName} ${it.iface || ''} ${it.serial || ''} ${it.alias || ''}`.toLowerCase();
                  if (!hay.includes(qAnom)) return false;
                }
                return true;
              });

              const scopeBadgeLabel = (sc: 'olt' | 'pon' | 'onu') =>
                sc === 'olt' ? 'OLT' : sc === 'pon' ? 'PORTA GPON' : 'ONU';

              const scopeBadgeClass = (sc: 'olt' | 'pon' | 'onu') =>
                sc === 'olt'
                  ? 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                  : sc === 'pon'
                  ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                  : 'bg-zinc-800/80 text-zinc-200 border-zinc-700';

              const copyAnomalySummary = async (it: (typeof visibleAnomalies)[number]) => {
                const text = [
                  `[${scopeBadgeLabel(it.scope)}] ${it.title}`,
                  `Local: ${it.oltName}${it.iface ? ` • ${it.iface}` : ''}${it.serial ? ` • Serial: ${it.serial}` : ''}${it.alias ? ` (${it.alias})` : ''}`,
                  `Situação: ${it.whatHappened}`,
                  `Causa Provável: ${it.probableCause}`,
                  `Ação Recomendada: ${it.recommendedAction}`
                ].join('\n');
                const ok = await copyTextToClipboard(text);
                notifyToast(ok ? 'Resumo da anomalia copiado' : 'Falha ao copiar', ok ? 'ok' : 'warn');
              };

              return (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#09090b] border border-zinc-800/80 rounded-xl px-3 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: `Tudo (${diagItemsRaw.length})` },
                          { id: 'olt', label: `OLTs (${byScopeCounts.olt})` },
                          { id: 'pon', label: `Portas GPON (${byScopeCounts.pon})` },
                          { id: 'onu', label: `ONUs (${byScopeCounts.onu})` }
                        ] as const
                      ).map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => setAnomScope(sc.id)}
                          className={`px-2.5 py-1 rounded-md border transition ${
                            anomScope === sc.id
                              ? 'pnm-btn-primary border-transparent'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {sc.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          { id: 'all', label: 'Todas gravidades' },
                          { id: 'critical', label: 'Críticas' },
                          { id: 'warn', label: 'Atenção' }
                        ] as const
                      ).map((sv) => (
                        <button
                          key={sv.id}
                          type="button"
                          onClick={() => setAnomSev(sv.id)}
                          className={`px-2 py-1 rounded-md border transition ${
                            anomSev === sv.id
                              ? 'bg-zinc-800 border-zinc-600 text-white font-semibold'
                              : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {sv.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => void loadAnomaliesDiagnostics()}
                        disabled={anomDiagLoading}
                        className="px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${anomDiagLoading ? 'animate-spin' : ''}`} />
                        <span>{anomDiagLoading ? 'Analisando...' : 'Reanalisar'}</span>
                      </button>
                    </div>
                  </div>

                  {visibleAnomalies.length === 0 ? (
                    <div className="h-56 flex flex-col items-center justify-center text-xs text-zinc-500 border border-zinc-800/60 rounded-xl bg-[#09090b]">
                      <AlertTriangle className="w-8 h-8 text-zinc-700 mb-2" />
                      <span>Nenhuma anomalia encontrada para os filtros selecionados.</span>
                    </div>
                  ) : (
                    <div className="border border-zinc-800 rounded-xl overflow-hidden bg-[#09090b] divide-y">
                      {visibleAnomalies.map((it) => {
                        const sevDot =
                          it.severity === 'critical'
                            ? 'var(--pnm-critical)'
                            : it.severity === 'warn'
                            ? 'var(--pnm-warn)'
                            : 'var(--pnm-good)';
                        return (
                          <div
                            key={it.id}
                            className="p-3 hover:bg-zinc-900/35 transition flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                          >
                            <div className="space-y-1.5 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: sevDot }}
                                />
                                <span
                                  className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase tracking-wider ${scopeBadgeClass(
                                    it.scope
                                  )}`}
                                >
                                  {scopeBadgeLabel(it.scope)}
                                </span>
                                <span className="text-xs font-semibold text-zinc-100">{it.title}</span>
                                <span className="text-[11px] font-mono text-zinc-400">
                                  {it.oltName}
                                  {it.iface ? ` • ${it.iface}` : ''}
                                  {it.serial ? ` • ${it.serial}` : ''}
                                </span>
                                {Array.isArray(it.metrics) &&
                                  it.metrics.map((m, mIdx) => (
                                    <span
                                      key={mIdx}
                                      className="px-1.5 py-0.5 rounded bg-black border border-zinc-800 text-[10px] font-mono pnm-num text-zinc-300"
                                    >
                                      {m.label}: <strong>{m.value}</strong>
                                    </span>
                                  ))}
                              </div>
                              <div className="text-[11px] text-zinc-300 leading-relaxed grid grid-cols-1 md:grid-cols-3 gap-x-4 gap-y-1 pl-4">
                                <div>
                                  <span className="text-zinc-500 font-semibold">Situação: </span>
                                  {it.whatHappened}
                                </div>
                                <div>
                                  <span className="text-zinc-500 font-semibold">Causa provável: </span>
                                  {it.probableCause}
                                </div>
                                <div>
                                  <span className="text-zinc-500 font-semibold">O que fazer: </span>
                                  <span className="text-zinc-100">{it.recommendedAction}</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full pl-4 lg:pl-0">
                              <button
                                type="button"
                                onClick={() => void copyAnomalySummary(it)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                                title="Copiar diagnóstico mastigado"
                              >
                                <Copy className="w-3 h-3" /> Copiar
                              </button>
                              {it.scope === 'olt' && (
                                <button
                                  type="button"
                                  onClick={() => onOpenNe(it.oltId, 'shelf')}
                                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                                >
                                  <Server className="w-3 h-3" /> Abrir Chassi
                                </button>
                              )}
                              {it.iface && (
                                <button
                                  type="button"
                                  onClick={() => onOpenPonInNe(it.oltId, it.iface!, it.serial)}
                                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                                >
                                  <Radio className="w-3 h-3" /> Abrir Porta
                                </button>
                              )}
                              {it.serial && it.iface && (
                                <button
                                  type="button"
                                  onClick={() => onInspectOnu(it.oltId, it.serial!, it.iface!)}
                                  className="pnm-btn-primary px-2 py-1 text-[10px] inline-flex items-center gap-1"
                                >
                                  <Eye className="w-3 h-3" /> Inspecionar ONU
                                </button>
                              )}
                              {it.serial && onRequestResolveLosFixa && it.category === 'onu_offline' && (
                                <button
                                  type="button"
                                  onClick={() => onRequestResolveLosFixa(it.serial!)}
                                  className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[10px] text-amber-200 inline-flex items-center gap-1"
                                >
                                  <RotateCcw className="w-3 h-3" /> Resolver LOS
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {anomKind === 'blacklist' && (
              filteredBlacklist.length === 0 ? (
                <div className="h-56 flex flex-col items-center justify-center text-xs text-zinc-500 border border-zinc-800/60 rounded-xl bg-[#09090b]">
                  <ShieldAlert className="w-8 h-8 text-zinc-700 mb-2" />
                  <span>Nenhuma ONU listada na Blacklist das OLTs ativas desta cidade.</span>
                </div>
              ) : (
                <div className="border border-zinc-800 rounded-xl overflow-hidden bg-[#09090b]">
                  <div className="px-4 py-2.5 bg-black border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-zinc-400">
                      Exibindo <strong className="text-zinc-100">{filteredBlacklist.length}</strong> registro(s) de Blacklist nas OLTs ativas.
                    </span>
                    {onRequestClearBlacklistBatch && filteredBlacklist.length > 0 && (
                      <button
                        onClick={() =>
                          onRequestClearBlacklistBatch(
                            filteredBlacklist.map((b) => ({
                              oltId: b.olt.id,
                              iface: b.iface,
                              serial: b.serial
                            }))
                          )
                        }
                        className="px-3 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-[11px] font-semibold text-emerald-200 inline-flex items-center gap-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Remover Todas da Blacklist ({filteredBlacklist.length})
                      </button>
                    )}
                  </div>
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-black text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                      <tr>
                        <th className="py-2.5 px-4">OLT / Porta</th>
                        <th className="py-2.5 px-3">Serial</th>
                        <th className="py-2.5 px-3">Causa na Blacklist</th>
                        <th className="py-2.5 px-3">Onde Provisionada Agora</th>
                        <th className="py-2.5 px-4 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900">
                      {filteredBlacklist.map((b, i) => (
                        <tr key={`${b.olt.id}-${b.iface}-${b.serial}-${i}`} className="hover:bg-zinc-900/50">
                          <td className="py-2 px-4 font-mono text-zinc-200">
                            {formatOltCompact(b.olt)} • {b.iface}
                          </td>
                          <td className="py-2 px-3 font-mono text-zinc-100">{b.serial}</td>
                          <td className="py-2 px-3">
                            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[10px]">
                              {b.cause}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-[11px]">
                            {b.liveLocations.length === 0 ? (
                              <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-[10px]">
                                BLOQUEADA / SEM SUBIR
                              </span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1">
                                {isItemAlreadyActive(b) ? (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-mono text-[10px]">
                                    JÁ ATIVA (Resíduo)
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-300 font-mono text-[10px]">
                                    OFFLINE / BLOQUEADA
                                  </span>
                                )}
                                {b.liveLocations.map((loc, idx) => (
                                    <button
                                      key={idx}
                                      onClick={() => onOpenPonInNe(loc.olt.id, loc.iface, loc.serial)}
                                      className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 font-mono text-[10px] text-zinc-200"
                                    >
                                      {formatOltCompact(loc.olt)} • {loc.iface} ({loc.alias || loc.status})
                                    </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-4 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                onClick={() => onInspectOnu(b.olt.id, b.serial, b.iface)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-200 inline-flex items-center gap-1"
                              >
                                <Eye className="w-3 h-3" /> Inspecionar
                              </button>
                              {onRequestResolveLosFixa && (
                                <button
                                  onClick={() => onRequestResolveLosFixa(b.serial)}
                                  title="Workflow Guiado LOS Fixa em todas as OLTs + blacklists"
                                  className="px-2 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-[10px] font-semibold text-amber-200 inline-flex items-center gap-1"
                                >
                                  <RotateCcw className="w-3 h-3" /> LOS Fixa Guiado
                                </button>
                              )}
                              {onRequestEnableOnu && (
                                <button
                                  onClick={() => onRequestEnableOnu(b.olt.id, b.iface, b.serial)}
                                  className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[10px] text-emerald-300 inline-flex items-center gap-1"
                                >
                                  <RotateCcw className="w-3 h-3" /> Reabilitar nesta OLT
                                </button>
                              )}
                              {onRequestClearBlacklistAll && (
                                <button
                                  onClick={() => onRequestClearBlacklistAll(b.serial)}
                                  className="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[10px] text-amber-200"
                                >
                                  Limpar em todas OLTs
                                </button>
                              )}
                              <button
                                onClick={() => onOpenPonInNe(b.olt.id, b.iface, b.serial)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-300"
                              >
                                Abrir PON
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {anomKind === 'dup_serial' && (() => {
              const safeDupItems = filteredDupSerials.filter((d) => {
                const activeCount = d.locations.filter(
                  (l) => /^ACTIVE/i.test(l.status) && !/INACTIVE|INVALID/i.test(l.status)
                ).length;
                return activeCount === 1;
              });
              const ambiguousCount = filteredDupSerials.length - safeDupItems.length;
              return filteredDupSerials.length === 0 ? (
                <div className="h-56 flex flex-col items-center justify-center text-xs text-zinc-500 border border-zinc-800/60 rounded-xl bg-[#09090b]">
                  <Server className="w-8 h-8 text-zinc-700 mb-2" />
                  <span>Nenhum serial duplicado entre OLTs / PONs no cache ativo.</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#09090b] border border-zinc-800 text-xs">
                    <div className="text-zinc-300">
                      <strong className="text-emerald-300">{safeDupItems.length}</strong> serial(is) com exatamente 1 ONU{' '}
                      <strong>ATIVA</strong> segura para limpeza em massa
                      {ambiguousCount > 0 && (
                        <span className="text-zinc-400">
                          {' '}
                          • <strong>{ambiguousCount}</strong> ambíguo(s) serão preservados para revisão manual
                        </span>
                      )}
                    </div>
                    {onRequestDeduplicateAllActive && safeDupItems.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onRequestDeduplicateAllActive(anomOltId)}
                        className="pnm-btn-primary px-3 py-1.5 text-[11px] inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Desduplicar Todas e Manter Apenas Ativas ({safeDupItems.length})
                      </button>
                    )}
                  </div>
                  {filteredDupSerials.map((d) => {
                    const keepPrimary =
                      d.locations.find((l) => /^ACTIVE/i.test(l.status) && !/INACTIVE|INVALID/i.test(l.status)) ||
                      d.locations[0];
                    return (
                    <div key={d.serial} className="border border-purple-500/30 rounded-xl bg-[#09090b] p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-sm text-purple-300">{d.serial}</span>
                          <span className="px-2 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-[10px] text-purple-200 font-mono">
                            {d.locations.length} locais
                          </span>
                        </div>
                        {onRequestRemoveDuplicatesAll && keepPrimary && (
                          <button
                            onClick={() =>
                              onRequestRemoveDuplicatesAll(d.serial, keepPrimary.olt.id, keepPrimary.iface)
                            }
                            className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-[10px] font-semibold text-rose-200 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" /> Remover duplicatas das outras OLTs (manter {keepPrimary.olt.name} {keepPrimary.iface})
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {d.locations.map((loc, idx) => (
                          <div
                            key={`${loc.olt.id}-${loc.iface}-${idx}`}
                            className="p-2.5 rounded-lg bg-black border border-zinc-800 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-zinc-100 truncate">
                                {loc.olt.name} • {loc.iface} (ONU {loc.onuIndex})
                              </div>
                              <div className="text-[11px] text-zinc-400 truncate">
                                Alias: <strong className="text-zinc-200">{loc.alias || '--'}</strong> • Status:{' '}
                                <span className={/INACTIVE|INVALID/i.test(loc.status) ? 'text-rose-400' : 'text-emerald-400'}>
                                  {loc.status}
                                </span>
                                {loc.powerLevelDbm !== null ? ` • RX ${loc.powerLevelDbm.toFixed(2)} dBm` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => onInspectOnu(loc.olt.id, loc.serial, loc.iface)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                              >
                                Inspecionar
                              </button>
                              {onRequestRemoveDuplicatesAll && (
                                <button
                                  onClick={() => onRequestRemoveDuplicatesAll(d.serial, loc.olt.id, loc.iface)}
                                  title="Manter apenas este local e remover de todas as outras OLTs"
                                  className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-emerald-300"
                                >
                                  Manter esta
                                </button>
                              )}
                              <button
                                onClick={() => onOpenPonInNe(loc.olt.id, loc.iface, loc.serial)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300"
                              >
                                Abrir PON
                              </button>
                              <button
                                onClick={() => onRequestRemoveOnu(loc.olt.id, loc.iface, loc.serial)}
                                title="Remover duplicata desta PON (#74)"
                                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[10px] text-rose-300 inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" /> Remover
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    );
                  })}
                </div>
              );
            })()}

            {anomKind === 'dup_alias' && (
              filteredDupAliases.length === 0 ? (
                <div className="h-56 flex flex-col items-center justify-center text-xs text-zinc-500 border border-zinc-800/60 rounded-xl bg-[#09090b]">
                  <Wifi className="w-8 h-8 text-zinc-700 mb-2" />
                  <span>Nenhum alias duplicado encontrado nas OLTs ativas.</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredDupAliases.map((d) => (
                    <div key={d.alias} className="border border-sky-500/30 rounded-xl bg-[#09090b] p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-sky-300">{d.alias}</span>
                        <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] text-sky-200 font-mono">
                          {d.locations.length} ONUs
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {d.locations.map((loc, idx) => (
                          <div
                            key={`${loc.olt.id}-${loc.iface}-${loc.serial}-${idx}`}
                            className="p-2.5 rounded-lg bg-black border border-zinc-800 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-zinc-100 truncate">
                                {loc.olt.name} • {loc.iface} • {loc.serial}
                              </div>
                              <div className="text-[11px] text-zinc-400">
                                Status:{' '}
                                <span className={/INACTIVE|INVALID/i.test(loc.status) ? 'text-rose-400' : 'text-emerald-400'}>
                                  {loc.status}
                                </span>
                                {loc.powerLevelDbm !== null ? ` • RX ${loc.powerLevelDbm.toFixed(2)} dBm` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => onInspectOnu(loc.olt.id, loc.serial, loc.iface)}
                                className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                              >
                                Inspecionar
                              </button>
                              <button
                                onClick={() => onRequestRemoveOnu(loc.olt.id, loc.iface, loc.serial)}
                                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-[10px] text-rose-300 inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3 h-3" /> Remover
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        );
      })()}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            {
              label: `Abrir NE Manager (${ctx.olt.name})`,
              icon: <Server className="w-3.5 h-3.5" />,
              onClick: () => onOpenNe(ctx.olt.id, 'shelf')
            },
            {
              label: 'Gerenciar ONUs & Sinais',
              icon: <Radio className="w-3.5 h-3.5" />,
              onClick: () => onOpenNe(ctx.olt.id, 'onus')
            },
            {
              label: 'Profiles, VLANs & Blacklist',
              icon: <Activity className="w-3.5 h-3.5" />,
              onClick: () => onOpenNe(ctx.olt.id, 'profiles')
            },
            {
              label: 'Atualizar Resumo (SSH)',
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              divider: true,
              onClick: () => onCollectSummary(ctx.olt.id)
            },
            {
              label: 'Ping ICMP / TCP Agora',
              icon: <Wifi className="w-3.5 h-3.5" />,
              onClick: () => onPingOlt(ctx.olt.id)
            },
            {
              label: 'Abrir Terminal SSH',
              icon: <Terminal className="w-3.5 h-3.5" />,
              divider: true,
              onClick: () => onOpenSsh(ctx.olt.id)
            }
          ]}
        />
      )}

      {globalOnuCtx && (
        <ContextMenu
          x={globalOnuCtx.x}
          y={globalOnuCtx.y}
          onClose={() => setGlobalOnuCtx(null)}
          items={[
            {
              label: `Inspecionar Diagnóstico (${globalOnuCtx.row.serial})`,
              icon: <Eye className="w-3.5 h-3.5" />,
              onClick: () =>
                onInspectOnu(globalOnuCtx.row.olt.id, globalOnuCtx.row.serial, globalOnuCtx.row.iface)
            },
            {
              label: `Localizar na Porta (${globalOnuCtx.row.olt.name} ${globalOnuCtx.row.iface})`,
              icon: <MapPin className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenPonInNe(globalOnuCtx.row.olt.id, globalOnuCtx.row.iface, globalOnuCtx.row.serial)
            },
            {
              label: 'Editar Profile / VLAN / Alias',
              icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
              divider: true,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'edit',
                  oltId: globalOnuCtx.row.olt.id,
                  iface: globalOnuCtx.row.iface,
                  serial: globalOnuCtx.row.serial,
                  alias: globalOnuCtx.row.alias,
                  flowProfile: globalOnuCtx.row.flowProfile,
                  vlanProfile: Object.values(globalOnuCtx.row.vlanProfiles || {})[0] || '',
                  uniPort: Object.keys(globalOnuCtx.row.vlanProfiles || {})[0] || '1',
                  ethernetProfile: Object.values(globalOnuCtx.row.ethernetProfiles || {})[0] || '',
                  iphost: globalOnuCtx.row.iphost
                })
            },
            {
              label: 'Substituir ONU (Trocar Serial)',
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'replace',
                  oltId: globalOnuCtx.row.olt.id,
                  iface: globalOnuCtx.row.iface,
                  serial: globalOnuCtx.row.serial,
                  alias: globalOnuCtx.row.alias,
                  flowProfile: globalOnuCtx.row.flowProfile,
                  vlanProfile: Object.values(globalOnuCtx.row.vlanProfiles || {})[0] || '',
                  uniPort: Object.keys(globalOnuCtx.row.vlanProfiles || {})[0] || '1',
                  ethernetProfile: Object.values(globalOnuCtx.row.ethernetProfiles || {})[0] || '',
                  iphost: globalOnuCtx.row.iphost
                })
            },
            {
              label: 'Clonar Config para Nova ONU',
              icon: <Copy className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'clone',
                  oltId: globalOnuCtx.row.olt.id,
                  iface: globalOnuCtx.row.iface,
                  serial: globalOnuCtx.row.serial,
                  flowProfile: globalOnuCtx.row.flowProfile,
                  vlanProfile: Object.values(globalOnuCtx.row.vlanProfiles || {})[0] || '',
                  uniPort: Object.keys(globalOnuCtx.row.vlanProfiles || {})[0] || '1',
                  ethernetProfile: Object.values(globalOnuCtx.row.ethernetProfiles || {})[0] || ''
                })
            },
            {
              label: `Remover ONU (${globalOnuCtx.row.serial})`,
              icon: <Trash2 className="w-3.5 h-3.5" />,
              danger: true,
              divider: true,
              onClick: () =>
                onRequestRemoveOnu(globalOnuCtx.row.olt.id, globalOnuCtx.row.iface, globalOnuCtx.row.serial)
            }
          ]}
        />
      )}
    </div>
  );
};
