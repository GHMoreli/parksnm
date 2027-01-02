import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Archive,
  Copy,
  Cpu,
  Download,
  Eye,
  Fan,
  FileText,
  HardDrive,
  Layers,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Terminal,
  Thermometer,
  Trash2,
  X
} from 'lucide-react';
import type { OltDevice, OltRuntimeState, OnuIndexEntry, OnuStabilityBadge, ParksOnuRecord, ProvisionPreset } from '../types';
import type { OnuActionRequest } from './OnuActionModal';
import { PonXrayPanel } from './PonXrayPanel';
import { MicroSparkline } from './TactileHistoryCharts';
import { ContextMenu } from './ContextMenu';
import { api } from '../api';
import { saveCsvToDownloads, saveTextFileToDownloads } from '../utils/csvExport';
import { UnconfiguredTable } from './UnconfiguredTable';
import { InfoTip } from './InfoTip';
import { FreshnessBadge } from './FreshnessBadge';
import {
  CopyableMono,
  EthernetPortBadges,
  OpticalSignalMeter,
  SegmentedHealthBar,
  SkeletonRows
} from './PrecisionUi';
import { useViewportProfile } from '../hooks/useViewportProfile';
import { formatOltLabel, getOltAlias } from '../utils/oltDisplay';

export type NeSubTab = 'shelf' | 'onus' | 'unconfigured' | 'profiles' | 'traffic';

interface NeManagerViewProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  openOltIds: string[];
  activeOltId: string | null;
  subTab: NeSubTab;
  selectedIface: string;
  onSelectOltTab: (id: string) => void;
  onCloseOltTab: (id: string) => void;
  onChangeSubTab: (tab: NeSubTab) => void;
  onSelectIface: (iface: string) => void;
  onCollectSummary: (id: string) => void;
  onCollectPonPort: (id: string, iface: string) => void;
  onInspectOnu: (oltId: string, serial: string, iface: string) => void;
  onOpenOnuAction: (req: OnuActionRequest) => void;
  onRequestRemoveOnu: (oltId: string, iface: string, serial: string) => void;
  onRequestBatchRemove: (oltId: string, items: { iface: string; serial: string }[]) => void;
  onRequestEnableOnu?: (oltId: string, iface: string, serial: string) => void;
  onRequestClearBlacklistBatch?: (items: { oltId: string; iface: string; serial: string }[]) => void;
  onRequestSaveStartup: (oltId: string) => void;
  onBackupConfig: (oltId: string) => Promise<void>;
  onOpenSsh: (oltId: string) => void;
  highlightSerial?: string | null;
  onClearHighlight?: () => void;
  hideOltTabStrip?: boolean;
  unconfiguredLastAt?: string | null;
  standby?: boolean;
  pollingProfile?: 'server' | 'admin' | 'backup';
  presets?: ProvisionPreset[];
}

function fmtKbps(kbps: number) {
  if (kbps >= 1000000) return `${(kbps / 1000000).toFixed(2)} Gbps`;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} Kbps`;
}

export const NeManagerView: React.FC<NeManagerViewProps> = ({
  olts,
  states,
  openOltIds,
  activeOltId,
  subTab,
  selectedIface,
  onSelectOltTab,
  onCloseOltTab,
  onChangeSubTab,
  onSelectIface,
  onCollectSummary,
  onCollectPonPort,
  onInspectOnu,
  onOpenOnuAction,
  onRequestRemoveOnu,
  onRequestBatchRemove,
  onRequestEnableOnu,
  onRequestClearBlacklistBatch,
  onRequestSaveStartup,
  onBackupConfig,
  onOpenSsh,
  highlightSerial,
  onClearHighlight,
  hideOltTabStrip,
  unconfiguredLastAt,
  standby,
  pollingProfile,
  presets
}) => {
  const olt = olts.find((o) => o.id === activeOltId) || olts[0];
  const st = olt ? states[olt.id] : undefined;
  const sum = st?.summary;

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [ponViewMode, setPonViewMode] = useState<'table' | 'xray'>('table');
  const [stabilityBadges, setStabilityBadges] = useState<Record<string, OnuStabilityBadge>>({});
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [onuCtx, setOnuCtx] = useState<{
    x: number;
    y: number;
    iface: string;
    serial: string;
    alias?: string;
    flowProfile?: string;
    vlanProfile?: string;
    uniPort?: string;
    ethernetProfile?: string;
    iphost?: string;
  } | null>(null);
  const [portCtx, setPortCtx] = useState<{ x: number; y: number; iface: string } | null>(null);
  const [backupPreview, setBackupPreview] = useState<{ filename: string; content: string } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);

  const autoSummaryRef = useRef<Record<string, boolean>>({});
  const autoPortRef = useRef<Record<string, boolean>>({});
  const hoverPrefetchTimerRef = useRef<number | null>(null);
  const ghostPrefetchStampRef = useRef<Record<string, number>>({});
  const scrolledSerialRef = useRef<string | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  const scheduleGhostPrefetch = (targetOltId: string, targetIface: string, minAgeMs = 45000) => {
    if (!targetOltId || !targetIface || targetIface === 'ALL') return;
    const key = `${targetOltId}:${targetIface}`;
    const targetState = states[targetOltId];
    if (!targetState || targetState.status === 'offline') return;
    const existing = targetState.ponDetails?.[targetIface];
    const exTs = existing?.collectedAt ? Date.parse(existing.collectedAt) : NaN;
    if (!Number.isNaN(exTs) && Date.now() - exTs < minAgeMs) return;
    const lastReq = ghostPrefetchStampRef.current[key] || 0;
    if (Date.now() - lastReq < 30000) return;
    ghostPrefetchStampRef.current[key] = Date.now();
    void api.prefetchPon(targetOltId, targetIface).catch(() => {});
  };

  useEffect(() => {
    if (!olt || !st) return;
    if (!st.summary && !st.sshBusy && st.status !== 'offline' && !autoSummaryRef.current[olt.id]) {
      autoSummaryRef.current[olt.id] = true;
      onCollectSummary(olt.id);
    }
  }, [olt?.id, st?.summary, st?.sshBusy, st?.status]);

  useEffect(() => {
    if (!olt || !st || subTab !== 'onus' || selectedIface === 'ALL') return;
    const key = `${olt.id}:${selectedIface}`;
    if (!st.ponDetails?.[selectedIface] && !st.sshBusy && st.status !== 'offline' && !autoPortRef.current[key]) {
      autoPortRef.current[key] = true;
      onCollectPonPort(olt.id, selectedIface);
    }
    // Ghost prefetch adjacent ports (k-1 and k+1) in background for zero-spinner navigation
    const pList = (st.summary?.ponSummary || []).filter((p) => p.tot > 0);
    const idx = pList.findIndex((p) => p.iface === selectedIface);
    if (idx >= 0) {
      const t = window.setTimeout(() => {
        if (idx > 0) scheduleGhostPrefetch(olt.id, pList[idx - 1].iface, 60000);
        if (idx + 1 < pList.length) scheduleGhostPrefetch(olt.id, pList[idx + 1].iface, 60000);
      }, 600);
      return () => window.clearTimeout(t);
    }
  }, [olt?.id, subTab, selectedIface, st?.ponDetails, st?.sshBusy, st?.status]);

  useEffect(() => {
    setSelectedKeys({});
  }, [olt?.id, selectedIface, subTab]);

  useEffect(() => {
    if (highlightSerial) {
      setStatusFilter('ALL');
      scrolledSerialRef.current = null;
    }
  }, [highlightSerial]);

  const portDetail = selectedIface !== 'ALL' ? st?.ponDetails?.[selectedIface] : undefined;
  useEffect(() => {
    const serials = (portDetail?.onus || []).map((u) => u.serial).filter(Boolean);
    if (serials.length === 0) return;
    let alive = true;
    void api.getOnusStabilityBadges(serials).then((res) => {
      if (alive && res?.ok && res.badges) setStabilityBadges(res.badges);
    }).catch(() => {});
    return () => { alive = false; };
  }, [olt?.id, selectedIface, portDetail?.collectedAt]);
  const effectivePortOnus = useMemo<ParksOnuRecord[]>(() => {
    if (portDetail?.onus) return portDetail.onus;
    if (selectedIface === 'ALL') return [];
    return (sum?.onuIndex || [])
      .filter((u) => u.iface === selectedIface)
      .map((u) => ({
        onuIndex: u.onuIndex,
        serial: u.serial,
        alias: u.alias,
        iface: u.iface,
        status: st?.sshBusy ? 'LENDO SINAL...' : 'EM ÍNDICE',
        powerLevelDbm: null,
        rssiDbm: null,
        flowProfile: u.flowProfile,
        vlanProfiles: u.vlanProfiles,
        ethernetProfiles: u.ethernetProfiles,
        iphost: u.iphost,
        tr069Profile: u.tr069Profile,
        macs: []
      }));
  }, [portDetail?.onus, selectedIface, sum?.onuIndex, st?.sshBusy]);

  const ifaceMap = useMemo(() => {
    const m = new Map<string, NonNullable<typeof sum>['interfaces'] extends (infer U)[] | undefined ? U : never>();
    for (const i of sum?.interfaces || []) m.set(i.iface, i);
    return m;
  }, [sum?.interfaces]);

  const filteredPortOnus = useMemo(() => {
    const list = effectivePortOnus;
    const q = search.trim().toLowerCase();
    return list.filter((u) => {
      const isIna = /INACTIVE/i.test(u.status);
      const isAct = !isIna && /^ACTIVE/i.test(u.status);
      const isInv = /INVALID/i.test(u.status);
      const lowRx = u.powerLevelDbm !== null && u.powerLevelDbm < -28;
      if (statusFilter === 'ACTIVE' && !isAct) return false;
      if (statusFilter === 'INACTIVE' && !isIna) return false;
      if (statusFilter === 'INVALID' && !isInv) return false;
      if (statusFilter === 'CRITICAL_RX' && !lowRx) return false;
      if (
        q &&
        !u.serial.toLowerCase().includes(q) &&
        !(u.alias || '').toLowerCase().includes(q) &&
        !(u.flowProfile || '').toLowerCase().includes(q) &&
        !u.macs?.some((m) => m.mac.toLowerCase().includes(q)) &&
        String(u.onuIndex) !== q
      ) {
        return false;
      }
      return true;
    });
  }, [effectivePortOnus, search, statusFilter]);

  const filteredIndexOnus = useMemo(() => {
    const list: OnuIndexEntry[] = sum?.onuIndex || [];
    const q = search.trim().toLowerCase();
    return list.filter((u) => {
      if (
        q &&
        !u.serial.toLowerCase().includes(q) &&
        !u.alias.toLowerCase().includes(q) &&
        !u.iface.toLowerCase().includes(q) &&
        !u.flowProfile.toLowerCase().includes(q) &&
        !Object.values(u.vlanProfiles || {}).some((v) => v.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [sum?.onuIndex, search]);

  useEffect(() => {
    if (!highlightSerial || subTab !== 'onus') return;
    const key = highlightSerial.toLowerCase();
    if (scrolledSerialRef.current === key) return;
    const el = rowRefs.current[key];
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      scrolledSerialRef.current = key;
    }
  }, [highlightSerial, subTab, selectedIface, filteredPortOnus.length, filteredIndexOnus.length]);

  if (!olt) {
    return (
      <div className="h-full flex items-center justify-center text-zinc-500 text-xs">
        Selecione uma OLT na árvore lateral ou na Topologia.
      </div>
    );
  }

  const gponSfps = (sum?.sfps || []).filter((s) => s.iface.toLowerCase().startsWith('gpon'));
  const uplinkIfaces = (sum?.interfaces || []).filter((i) => /^(?:10?giga-ethernet|giga-ethernet)/i.test(i.iface));
  const viewport = useViewportProfile();

  const statusTone = (status: string) => {
    if (/INACTIVE|LOS/i.test(status)) return 'var(--pnm-critical)';
    if (/INVALID/i.test(status)) return 'var(--pnm-warn)';
    if (/^ACTIVE/i.test(status)) return 'var(--pnm-ok)';
    return 'var(--pnm-text-secondary)';
  };

  const checkedItems = filteredPortOnus
    .filter((u) => selectedKeys[`${u.iface}:${u.serial}`])
    .map((u) => ({ iface: u.iface, serial: u.serial }));

  const exportCsv = () => {
    if (filteredPortOnus.length === 0) return;
    void saveCsvToDownloads(
      `${olt.name}_${selectedIface.replace('/', '-')}_onus`,
      ['OLT', 'Porta', 'ID', 'Alias', 'Serial', 'Status', 'PowerLevel_dBm', 'RSSI_dBm', 'FlowProfile', 'VLAN', 'Ethernet', 'MACs'],
      filteredPortOnus.map((u) => [
        olt.name,
        u.iface,
        u.onuIndex,
        u.alias || '',
        u.serial,
        u.status,
        u.powerLevelDbm ?? '',
        u.rssiDbm ?? '',
        u.flowProfile || '',
        Object.values(u.vlanProfiles || {}).join(';'),
        Object.values(u.ethernetProfiles || {}).join(';'),
        (u.macs || []).map((m) => `${m.mac}(V${m.vlan})`).join(';')
      ])
    );
  };

  return (
    <div className="h-full flex flex-col bg-black overflow-hidden">
      {/* Open OLTs Tab Strip (UNM2000 NE Manager Tabs) */}
      {!hideOltTabStrip && (
        <div className="h-8 bg-[#09090b] border-b border-zinc-800/80 px-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto">
            {openOltIds.map((oid) => {
              const o = olts.find((x) => x.id === oid);
              if (!o) return null;
              const active = o.id === olt.id;
              const stItem = states[o.id];
              return (
                <div
                  key={o.id}
                  onClick={() => onSelectOltTab(o.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] cursor-pointer border shrink-0 ${
                    active ? 'bg-black border-zinc-700 text-zinc-100' : 'border-transparent text-zinc-500 hover:text-zinc-300'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      stItem?.status === 'online'
                        ? 'bg-emerald-400'
                        : stItem?.status === 'degraded'
                        ? 'bg-amber-400'
                        : 'bg-rose-500'
                    }`}
                  />
                  <span className="font-medium">{o.name}</span>
                  {openOltIds.length > 1 && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseOltTab(o.id);
                      }}
                      className="hover:text-rose-400"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <select
              value={olt.id}
              onChange={(e) => onSelectOltTab(e.target.value)}
              className="bg-black border border-zinc-800 rounded px-2 py-0.5 text-[11px] text-zinc-300"
            >
              {olts.map((o) => (
                <option key={o.id} value={o.id}>
                  {formatOltLabel(o)} ({o.host})
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* NE Header Bar + Sub-Navigation */}
      <div
        style={{
          backgroundColor: 'var(--pnm-bg-surface)',
          borderColor: 'var(--pnm-border-default)'
        }}
        className="pnm-compact-y px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor:
                  st?.status === 'offline' ? 'var(--pnm-critical)' : 'var(--pnm-ok)'
              }}
            />
            <span
              className="text-xs font-semibold text-[var(--pnm-text-primary)] truncate"
              title={formatOltLabel(olt)}
            >
              {getOltAlias(olt)}
            </span>
            {getOltAlias(olt).toUpperCase() !== olt.name.toUpperCase() && (
              <span className="text-[10px] font-mono text-[var(--pnm-text-muted)]">{olt.name}</span>
            )}
            <span className="text-[10px] font-mono pnm-num text-[var(--pnm-text-muted)]">
              {olt.host}:{olt.port}
            </span>
            <span className="hidden lg:inline text-[10px] font-mono pnm-num text-[var(--pnm-text-muted)] truncate">
              {sum?.inventory.productId ? `${sum.inventory.productId} • ` : ''}FW {sum?.version.systemVersion || '--'} • SN{' '}
              {sum?.inventory.hwSerial || '--'} • Up {sum?.uptime.uptime || '--'}
            </span>
            <FreshnessBadge
              timestamp={sum?.collectedAt || st?.lastCheckAt || st?.lastOnlineAt}
              label="Chassi"
              compact
            />
          </div>
        </div>

        <div className="w-full md:w-auto max-w-full min-w-0 flex flex-wrap items-center justify-between md:justify-end gap-2">
          <div className="pnm-toolbar-scroll gap-0.5 text-[11px]">
            {[
              { id: 'shelf', label: 'Chassi', icon: <Server className="w-3 h-3" /> },
              { id: 'onus', label: `ONUs (${sum?.onuIndex?.length ?? 0})`, icon: <Radio className="w-3 h-3" /> },
              { id: 'unconfigured', label: `Desprov. (${sum?.unconfiguredOnus?.length ?? 0})`, icon: <Plus className="w-3 h-3" /> },
              { id: 'profiles', label: 'Profiles', icon: <Layers className="w-3 h-3" /> },
              { id: 'traffic', label: 'Tráfego & Backup', icon: <Activity className="w-3 h-3" /> }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onChangeSubTab(t.id as NeSubTab)}
                className={`pnm-subtab flex items-center gap-1 px-2.5 py-1.5 whitespace-nowrap ${
                  subTab === t.id ? 'pnm-subtab-active font-semibold' : ''
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onRequestSaveStartup(olt.id)}
              title="Gravar configuração atual na flash (copy running-config startup-config)"
              className="pnm-btn px-2 py-1 text-[11px] flex items-center gap-1 whitespace-nowrap"
            >
              <Save className="w-3 h-3" /> <span className="hidden sm:inline">Salvar Startup</span>
            </button>
            <button
              type="button"
              onClick={() => onCollectSummary(olt.id)}
              disabled={Boolean(st?.sshBusy)}
              className="pnm-btn-primary px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
            >
              <RefreshCw className={`w-3 h-3 ${st?.sshBusy ? 'animate-spin' : ''}`} />
              <span>{st?.sshBusy ? 'Lendo...' : 'Atualizar'}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenSsh(olt.id)}
              className="pnm-btn px-2 py-1 text-[11px] flex items-center gap-1 whitespace-nowrap"
            >
              <Terminal className="w-3 h-3" style={{ color: 'var(--pnm-ok)' }} /> <span>SSH</span>
            </button>
          </div>
        </div>
      </div>

      {/* SUBTAB 1: SHELF / CHASSI */}
      {subTab === 'shelf' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!sum ? (
            <div className="h-72 rounded-xl bg-[#09090b] border border-zinc-800/80 flex flex-col items-center justify-center p-6">
              <RefreshCw className={`w-7 h-7 text-zinc-500 mb-3 ${st?.sshBusy ? 'animate-spin' : ''}`} />
              <p className="text-xs text-zinc-300">
                {st?.sshBusy ? `Carregando chassi real de ${olt.name}...` : `Aguardando leitura da OLT ${olt.name}.`}
              </p>
              {st?.sshError && <p className="text-xs text-rose-400 mt-2">{st.sshError}</p>}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80">
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>CPU (5s / 1m / 5m)</span>
                    <Cpu className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-base font-mono font-semibold text-zinc-100 mt-1">
                    {sum.cpu.fiveSec ?? '--'}% / {sum.cpu.oneMin ?? '--'}% / {sum.cpu.fiveMin ?? '--'}%
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5 truncate">{sum.cpu.chipset || '--'}</div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80">
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>Memória RAM</span>
                    <HardDrive className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-base font-mono font-semibold text-zinc-100 mt-1">
                    {sum.memory.usedPct ?? '--'}%
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5 font-mono">
                    {sum.memory.usedKb ? `${Math.round(sum.memory.usedKb / 1024)} MB` : '--'} /{' '}
                    {sum.memory.totalKb ? `${Math.round(sum.memory.totalKb / 1024)} MB` : '--'}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80">
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>Temperatura Máx.</span>
                    <Thermometer className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-base font-mono font-semibold text-zinc-100 mt-1">
                    {sum.temperatures.length > 0
                      ? `${Math.max(...sum.temperatures.map((t) => t.tempC)).toFixed(1)} °C`
                      : '--'}
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">{sum.temperatures.length} sensores</div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#09090b] border border-zinc-800/80">
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>Ventilação (Fans)</span>
                    <Fan className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-base font-mono font-semibold text-zinc-100 mt-1">
                    {sum.fans.length > 0 ? `${sum.fans[0].dutyCycle}%` : '--'}
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5 truncate">{sum.fanModuleStatus || '--'}</div>
                </div>
              </div>

              {/* Subrack Physical View */}
              <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-zinc-200 uppercase tracking-wider">
                    Subrack 0 — {sum.inventory.productId || 'Parks Fiberlink'}
                  </h4>
                  <span className="text-[11px] text-zinc-500">Clique ou botão direito em qualquer porta GPON</span>
                </div>

                <div className="px-3 py-1.5 rounded bg-black border border-zinc-800 flex items-center justify-between text-[10px] font-mono text-zinc-400">
                  <span>FAN-TRAY ({sum.fans.map((f) => `${f.location}:${f.dutyCycle}%`).join(' • ') || 'OK'})</span>
                  <span className="text-emerald-400">{sum.fanModuleStatus || 'OK'}</span>
                </div>

                {/* Uplinks 10GE / GE */}
                <div className="p-3 rounded bg-black border border-zinc-800 space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                    Controladora ({sum.inventory.hwId || 'CGP'}) & Portas Uplink
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {uplinkIfaces.map((u) => {
                      const up = u.lineProtocol === 'up';
                      return (
                        <div
                          key={u.iface}
                          className="px-2.5 py-2 rounded bg-[#09090b] border border-zinc-800 text-[11px] font-mono"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-zinc-200 font-semibold truncate">{u.iface}</span>
                            <span className={`w-2 h-2 rounded-full ${up ? 'bg-emerald-400' : 'bg-zinc-700'}`} />
                          </div>
                          <div className="text-[10px] text-zinc-500 mt-1">
                            {up ? `${u.speed || 'UP'} • ↓${fmtKbps(u.inputRateKbps)} ↑${fmtKbps(u.outputRateKbps)}` : 'DOWN'}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 16 GPON Ports */}
                <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2">
                  {gponSfps.map((sfp) => {
                    const ponRow = sum.ponSummary.find((p) => p.iface === sfp.iface);
                    const stats = ifaceMap.get(sfp.iface);
                    const pDet = st?.ponDetails?.[sfp.iface];
                    const isOk = /operational/i.test(sfp.status) && stats?.lineProtocol !== 'down';
                    return (
                      <button
                        key={sfp.iface}
                        onClick={() => {
                          onSelectIface(sfp.iface);
                          onChangeSubTab('onus');
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setPortCtx({ x: e.clientX, y: e.clientY, iface: sfp.iface });
                        }}
                        title={
                          pDet?.stats?.avgPowerLevelDbm != null
                            ? `RX Médio: ${pDet.stats.avgPowerLevelDbm.toFixed(1)} dBm • RSSI Médio: ${
                                pDet.stats.avgRssiDbm?.toFixed(1) ?? '--'
                              } dBm`
                            : undefined
                        }
                        className="p-2.5 rounded-lg bg-black hover:bg-zinc-900 border border-zinc-800 hover:border-zinc-600 text-left transition"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-mono font-semibold text-zinc-100">{sfp.iface}</span>
                          <div className="flex items-center gap-1">
                            {pDet?.stats?.criticalRx ? (
                              <span className="px-1 py-0.5 rounded bg-rose-950/70 border border-rose-900 text-[9px] font-mono text-rose-300">
                                {pDet.stats.criticalRx} crit
                              </span>
                            ) : null}
                            <span className={`w-2 h-2 rounded-full ${isOk ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                          </div>
                        </div>
                        <div className="mt-1.5 text-[10px] font-mono text-zinc-400">
                          <span className="text-emerald-400">{ponRow?.act ?? 0}</span>/
                          <span className="text-rose-400">{ponRow?.ina ?? 0}</span>/
                          <span className="text-zinc-200">{ponRow?.tot ?? 0}</span> ONUs
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500 mt-0.5 truncate">
                          {pDet?.stats?.avgPowerLevelDbm != null
                            ? `RX ${pDet.stats.avgPowerLevelDbm.toFixed(1)}`
                            : stats
                            ? `↓${fmtKbps(stats.inputRateKbps)} ↑${fmtKbps(stats.outputRateKbps)}`
                            : `${sfp.tempC.toFixed(1)}°C`}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Thermal Sensors */}
              <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4">
                <h4 className="text-xs font-semibold text-zinc-300 mb-2 flex items-center gap-1.5">
                  <Thermometer className="w-3.5 h-3.5 text-zinc-400" /> Sensores Térmicos do Gabinete
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
                  {sum.temperatures.map((t) => (
                    <div key={t.location} className="p-2.5 rounded bg-black border border-zinc-800 flex justify-between">
                      <span className="text-zinc-400">{t.location}</span>
                      <span className="text-zinc-100">{t.tempC.toFixed(1)}°C</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* SUBTAB 2: ONUS & SINAIS */}
      {subTab === 'onus' && (() => {
        const ponList =
          sum?.ponSummary ||
          Array.from({ length: 16 }, (_, i) => ({
            iface: `gpon1/${i + 1}`,
            act: 0,
            ina: 0,
            inv: 0,
            tot: 0
          }));
        return (
        <div className={`flex-1 flex ${viewport.isHalfOrNarrow ? 'flex-col' : 'flex-row'} min-h-0 overflow-hidden`}>
          {/* GPON Port List: Lateral Desktop -> Horizontal Strip in Narrow/Half Viewports */}
          {viewport.isHalfOrNarrow ? (
            <div
              style={{
                backgroundColor: 'var(--pnm-bg-shell)',
                borderColor: 'var(--pnm-border-default)'
              }}
              className="border-b px-2.5 py-1.5 flex items-center gap-1.5 overflow-x-auto pnm-no-scrollbar shrink-0"
            >
              <button
                type="button"
                onClick={() => onSelectIface('ALL')}
                style={
                  selectedIface === 'ALL'
                    ? {
                        backgroundColor: 'var(--pnm-bg-selected)',
                        borderColor: 'var(--pnm-border-focus)',
                        color: 'var(--pnm-text-primary)'
                      }
                    : undefined
                }
                className="pnm-btn px-2 py-1 text-[10px] font-mono pnm-num shrink-0 whitespace-nowrap"
              >
                Todas ({sum?.onuIndex?.length ?? 0})
              </button>
              {ponList.map((p) => {
                const active = selectedIface === p.iface;
                const cached = Boolean(st?.ponDetails?.[p.iface]);
                return (
                  <button
                    key={p.iface}
                    type="button"
                    onClick={() => onSelectIface(p.iface)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onSelectIface(p.iface);
                      setPortCtx({ x: e.clientX, y: e.clientY, iface: p.iface });
                    }}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--pnm-bg-selected)',
                            borderColor: 'var(--pnm-accent)',
                            color: 'var(--pnm-text-primary)'
                          }
                        : undefined
                    }
                    className="pnm-btn px-2 py-1 text-[10px] font-mono pnm-num inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: cached ? 'var(--pnm-ok)' : 'var(--pnm-offline)' }}
                    />
                    <span>{p.iface}</span>
                    <span>
                      <strong style={{ color: 'var(--pnm-ok)' }}>{p.act}</strong>/{p.tot}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              style={{
                backgroundColor: 'var(--pnm-bg-shell)',
                borderColor: 'var(--pnm-border-default)'
              }}
              className="w-[172px] border-r flex flex-col shrink-0"
            >
              <div
                style={{ borderColor: 'var(--pnm-border-subtle)', color: 'var(--pnm-text-muted)' }}
                className="px-2.5 py-1.5 border-b text-[9px] uppercase tracking-wider font-mono flex justify-between"
              >
                <span>Portas GPON</span>
                <span>ACT/INA/TOT</span>
              </div>
              <div className="flex-1 overflow-y-auto divide-y">
                <button
                  type="button"
                  onClick={() => onSelectIface('ALL')}
                  className={`pnm-row-interactive w-full px-2.5 py-1.5 flex items-center justify-between text-[11px] border-l-2 transition ${
                    selectedIface === 'ALL'
                      ? 'pnm-tree-selected font-semibold'
                      : 'border-transparent text-[var(--pnm-text-secondary)]'
                  }`}
                >
                  <span>Todas</span>
                  <span className="font-mono pnm-num text-[10px]">{sum?.onuIndex?.length ?? 0}</span>
                </button>

                {ponList.map((p) => {
                  const active = selectedIface === p.iface;
                  const cached = Boolean(st?.ponDetails?.[p.iface]);
                  return (
                    <button
                      key={p.iface}
                      type="button"
                      onClick={() => onSelectIface(p.iface)}
                      onMouseEnter={() => {
                        if (hoverPrefetchTimerRef.current) window.clearTimeout(hoverPrefetchTimerRef.current);
                        hoverPrefetchTimerRef.current = window.setTimeout(() => {
                          scheduleGhostPrefetch(olt.id, p.iface, 45000);
                        }, 180);
                      }}
                      onMouseLeave={() => {
                        if (hoverPrefetchTimerRef.current) {
                          window.clearTimeout(hoverPrefetchTimerRef.current);
                          hoverPrefetchTimerRef.current = null;
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onSelectIface(p.iface);
                        setPortCtx({ x: e.clientX, y: e.clientY, iface: p.iface });
                      }}
                      className={`pnm-row-interactive w-full px-2.5 py-1.5 text-[11px] border-l-2 transition text-left ${
                        active
                          ? 'pnm-tree-selected'
                          : 'border-transparent text-[var(--pnm-text-secondary)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 font-mono pnm-num">
                        <span className="font-medium flex items-center gap-1.5 text-[var(--pnm-text-primary)]">
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: cached ? 'var(--pnm-ok)' : 'var(--pnm-offline)' }}
                          />
                          {p.iface}
                        </span>
                        <span className="text-[10px]">
                          <strong style={{ color: 'var(--pnm-ok)' }}>{p.act}</strong>/
                          <span style={{ color: 'var(--pnm-warn)' }}>{p.ina}</span>/
                          <span style={{ color: 'var(--pnm-text-muted)' }}>{p.tot}</span>
                        </span>
                      </div>
                      {p.tot > 0 && (
                        <div className="mt-1">
                          <SegmentedHealthBar active={p.act} inactive={p.ina} invalid={p.inv} total={p.tot} height={2} />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Right ONU Table */}
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden" style={{ backgroundColor: 'var(--pnm-bg-canvas)' }}>
            <div
              style={{
                backgroundColor: 'var(--pnm-bg-shell)',
                borderColor: 'var(--pnm-border-default)'
              }}
              className="pnm-compact-y px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
            >
              <div className="pnm-toolbar">
                <div className="relative shrink-0">
                  <Search className="w-3 h-3 absolute left-2 top-2" style={{ color: 'var(--pnm-text-muted)' }} />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar Alias, Serial, MAC, Profile..."
                    style={{
                      backgroundColor: 'var(--pnm-bg-canvas)',
                      borderColor: 'var(--pnm-border-default)',
                      color: 'var(--pnm-text-primary)'
                    }}
                    className="h-[28px] border rounded-md pl-6 pr-2 text-[11px] w-44 sm:w-52 focus:outline-none focus:border-[var(--pnm-border-focus)]"
                  />
                </div>

                {selectedIface !== 'ALL' && (
                  <>
                    <select
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                      style={{
                        backgroundColor: 'var(--pnm-bg-canvas)',
                        borderColor: 'var(--pnm-border-default)',
                        color: 'var(--pnm-text-primary)'
                      }}
                      className="h-[28px] border rounded-md px-2 text-[11px] shrink-0"
                    >
                      <option value="ALL">Status: Todos</option>
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                      <option value="INVALID">INVALID</option>
                      <option value="CRITICAL_RX">Sinal Crítico (&lt;-28)</option>
                    </select>

                    {!standby && /^gpon\d+\/\d+$/i.test(selectedIface) && (
                      pollingProfile === 'backup' ? (
                        <span
                          title="Modo Backup: clique em Recarregar Porta para atualizar manualmente"
                          style={{
                            backgroundColor: 'var(--pnm-warn-soft)',
                            borderColor: 'var(--pnm-warn-border)',
                            color: 'var(--pnm-warn)'
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono shrink-0 whitespace-nowrap"
                        >
                          Sob Demanda
                        </span>
                      ) : (
                        <span
                          title={`Porta em foco atualizada automaticamente em segundo plano (${pollingProfile === 'server' ? '~10s' : '~30s'})`}
                          style={{
                            backgroundColor: 'var(--pnm-ok-soft)',
                            borderColor: 'var(--pnm-ok-border)',
                            color: 'var(--pnm-ok)'
                          }}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono pnm-num shrink-0 whitespace-nowrap"
                        >
                          <span className="w-1.5 h-1.5 rounded-full pnm-led-pulse" style={{ backgroundColor: 'var(--pnm-ok)' }} />
                          {pollingProfile === 'server' ? 'Auto ~10s' : 'Auto ~30s'}
                        </span>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        const invMap: Record<string, boolean> = {};
                        for (const u of filteredPortOnus) {
                          if (/INVALID/i.test(u.status)) invMap[`${u.iface}:${u.serial}`] = true;
                        }
                        setSelectedKeys(invMap);
                      }}
                      className="pnm-btn px-2 py-1 text-[11px] shrink-0 whitespace-nowrap"
                      style={{ color: 'var(--pnm-warn)' }}
                    >
                      Marcar INVALIDs
                    </button>
                  </>
                )}

                {checkedItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onRequestBatchRemove(olt.id, checkedItems)}
                    style={{
                      backgroundColor: 'var(--pnm-critical-soft)',
                      borderColor: 'var(--pnm-critical-border)',
                      color: 'var(--pnm-critical)'
                    }}
                    className="pnm-pill px-2 py-1 rounded border text-[11px] font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap"
                  >
                    <Trash2 className="w-3 h-3" /> Remover {checkedItems.length}
                  </button>
                )}

                {highlightSerial && (
                  <span
                    style={{
                      backgroundColor: 'var(--pnm-bg-selected)',
                      borderColor: 'var(--pnm-border-focus)',
                      color: 'var(--pnm-text-primary)'
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono shrink-0"
                  >
                    {highlightSerial}
                    {onClearHighlight && (
                      <button
                        type="button"
                        onClick={onClearHighlight}
                        className="opacity-70 hover:opacity-100 ml-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                )}
              </div>

              <div className="pnm-toolbar shrink-0">
                {selectedIface !== 'ALL' && (
                  <FreshnessBadge timestamp={portDetail?.collectedAt} label={selectedIface} compact />
                )}
                {selectedIface !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => onCollectPonPort(olt.id, selectedIface)}
                    disabled={Boolean(st?.sshBusy)}
                    className="pnm-btn pnm-ctrl-sm disabled:opacity-40"
                  >
                    <RefreshCw className={`w-3 h-3 ${st?.sshBusy ? 'animate-spin' : ''}`} />
                    <span className="hidden md:inline">Recarregar Porta</span>
                  </button>
                )}
                {selectedIface !== 'ALL' && (
                  <button
                    type="button"
                    onClick={exportCsv}
                    disabled={filteredPortOnus.length === 0}
                    className="pnm-btn px-2 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Download className="w-3 h-3" /> <span className="hidden sm:inline">CSV</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onOpenOnuAction({
                      mode: 'provision',
                      oltId: olt.id,
                      iface: selectedIface === 'ALL' ? 'gpon1/1' : selectedIface,
                      serial: ''
                    })
                  }
                  className="pnm-btn-primary px-2.5 py-1 text-[11px] flex items-center gap-1 whitespace-nowrap"
                >
                  <Plus className="w-3 h-3" /> <span>Adicionar ONU</span>
                </button>
              </div>
            </div>

            {/* Table Body */}
            <div className="flex-1 overflow-auto">
              {selectedIface === 'ALL' ? (
                <table className="w-full text-left border-collapse text-xs">
                  <thead
                    style={{
                      backgroundColor: 'var(--pnm-bg-shell)',
                      borderColor: 'var(--pnm-border-default)',
                      color: 'var(--pnm-text-muted)'
                    }}
                    className="sticky top-0 z-10 text-[10px] uppercase border-b"
                  >
                    <tr>
                      <th className="py-2 px-3">Porta</th>
                      <th className="py-2 px-2">ID</th>
                      <th className="py-2 px-3">Alias (Cliente)</th>
                      <th className="py-2 px-3">Serial</th>
                      <th className="py-2 px-3">Flow Profile</th>
                      <th className="py-2 px-3">VLAN</th>
                      <th className="py-2 px-3">Ethernet</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredIndexOnus.map((u) => {
                      const isHi =
                        Boolean(highlightSerial) && u.serial.toLowerCase() === highlightSerial?.toLowerCase();
                      return (
                        <tr
                          key={`${u.iface}-${u.serial}`}
                          ref={(el) => {
                            if (isHi) rowRefs.current[u.serial.toLowerCase()] = el;
                          }}
                          onDoubleClick={() => onInspectOnu(olt.id, u.serial, u.iface)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setOnuCtx({
                              x: e.clientX,
                              y: e.clientY,
                              iface: u.iface,
                              serial: u.serial,
                              alias: u.alias,
                              flowProfile: u.flowProfile,
                              vlanProfile: Object.values(u.vlanProfiles || {})[0] || '',
                              uniPort: Object.keys(u.vlanProfiles || {})[0] || '1',
                              ethernetProfile: Object.values(u.ethernetProfiles || {})[0] || '',
                              iphost: u.iphost
                            });
                          }}
                          style={isHi ? { backgroundColor: 'var(--pnm-bg-selected)' } : undefined}
                          className={`pnm-row-interactive cursor-pointer ${
                            isHi ? 'ring-1 ring-inset ring-[var(--pnm-accent)]' : ''
                          }`}
                        >
                          <td className="py-1.5 px-3 font-mono pnm-num text-[var(--pnm-text-secondary)]">{u.iface}</td>
                          <td className="py-1.5 px-2 font-mono pnm-num text-[var(--pnm-text-muted)]">{u.onuIndex}</td>
                          <td className="py-1.5 px-3 font-medium text-[var(--pnm-text-primary)]">{u.alias || '--'}</td>
                          <td className="py-1.5 px-3 text-[var(--pnm-text-secondary)]">
                            <CopyableMono value={u.serial} toastLabel="Serial" />
                          </td>
                          <td className="py-1.5 px-3 font-mono text-[var(--pnm-text-secondary)]">{u.flowProfile || '--'}</td>
                          <td className="py-1.5 px-3 font-mono text-[var(--pnm-text-muted)]">
                            {Object.entries(u.vlanProfiles || {}).map(([p, v]) => `${p}:${v}`).join(' ') || '--'}
                          </td>
                          <td className="py-1.5 px-3">
                            <EthernetPortBadges ethernetProfiles={u.ethernetProfiles} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : !portDetail && effectivePortOnus.length === 0 ? (
                st?.sshBusy ? (
                  <SkeletonRows rows={8} cols={8} />
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-[var(--pnm-text-muted)] p-6">
                    <Radio className="w-7 h-7 opacity-40 mb-2" />
                    <p className="text-xs text-[var(--pnm-text-secondary)]">
                      Selecione uma porta GPON ou clique em Recarregar Porta.
                    </p>
                  </div>
                )
              ) : (
                <>
                  {!portDetail && effectivePortOnus.length > 0 && (
                    <div
                      style={{
                        backgroundColor: 'var(--pnm-bg-shell)',
                        borderColor: 'var(--pnm-border-default)',
                        color: 'var(--pnm-text-secondary)'
                      }}
                      className="px-4 py-1.5 border-b text-[11px] font-mono flex items-center justify-between"
                    >
                      <span>
                        Exibindo {effectivePortOnus.length} ONUs do índice em cache — carregando sinais ópticos, status e MACs...
                      </span>
                      {st?.sshBusy && <RefreshCw className="w-3 h-3 animate-spin" style={{ color: 'var(--pnm-accent)' }} />}
                    </div>
                  )}
                  {selectedIface !== 'ALL' && (
                    <div className="px-3 py-1.5 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--pnm-border-default)', backgroundColor: 'var(--pnm-bg-shell)' }}>
                      <div className="inline-flex rounded-md border border-zinc-800 bg-black p-0.5 text-[10px] font-mono">
                        <button
                          type="button"
                          onClick={() => setPonViewMode('table')}
                          className={`px-2.5 h-6 rounded transition ${ponViewMode === 'table' ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-300'}`}
                        >
                          Tabela
                        </button>
                        <button
                          type="button"
                          onClick={() => setPonViewMode('xray')}
                          className={`px-2.5 h-6 rounded transition ${ponViewMode === 'xray' ? 'bg-sky-500/20 text-sky-200 font-semibold' : 'text-zinc-500 hover:text-zinc-300'}`}
                        >
                          Raio-X Tátil
                        </button>
                      </div>
                      <span className="text-[10px] font-mono text-zinc-500">
                        {ponViewMode === 'xray' ? 'Mapa visual de saúde, erros e duplicidades' : 'Duplo clique na ONU para Dossiê Completo'}
                      </span>
                    </div>
                  )}
                  {ponViewMode === 'xray' && selectedIface !== 'ALL' && olt ? (
                    <div className="p-3">
                      <PonXrayPanel
                        oltId={olt.id}
                        iface={selectedIface}
                        onInspectOnu={(ser, ifc) => onInspectOnu(olt.id, ser, ifc)}
                      />
                    </div>
                  ) : (
                  <table className="w-full text-left border-collapse text-xs">
                    <thead
                      style={{
                        backgroundColor: 'var(--pnm-bg-shell)',
                        borderColor: 'var(--pnm-border-default)',
                        color: 'var(--pnm-text-muted)'
                      }}
                      className="sticky top-0 z-10 text-[10px] uppercase border-b"
                    >
                      <tr>
                        <th className="py-2 px-3 w-8">
                          <input
                            type="checkbox"
                            checked={
                              filteredPortOnus.length > 0 &&
                              filteredPortOnus.every((u) => selectedKeys[`${u.iface}:${u.serial}`])
                            }
                            onChange={(e) => {
                              const next: Record<string, boolean> = {};
                              if (e.target.checked) {
                                for (const u of filteredPortOnus) next[`${u.iface}:${u.serial}`] = true;
                              }
                              setSelectedKeys(next);
                            }}
                          />
                        </th>
                        <th className="py-2 px-2">ID</th>
                        <th className="py-2 px-3">Alias (Cliente)</th>
                        <th className="py-2 px-3">Serial</th>
                        <th className="py-2 px-3"><InfoTip term="status"><span>Status</span></InfoTip></th>
                        <th className="py-2 px-3"><InfoTip term="power level"><span>Power Level</span></InfoTip></th>
                        <th className="py-2 px-3"><InfoTip term="rssi"><span>RSSI</span></InfoTip></th>
                        <th className="py-2 px-2">Estabilidade</th>
                        <th className="py-2 px-3"><InfoTip term="flow profile"><span>Flow Profile</span></InfoTip></th>
                        <th className="py-2 px-3"><InfoTip term="vlan"><span>VLAN</span></InfoTip></th>
                        <th className="py-2 px-3">Ethernet</th>
                        <th className="py-2 px-3"><InfoTip term="macs aprendidos"><span>MACs</span></InfoTip></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredPortOnus.map((u) => {
                        const key = `${u.iface}:${u.serial}`;
                        const isHi =
                          Boolean(highlightSerial) && u.serial.toLowerCase() === highlightSerial?.toLowerCase();
                        const stColor = statusTone(u.status);
                        return (
                          <tr
                            key={`${u.onuIndex}-${u.serial}`}
                            ref={(el) => {
                              if (isHi) rowRefs.current[u.serial.toLowerCase()] = el;
                            }}
                            onDoubleClick={() => onInspectOnu(olt.id, u.serial, u.iface)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setOnuCtx({
                                x: e.clientX,
                                y: e.clientY,
                                iface: u.iface,
                                serial: u.serial,
                                alias: u.alias,
                                flowProfile: u.flowProfile,
                                vlanProfile: Object.values(u.vlanProfiles || {})[0] || '',
                                uniPort: Object.keys(u.vlanProfiles || {})[0] || '1',
                                ethernetProfile: Object.values(u.ethernetProfiles || {})[0] || '',
                                iphost: u.iphost
                              });
                            }}
                            style={isHi ? { backgroundColor: 'var(--pnm-bg-selected)' } : undefined}
                            className={`pnm-row-interactive cursor-pointer ${
                              isHi ? 'ring-1 ring-inset ring-[var(--pnm-accent)]' : ''
                            }`}
                          >
                            <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={Boolean(selectedKeys[key])}
                                onChange={(e) => setSelectedKeys({ ...selectedKeys, [key]: e.target.checked })}
                              />
                            </td>
                            <td className="py-2 px-2 font-mono pnm-num text-[var(--pnm-text-muted)]">{u.onuIndex}</td>
                            <td className="py-2 px-3 font-medium text-[var(--pnm-text-primary)]">{u.alias || '--'}</td>
                            <td className="py-2 px-3 text-[var(--pnm-text-secondary)]">
                              <CopyableMono value={u.serial} toastLabel="Serial" />
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className="inline-flex items-center gap-1.5 text-[11px] font-mono pnm-num whitespace-nowrap"
                                style={{ color: stColor }}
                              >
                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: stColor }} />
                                {u.status}
                              </span>
                            </td>
                            <td className="py-2 px-3"><OpticalSignalMeter dbm={u.powerLevelDbm} /></td>
                            <td className="py-2 px-3"><OpticalSignalMeter dbm={u.rssiDbm} /></td>
                            <td className="py-2 px-2 whitespace-nowrap">
                              {(() => {
                                const b = stabilityBadges[u.serial.toLowerCase()];
                                if (!b) return <span className="text-[10px] font-mono text-zinc-600">--</span>;
                                const badgeCls =
                                  b.classification === 'intermitente' || b.classification === 'oscilante'
                                    ? 'text-rose-300'
                                    : b.classification === 'erros_linha' || b.classification === 'atencao'
                                    ? 'text-amber-300'
                                    : 'text-emerald-400';
                                return (
                                  <div className="inline-flex items-center gap-1.5 font-mono text-[10px]">
                                    <MicroSparkline values={b.sparkRx} width={44} height={14} />
                                    <span className={badgeCls}>{b.stabilityScore}</span>
                                    {b.isDuplicate && <span className="px-1 rounded bg-cyan-950/70 border border-cyan-500/40 text-cyan-300 text-[9px]">DUP</span>}
                                  </div>
                                );
                              })()}
                            </td>
                            <td className="py-2 px-3 font-mono text-[var(--pnm-text-secondary)]">{u.flowProfile || '--'}</td>
                            <td className="py-2 px-3 font-mono text-[var(--pnm-text-muted)]">
                              {Object.entries(u.vlanProfiles || {}).map(([p, v]) => `${p}:${v}`).join(' ') || '--'}
                            </td>
                            <td className="py-2 px-3">
                              <EthernetPortBadges ethernetProfiles={u.ethernetProfiles} />
                            </td>
                            <td className="py-2 px-3 font-mono pnm-num text-[var(--pnm-text-muted)]">
                              {u.macs && u.macs.length > 0 ? (
                                <CopyableMono
                                  value={u.macs[0].mac}
                                  label={`${u.macs[0].mac}${u.macs.length > 1 ? ` (+${u.macs.length - 1})` : ''}`}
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
                </>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* SUBTAB 3: UNCONFIGURED */}
      {subTab === 'unconfigured' && (
        <div className="flex-1 overflow-auto p-4">
          <UnconfiguredTable
            olts={olts}
            states={states}
            scopedOltId={olt.id}
            unconfiguredLastAt={unconfiguredLastAt}
            standby={standby}
            presets={presets}
            onProvision={(oId, iface, ser, model) =>
              onOpenOnuAction({
                mode: 'provision',
                oltId: oId,
                iface,
                serial: ser,
                model
              })
            }
          />
        </div>
      )}

      {/* SUBTAB 4: PROFILES, VLANS & BLACKLIST */}
      {subTab === 'profiles' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* VLANs */}
          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4">
            <h4 className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold mb-2">
              VLANs Existentes na OLT
            </h4>
            <div className="flex flex-wrap gap-1.5 font-mono">
              {(sum?.vlans || []).map((v) => (
                <span key={v} className="px-2 py-0.5 rounded bg-black border border-zinc-800 text-zinc-200">
                  {v}
                </span>
              ))}
            </div>
          </div>

          {/* Flow Profiles */}
          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-3">
            <h4 className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
              Flow Profiles ({sum?.flowProfiles?.length ?? 0})
            </h4>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {(sum?.flowProfiles || []).map((fp) => (
                <div key={fp.name} className="rounded-lg bg-black border border-zinc-800 p-3">
                  <div className="font-mono font-semibold text-zinc-100 mb-2">{fp.name}</div>
                  <table className="w-full text-left font-mono text-[11px]">
                    <thead className="text-zinc-500 border-b border-zinc-900">
                      <tr>
                        <th className="py-1">Tipo</th>
                        <th className="py-1">VLAN</th>
                        <th className="py-1">Bandwidth</th>
                        <th className="py-1">Ports</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900 text-zinc-300">
                      {fp.rules.map((r) => (
                        <tr key={r.index}>
                          <td className="py-1">{r.type}</td>
                          <td className="py-1">{r.vlan}</td>
                          <td className="py-1">{r.bandwidthName}</td>
                          <td className="py-1">{r.pbmpPorts}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </div>

          {/* VLAN Translation, Bandwidth & Ethernet */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-2">
              <h4 className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                VLAN Translation ({sum?.vlanProfiles?.length ?? 0})
              </h4>
              {(sum?.vlanProfiles || []).map((vp) => (
                <div key={vp.name} className="p-2.5 rounded bg-black border border-zinc-800 font-mono text-[11px]">
                  <div className="text-zinc-100 font-semibold">{vp.name}</div>
                  {vp.rules.map((r) => (
                    <div key={r.index} className="text-zinc-400 mt-0.5">
                      {r.mode} • X:{r.vlanX} / C:{r.vlanC} ({r.action})
                    </div>
                  ))}
                </div>
              ))}
            </div>

            <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-2">
              <h4 className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                Bandwidth Profiles ({sum?.bandwidthProfiles?.length ?? 0})
              </h4>
              {(sum?.bandwidthProfiles || []).map((bp) => (
                <div key={bp.name} className="p-2.5 rounded bg-black border border-zinc-800 font-mono text-[11px]">
                  <div className="text-zinc-100 font-semibold">
                    {bp.name} <span className="text-zinc-500">({bp.type})</span>
                  </div>
                  <div className="text-zinc-400 mt-0.5">
                    Fix: {bp.fixedKbps} / Assur: {bp.assuredKbps} / Max: {bp.maximumKbps} Kbps
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-2">
              <h4 className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                Ethernet & Blacklist
              </h4>
              {(sum?.ethernetProfiles || []).map((ep) => (
                <div key={ep.name} className="p-2 rounded bg-black border border-zinc-800 font-mono text-[11px] flex justify-between">
                  <span className="text-zinc-100">{ep.name}</span>
                  <span className="text-zinc-400">{ep.speed} {ep.duplex}</span>
                </div>
              ))}
              <div className="pt-2 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span className="font-semibold text-zinc-300">
                    Blacklist da OLT ({(sum?.blacklist || []).length})
                  </span>
                  {olt && onRequestClearBlacklistBatch && (sum?.blacklist || []).length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        onRequestClearBlacklistBatch(
                          (sum?.blacklist || []).map((b) => {
                            const s = String(b.slot || '').trim();
                            const iface = s.startsWith('gpon') ? `${s}/${b.port}` : `gpon${s}/${b.port}`;
                            return { oltId: olt.id, iface, serial: b.serial };
                          })
                        )
                      }
                      className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[10px] font-semibold text-emerald-200 inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" /> Limpar Todas ({(sum?.blacklist || []).length})
                    </button>
                  )}
                </div>
                {(sum?.blacklist || []).length === 0 ? (
                  <div className="text-[11px] text-zinc-500">Blacklist vazia nesta OLT.</div>
                ) : (
                  <div className="max-h-64 overflow-y-auto border border-zinc-800 rounded-lg bg-black">
                    <table className="w-full text-left border-collapse font-mono text-[11px]">
                      <thead className="bg-zinc-950 text-[10px] uppercase text-zinc-500 border-b border-zinc-800 sticky top-0">
                        <tr>
                          <th className="py-1.5 px-2.5">Slot/Porta</th>
                          <th className="py-1.5 px-2">Serial</th>
                          <th className="py-1.5 px-2">Causa</th>
                          <th className="py-1.5 px-2.5 text-right">Ação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900">
                        {(sum?.blacklist || []).map((b, idx) => {
                          const slotStr = String(b.slot || '').trim();
                          const iface = slotStr.startsWith('gpon')
                            ? `${slotStr}/${b.port}`
                            : `gpon${slotStr}/${b.port}`;
                          return (
                            <tr key={`${b.serial}-${b.slot}-${b.port}-${idx}`} className="hover:bg-zinc-900/40">
                              <td className="py-1.5 px-2.5 text-zinc-300">{iface}</td>
                              <td className="py-1.5 px-2 text-zinc-100">{b.serial}</td>
                              <td className="py-1.5 px-2 text-amber-300">{b.cause || '--'}</td>
                              <td className="py-1.5 px-2.5 text-right">
                                <div className="inline-flex items-center gap-1">
                                  {olt && (
                                    <button
                                      type="button"
                                      onClick={() => onInspectOnu(olt.id, b.serial, iface)}
                                      className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                                    >
                                      Inspecionar
                                    </button>
                                  )}
                                  {olt && onRequestEnableOnu && (
                                    <button
                                      type="button"
                                      onClick={() => onRequestEnableOnu(olt.id, iface, b.serial)}
                                      className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[10px] text-emerald-200 inline-flex items-center gap-1"
                                    >
                                      <RotateCcw className="w-3 h-3" /> Reabilitar
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 5: TRAFFIC & BACKUP */}
      {subTab === 'traffic' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Interfaces Traffic Table */}
          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-zinc-800 flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                Tráfego & Estado das Interfaces (show interface)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse font-mono text-[11px]">
                <thead className="bg-black text-zinc-500 border-b border-zinc-800">
                  <tr>
                    <th className="py-2 px-3">Interface</th>
                    <th className="py-2 px-2">Link</th>
                    <th className="py-2 px-2">Velocidade</th>
                    <th className="py-2 px-3">RX Rate (In)</th>
                    <th className="py-2 px-3">TX Rate (Out)</th>
                    <th className="py-2 px-2">Drops / Err</th>
                    <th className="py-2 px-3">Uptime Link</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {(sum?.interfaces || []).map((it) => (
                    <tr key={it.iface} className="hover:bg-zinc-900/40">
                      <td className="py-1.5 px-3 text-zinc-100">{it.iface}</td>
                      <td className="py-1.5 px-2">
                        <span className={it.lineProtocol === 'up' ? 'text-emerald-400' : 'text-zinc-500'}>
                          {it.lineProtocol}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-zinc-400">{it.speed || '--'}</td>
                      <td className="py-1.5 px-3 text-zinc-200">
                        {fmtKbps(it.inputRateKbps)} <span className="text-zinc-500">({it.inputPps} pps)</span>
                      </td>
                      <td className="py-1.5 px-3 text-zinc-200">
                        {fmtKbps(it.outputRateKbps)} <span className="text-zinc-500">({it.outputPps} pps)</span>
                      </td>
                      <td className="py-1.5 px-2 text-zinc-400">
                        {it.inputDropped} / {it.inputErrors + it.outputErrors}
                      </td>
                      <td className="py-1.5 px-3 text-zinc-400">{it.upFor || '--'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Running-Config Backups */}
          <div className="rounded-xl bg-[#09090b] border border-zinc-800/80 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Archive className="w-4 h-4 text-zinc-400" />
                <span className="text-xs font-semibold text-zinc-200">
                  Backups de Configuração (show running-config)
                </span>
              </div>
              <button
                onClick={async () => {
                  setBackupBusy(true);
                  try {
                    await onBackupConfig(olt.id);
                  } finally {
                    setBackupBusy(false);
                  }
                }}
                disabled={backupBusy || Boolean(st?.sshBusy)}
                className="px-3 py-1 rounded bg-zinc-100 hover:bg-white text-black text-xs font-semibold disabled:opacity-40"
              >
                {backupBusy ? 'Gerando...' : 'Gerar Backup Agora'}
              </button>
            </div>

            {!st?.backups?.length ? (
              <p className="text-zinc-500">Nenhum backup salvo em disco para {olt.name} ainda.</p>
            ) : (
              <div className="divide-y divide-zinc-900 border border-zinc-800 rounded-lg bg-black">
                {st.backups.map((b) => (
                  <div key={b.filename} className="px-3 py-2 flex items-center justify-between font-mono text-[11px]">
                    <div>
                      <span className="text-zinc-200">{b.filename}</span>
                      <span className="text-zinc-500 ml-3">{(b.sizeBytes / 1024).toFixed(1)} KB</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={async () => {
                          const res = await api.getBackupContent(olt.id, b.filename);
                          setBackupPreview({ filename: res.filename, content: res.content });
                        }}
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 flex items-center gap-1"
                      >
                        <FileText className="w-3 h-3" /> Ver
                      </button>
                      <button
                        onClick={async () => {
                          const res = await api.getBackupContent(olt.id, b.filename);
                          await saveTextFileToDownloads(b.filename, res.content, 'text/plain;charset=utf-8');
                        }}
                        className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" /> Baixar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {backupPreview && (
              <div className="rounded-lg bg-black border border-zinc-800 p-3">
                <div className="flex justify-between items-center mb-2">
                  <span className="font-mono text-zinc-300">{backupPreview.filename}</span>
                  <button onClick={() => setBackupPreview(null)} className="text-zinc-500 hover:text-white">
                    Fechar
                  </button>
                </div>
                <pre className="font-mono text-[11px] text-zinc-400 max-h-64 overflow-y-auto whitespace-pre-wrap">
                  {backupPreview.content}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Right-click menu on ONU */}
      {onuCtx && (
        <ContextMenu
          x={onuCtx.x}
          y={onuCtx.y}
          onClose={() => setOnuCtx(null)}
          items={[
            {
              label: `Inspecionar Diagnóstico (${onuCtx.serial})`,
              icon: <Eye className="w-3.5 h-3.5" />,
              onClick: () => onInspectOnu(olt.id, onuCtx.serial, onuCtx.iface)
            },
            {
              label: 'Editar Profile / VLAN / Alias',
              icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'edit',
                  oltId: olt.id,
                  iface: onuCtx.iface,
                  serial: onuCtx.serial,
                  alias: onuCtx.alias,
                  flowProfile: onuCtx.flowProfile,
                  vlanProfile: onuCtx.vlanProfile,
                  uniPort: onuCtx.uniPort,
                  ethernetProfile: onuCtx.ethernetProfile,
                  iphost: onuCtx.iphost
                })
            },
            {
              label: 'Substituir ONU (Trocar Serial)',
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'replace',
                  oltId: olt.id,
                  iface: onuCtx.iface,
                  serial: onuCtx.serial,
                  alias: onuCtx.alias,
                  flowProfile: onuCtx.flowProfile,
                  vlanProfile: onuCtx.vlanProfile,
                  uniPort: onuCtx.uniPort,
                  ethernetProfile: onuCtx.ethernetProfile,
                  iphost: onuCtx.iphost
                })
            },
            {
              label: 'Clonar Config para Nova ONU',
              icon: <Copy className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'clone',
                  oltId: olt.id,
                  iface: onuCtx.iface,
                  serial: onuCtx.serial,
                  flowProfile: onuCtx.flowProfile,
                  vlanProfile: onuCtx.vlanProfile,
                  uniPort: onuCtx.uniPort,
                  ethernetProfile: onuCtx.ethernetProfile
                })
            },
            {
              label: `Remover ONU (${onuCtx.serial})`,
              icon: <Trash2 className="w-3.5 h-3.5" />,
              danger: true,
              divider: true,
              onClick: () => onRequestRemoveOnu(olt.id, onuCtx.iface, onuCtx.serial)
            }
          ]}
        />
      )}

      {/* Right-click menu on GPON port */}
      {portCtx && (
        <ContextMenu
          x={portCtx.x}
          y={portCtx.y}
          onClose={() => setPortCtx(null)}
          items={[
            {
              label: `Ler ONUs, Perfis & MACs (${portCtx.iface})`,
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              onClick: () => {
                onSelectIface(portCtx.iface);
                onChangeSubTab('onus');
                onCollectPonPort(olt.id, portCtx.iface);
              }
            },
            {
              label: `Provisionar ONU em ${portCtx.iface}`,
              icon: <Plus className="w-3.5 h-3.5" />,
              onClick: () =>
                onOpenOnuAction({
                  mode: 'provision',
                  oltId: olt.id,
                  iface: portCtx.iface,
                  serial: ''
                })
            }
          ]}
        />
      )}
    </div>
  );
};
