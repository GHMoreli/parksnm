import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  Fan,
  HardDrive,
  Layers,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Server,
  Terminal,
  Thermometer
} from 'lucide-react';
import type { InspectorTarget, OltDevice, OltRuntimeState, WorkspaceTabKind } from '../types';
import { ContextMenu } from './ContextMenu';
import { InfoTip } from './InfoTip';
import { MiniSparkline, SegmentedHealthBar } from './PrecisionUi';
import { getOltAlias } from '../utils/oltDisplay';

interface OltFaceplateProps {
  olt: OltDevice;
  state?: OltRuntimeState;
  onInspect: (target: InspectorTarget) => void;
  onOpenTab: (kind: WorkspaceTabKind, opts?: { oltId?: string; iface?: string }) => void;
  onCollectSummary: (oltId: string) => void;
  onCollectPonPort: (oltId: string, iface: string) => void;
  onProvisionOnu: (oltId: string, iface: string) => void;
  onRequestSaveStartup: (oltId: string) => void;
  onBackupConfig: (oltId: string) => Promise<void>;
  onOpenSsh: (oltId: string) => void;
}

function fmtKbps(kbps: number) {
  if (kbps >= 1000000) return `${(kbps / 1000000).toFixed(2)} Gbps`;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} Kbps`;
}

export const OltFaceplate: React.FC<OltFaceplateProps> = ({
  olt,
  state,
  onInspect,
  onOpenTab,
  onCollectSummary,
  onCollectPonPort,
  onProvisionOnu,
  onRequestSaveStartup,
  onBackupConfig,
  onOpenSsh
}) => {
  const sum = state?.summary;
  const [hoveredPon, setHoveredPon] = useState<string | null>(null);
  const [selectedPon, setSelectedPon] = useState<string>('gpon1/1');
  const [portCtx, setPortCtx] = useState<{ x: number; y: number; iface: string } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const autoSummaryRef = useRef<Record<string, boolean>>({});

  useEffect(() => {
    if (!state?.summary && !state?.sshBusy && state?.status !== 'offline' && !autoSummaryRef.current[olt.id]) {
      autoSummaryRef.current[olt.id] = true;
      onCollectSummary(olt.id);
    }
  }, [olt.id, state?.summary, state?.sshBusy, state?.status, onCollectSummary]);

  const ifaceMap = useMemo(() => {
    const m = new Map<string, NonNullable<typeof sum>['interfaces'] extends (infer U)[] | undefined ? U : never>();
    for (const i of sum?.interfaces || []) m.set(i.iface, i);
    return m;
  }, [sum?.interfaces]);

  const sfpMap = useMemo(() => {
    const m = new Map<string, NonNullable<typeof sum>['sfps'] extends (infer U)[] | undefined ? U : never>();
    for (const s of sum?.sfps || []) m.set(s.iface, s);
    return m;
  }, [sum?.sfps]);

  const ponCount = useMemo(() => {
    const prod = sum?.inventory.productId || '';
    if (/30028|8SFP/i.test(prod)) return 8;
    if (/40016|16/i.test(prod)) return 16;
    if (sum?.ponSummary?.length) return sum.ponSummary.length;
    return 8;
  }, [sum?.inventory.productId, sum?.ponSummary]);

  const gponPorts = useMemo(
    () =>
      Array.from({ length: ponCount }, (_, i) => {
        const iface = `gpon1/${i + 1}`;
        const ponRow = sum?.ponSummary?.find((p) => p.iface === iface);
        const sfp = sfpMap.get(iface);
        const stats = ifaceMap.get(iface);
        const detail = state?.ponDetails?.[iface];
        return { iface, idx: i + 1, ponRow, sfp, stats, detail };
      }),
    [ponCount, sum?.ponSummary, sfpMap, ifaceMap, state?.ponDetails]
  );

  const uplinkIfaces = useMemo(
    () => (sum?.interfaces || []).filter((i) => /^(?:10?giga-ethernet|giga-ethernet)/i.test(i.iface)),
    [sum?.interfaces]
  );

  const totalCriticalRx = useMemo(
    () => gponPorts.reduce((acc, p) => acc + (p.detail?.stats?.criticalRx || 0), 0),
    [gponPorts]
  );

  const activeInspectIface = hoveredPon || selectedPon;
  const activePonObj = gponPorts.find((p) => p.iface === activeInspectIface) || gponPorts[0];

  return (
    <div className="h-full flex flex-col overflow-y-auto p-3 sm:p-4 space-y-3" style={{ backgroundColor: 'var(--pnm-bg-canvas)' }}>
      {/* Header / Quick Navigation Strip */}
      <div className="pnm-surface px-3.5 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${state?.status === 'offline' ? '' : 'pnm-led-pulse'}`}
              style={{ backgroundColor: state?.status === 'offline' ? 'var(--pnm-critical)' : 'var(--pnm-ok)' }}
            />
            <span className="text-sm font-semibold text-[var(--pnm-text-primary)]">{getOltAlias(olt)}</span>
            {getOltAlias(olt).toUpperCase() !== olt.name.toUpperCase() && (
              <span className="text-[11px] font-mono text-[var(--pnm-text-muted)]">{olt.name}</span>
            )}
            <span className="text-xs font-mono pnm-num text-[var(--pnm-text-muted)]">
              {olt.host}:{olt.port}
            </span>
            {sum?.inventory.productId && (
              <span className="text-xs font-mono text-[var(--pnm-text-secondary)]">• {sum.inventory.productId}</span>
            )}
          </div>
          <div className="text-[11px] font-mono pnm-num text-[var(--pnm-text-muted)] mt-0.5 truncate">
            FW {sum?.version.systemVersion || '--'} • HW {sum?.inventory.hwId || '--'} • SN{' '}
            {sum?.inventory.hwSerial || '--'} • Up: {sum?.uptime.uptime || '--'}
          </div>
        </div>

        <div className="pnm-toolbar-scroll gap-1.5">
          <button
            type="button"
            onClick={() => onOpenTab('olt-onus', { oltId: olt.id })}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
          >
            <Radio className="w-3 h-3" /> ONUs ({sum?.onuIndex?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => onOpenTab('olt-unauth', { oltId: olt.id })}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
            style={{ color: 'var(--pnm-good)' }}
          >
            <Plus className="w-3 h-3" /> Desprov. ({sum?.unconfiguredOnus?.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => onOpenTab('olt-profiles', { oltId: olt.id })}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
          >
            <Layers className="w-3 h-3" /> Profiles
          </button>
          <button
            type="button"
            onClick={() => onOpenTab('olt-traffic', { oltId: olt.id })}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
          >
            <Activity className="w-3 h-3" /> Tráfego
          </button>
          <button
            type="button"
            onClick={() => onOpenTab('olt-history', { oltId: olt.id })}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
            title="Histórico SQL de saúde, quedas, intermitência e sinal desta OLT"
          >
            <Activity className="w-3 h-3" style={{ color: 'var(--pnm-info, #38bdf8)' }} /> Histórico
          </button>
          <button
            type="button"
            onClick={() => onRequestSaveStartup(olt.id)}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
          >
            <Save className="w-3 h-3" /> Salvar Startup
          </button>
          <button
            type="button"
            disabled={backupBusy}
            onClick={async () => {
              setBackupBusy(true);
              try {
                await onBackupConfig(olt.id);
              } finally {
                setBackupBusy(false);
              }
            }}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40 shrink-0"
          >
            <HardDrive className="w-3 h-3" /> {backupBusy ? 'Salvando...' : 'Backup'}
          </button>
          <button
            type="button"
            onClick={() => onOpenSsh(olt.id)}
            className="pnm-btn px-2.5 py-1 text-[11px] flex items-center gap-1 shrink-0"
          >
            <Terminal className="w-3 h-3" style={{ color: 'var(--pnm-ok)' }} /> SSH
          </button>
          <button
            type="button"
            onClick={() => onCollectSummary(olt.id)}
            disabled={Boolean(state?.sshBusy)}
            className="pnm-btn-primary px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${state?.sshBusy ? 'animate-spin' : ''}`} />
            {state?.sshBusy ? 'Lendo...' : 'Atualizar'}
          </button>
        </div>
      </div>

      {/* 1U PARKS RACKMOUNT FACEPLATE */}
      <div className="pnm-surface rounded-xl p-3.5 space-y-3 shadow-xl">
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--pnm-text-muted)]">
          <span className="truncate font-semibold tracking-wider uppercase text-[var(--pnm-text-secondary)]">
            CHASSI FÍSICO PARKS — {sum?.inventory.productId || `Fiberlink (${ponCount} GPON)`}
          </span>
          <span className="hidden md:inline shrink-0">
            Clique: inspecionar • Duplo-clique: abrir ONUs • Botão direito: menu da porta
          </span>
        </div>

        {/* 1U Chassis Enclosure with Rack Ears (clean horizontal scroll on ultra-narrow screens) */}
        <div className="overflow-x-auto pb-1">
          <div className="flex items-stretch gap-1.5 min-w-[740px]">
            {/* Left Rack Ear */}
            <div
              style={{ backgroundColor: 'var(--pnm-bg-elevated)', borderColor: 'var(--pnm-border-default)' }}
              className="w-5 rounded-l-lg border flex flex-col items-center justify-between py-3 shrink-0"
            >
              <span className="w-2.5 h-2 rounded-full border" style={{ backgroundColor: 'var(--pnm-bg-canvas)', borderColor: 'var(--pnm-border-strong)' }} />
              <span className="w-2.5 h-2 rounded-full border" style={{ backgroundColor: 'var(--pnm-bg-canvas)', borderColor: 'var(--pnm-border-strong)' }} />
            </div>

            {/* Main Metallic 1U Faceplate Body */}
            <div
              style={{ backgroundColor: 'var(--pnm-bg-canvas)', borderColor: 'var(--pnm-border-strong)' }}
              className="flex-1 rounded border p-3 flex items-stretch justify-between gap-3.5"
            >
              {/* Left Block: Brand & System LEDs */}
              <div
                style={{ borderColor: 'var(--pnm-border-default)' }}
                className="w-36 shrink-0 pr-3 border-r flex flex-col justify-between"
              >
                <div>
                  <div className="text-xs font-bold tracking-widest text-[var(--pnm-text-primary)] uppercase">
                    PARKS
                  </div>
                  <div className="text-[10px] font-mono text-[var(--pnm-text-muted)] truncate mt-0.5">
                    {ponCount === 16 ? 'Fiberlink 40016' : 'Fiberlink 30028'}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 pt-2 text-[10px] font-mono">
                  {[
                    { label: 'PWR', ok: true, pulse: false },
                    { label: 'SYS', ok: state?.status !== 'offline', pulse: state?.status !== 'offline' },
                    { label: 'FAN', ok: !(sum?.fanModuleStatus && !/ok/i.test(sum.fanModuleStatus)), pulse: false },
                    { label: 'ALM', ok: false, alert: totalCriticalRx > 0 || state?.status === 'offline', pulse: false }
                  ].map((led) => {
                    const color = led.alert
                      ? 'var(--pnm-critical)'
                      : led.ok
                      ? 'var(--pnm-ok)'
                      : 'var(--pnm-offline)';
                    const glow = led.alert || led.ok ? `0 0 6px ${color}` : undefined;
                    return (
                      <div key={led.label} className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${led.pulse ? 'pnm-led-pulse' : ''}`}
                          style={{ backgroundColor: color, boxShadow: glow }}
                        />
                        <span style={{ color: 'var(--pnm-text-secondary)' }}>{led.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Center-Left Block: Uplinks (SFP+ 10GE & GE RJ45) */}
              <div
                style={{ borderColor: 'var(--pnm-border-default)' }}
                className="shrink-0 pr-3 border-r flex flex-col justify-between"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider mb-1.5">
                  <span style={{ color: 'var(--pnm-text-muted)' }}>
                    Uplinks Ethernet / SFP+ ({uplinkIfaces.length})
                  </span>
                  <span className="font-semibold" style={{ color: 'var(--pnm-ok)' }}>
                    {uplinkIfaces.filter((u) => u.lineProtocol === 'up').length} UP
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {uplinkIfaces.map((u) => {
                    const isUp = u.lineProtocol === 'up';
                    const is10G = /^10giga/i.test(u.iface);
                    const shortLabel = u.iface
                      .replace('10giga-ethernet', 'XE')
                      .replace('giga-ethernet', 'GE');
                    return (
                      <button
                        key={u.iface}
                        type="button"
                        onClick={() => onInspect({ kind: 'uplink', oltId: olt.id, iface: u.iface })}
                        title={`${u.iface} (${u.adminStatus}/${u.lineProtocol}) • ↓${fmtKbps(
                          u.inputRateKbps
                        )} ↑${fmtKbps(u.outputRateKbps)}`}
                        style={
                          isUp
                            ? {
                                backgroundColor: 'var(--pnm-bg-elevated)',
                                borderColor: 'var(--pnm-ok-border)',
                                color: 'var(--pnm-text-primary)'
                              }
                            : {
                                backgroundColor: 'var(--pnm-bg-surface)',
                                borderColor: 'var(--pnm-border-subtle)',
                                color: 'var(--pnm-text-muted)'
                              }
                        }
                        className="pnm-slot px-1.5 py-1 border text-left font-mono"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[10px] font-semibold">{shortLabel}</span>
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{ backgroundColor: isUp ? 'var(--pnm-ok)' : 'var(--pnm-offline)' }}
                          />
                        </div>
                        <div className="text-[9px] mt-0.5 pnm-num" style={{ color: 'var(--pnm-text-muted)' }}>
                          {isUp ? `${Math.round((u.inputRateKbps + u.outputRateKbps) / 1000)}M` : is10G ? '10G' : '1G'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right Block: GPON SFP Cage Bay (8 or 16 Ports) */}
              <div className="flex-1 flex flex-col justify-between min-w-[360px]">
                <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-[var(--pnm-text-muted)] mb-1.5">
                  <span>Baia Óptica GPON (gpon1/1..{ponCount})</span>
                  <span>ACT / TOT • RX Médio</span>
                </div>

                <div className="grid grid-cols-8 gap-1.5">
                  {gponPorts.map((p) => {
                    const isSelected = activeInspectIface === p.iface;
                    const sfpPresent = Boolean(p.sfp && /operational|present/i.test(p.sfp.status));
                    const isUp = sfpPresent && p.stats?.lineProtocol !== 'down';
                    const crit = p.detail?.stats?.criticalRx || 0;
                    const act = p.ponRow?.act ?? 0;
                    const ina = p.ponRow?.ina ?? 0;
                    const inv = p.ponRow?.inv ?? 0;
                    const tot = p.ponRow?.tot ?? 0;
                    const avgRx = p.detail?.stats?.avgPowerLevelDbm;

                    return (
                      <button
                        key={p.iface}
                        type="button"
                        onMouseEnter={() => setHoveredPon(p.iface)}
                        onMouseLeave={() => setHoveredPon(null)}
                        onClick={() => {
                          setSelectedPon(p.iface);
                          onInspect({ kind: 'pon', oltId: olt.id, iface: p.iface });
                        }}
                        onDoubleClick={() => onOpenTab('olt-onus', { oltId: olt.id, iface: p.iface })}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setSelectedPon(p.iface);
                          onInspect({ kind: 'pon', oltId: olt.id, iface: p.iface });
                          setPortCtx({ x: e.clientX, y: e.clientY, iface: p.iface });
                        }}
                        style={
                          isSelected
                            ? {
                                backgroundColor: 'var(--pnm-bg-selected)',
                                borderColor: 'var(--pnm-accent)',
                                boxShadow: '0 0 0 1px var(--pnm-accent-border)'
                              }
                            : crit > 0
                            ? {
                                backgroundColor: 'var(--pnm-bg-surface)',
                                borderColor: 'var(--pnm-critical-border)'
                              }
                            : {
                                backgroundColor: 'var(--pnm-bg-surface)',
                                borderColor: 'var(--pnm-border-default)'
                              }
                        }
                        className="pnm-slot relative p-1.5 border text-left font-mono"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-[var(--pnm-text-primary)]">P{p.idx}</span>
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{
                              backgroundColor:
                                crit > 0
                                  ? 'var(--pnm-critical)'
                                  : isUp
                                  ? 'var(--pnm-ok)'
                                  : 'var(--pnm-offline)'
                            }}
                          />
                        </div>

                        {/* Inner Metallic SFP Module Graphic */}
                        <div
                          style={{
                            backgroundColor: 'var(--pnm-bg-canvas)',
                            borderColor: 'var(--pnm-border-subtle)'
                          }}
                          className="my-1 h-2.5 rounded-sm border flex items-center justify-between px-1"
                        >
                          <span
                            className="w-1.5 h-1 rounded-xs"
                            style={{ backgroundColor: isUp ? 'var(--pnm-accent-border)' : 'var(--pnm-border-strong)' }}
                          />
                          {crit > 0 && (
                            <span className="text-[8px] font-bold" style={{ color: 'var(--pnm-critical)' }}>
                              {crit}!
                            </span>
                          )}
                        </div>

                        <div className="text-[10px] pnm-num flex items-center justify-between text-[var(--pnm-text-secondary)]">
                          <span>
                            <strong style={{ color: 'var(--pnm-ok)' }}>{act}</strong>/{tot}
                          </span>
                          {avgRx != null && (
                            <span className="text-[9px]" style={{ color: 'var(--pnm-text-muted)' }}>
                              {avgRx.toFixed(0)}
                            </span>
                          )}
                        </div>

                        {tot > 0 && (
                          <div className="mt-1">
                            <SegmentedHealthBar active={act} inactive={ina} invalid={inv} total={tot} height={2} />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Rack Ear */}
            <div
              style={{ backgroundColor: 'var(--pnm-bg-elevated)', borderColor: 'var(--pnm-border-default)' }}
              className="w-5 rounded-r-lg border flex flex-col items-center justify-between py-3 shrink-0"
            >
              <span className="w-2.5 h-2 rounded-full border" style={{ backgroundColor: 'var(--pnm-bg-canvas)', borderColor: 'var(--pnm-border-strong)' }} />
              <span className="w-2.5 h-2 rounded-full border" style={{ backgroundColor: 'var(--pnm-bg-canvas)', borderColor: 'var(--pnm-border-strong)' }} />
            </div>
          </div>
        </div>

        {/* Live SFP / Port Telemetry Strip for Hovered/Selected GPON Port */}
        {activePonObj && (
          <div
            style={{
              backgroundColor: 'var(--pnm-bg-canvas)',
              borderColor: 'var(--pnm-border-default)'
            }}
            className="px-3 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2.5 text-xs font-mono pnm-num"
          >
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <span
                style={{
                  backgroundColor: 'var(--pnm-ok-soft)',
                  borderColor: 'var(--pnm-ok-border)',
                  color: 'var(--pnm-ok)'
                }}
                className="px-2 py-0.5 rounded border font-semibold"
              >
                {activePonObj.iface}
              </span>
              <span className="text-[var(--pnm-text-secondary)]">
                ONUs: <strong style={{ color: 'var(--pnm-ok)' }}>{activePonObj.ponRow?.act ?? 0}</strong> ACT •{' '}
                <strong style={{ color: 'var(--pnm-warn)' }}>{activePonObj.ponRow?.ina ?? 0}</strong> INA •{' '}
                <strong style={{ color: 'var(--pnm-critical)' }}>{activePonObj.ponRow?.inv ?? 0}</strong> INV (
                {activePonObj.ponRow?.tot ?? 0})
              </span>
              {activePonObj.detail?.sfpDetail ? (
                <span className="text-[var(--pnm-text-secondary)]">
                  SFP {activePonObj.detail.sfpDetail.vendorName || ''}{' '}
                  {activePonObj.detail.sfpDetail.pn || ''} • TX{' '}
                  <strong style={{ color: 'var(--pnm-ok)' }}>
                    {activePonObj.detail.sfpDetail.txPowerDbm ?? '--'} dBm
                  </strong>{' '}
                  • RX{' '}
                  <strong style={{ color: 'var(--pnm-good)' }}>
                    {activePonObj.detail.sfpDetail.rxPowerDbm ?? '--'} dBm
                  </strong>{' '}
                  • {activePonObj.detail.sfpDetail.tempC?.toFixed(1) ?? '--'}°C
                </span>
              ) : activePonObj.sfp ? (
                <span className="text-[var(--pnm-text-secondary)]">
                  SFP PN {activePonObj.sfp.pn} • {activePonObj.sfp.tempC.toFixed(1)}°C • {activePonObj.sfp.status}
                </span>
              ) : (
                <span className="text-[var(--pnm-text-muted)]">SFP sem leitura detalhada em cache</span>
              )}
              {activePonObj.stats && (
                <span className="text-[var(--pnm-text-muted)]">
                  ↓{fmtKbps(activePonObj.stats.inputRateKbps)} ↑{fmtKbps(activePonObj.stats.outputRateKbps)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onOpenTab('olt-onus', { oltId: olt.id, iface: activePonObj.iface })}
                className="pnm-btn-primary px-2.5 py-1 text-[11px] font-sans"
              >
                Abrir {activePonObj.iface}
              </button>
              <button
                type="button"
                onClick={() => onCollectPonPort(olt.id, activePonObj.iface)}
                className="pnm-btn px-2.5 py-1 text-[11px] font-sans"
              >
                Ler Sinais SSH
              </button>
              <button
                type="button"
                onClick={() => onProvisionOnu(olt.id, activePonObj.iface)}
                className="pnm-btn px-2.5 py-1 text-[11px] font-sans"
              >
                + ONU
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Hardware Telemetry Cards */}
      {sum && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* CPU */}
          <div className="pnm-card-interactive p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--pnm-text-muted)]">
              <InfoTip term="cpu 5s" value={sum.cpu.fiveSec}>
                <span>CPU (5s / 1m / 5m)</span>
              </InfoTip>
              <Cpu className="w-3.5 h-3.5" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-mono pnm-num font-semibold text-[var(--pnm-text-primary)]">
                {sum.cpu.fiveSec ?? '--'}% / {sum.cpu.oneMin ?? '--'}% / {sum.cpu.fiveMin ?? '--'}%
              </div>
              <MiniSparkline
                values={[sum.cpu.fiveMin ?? 0, sum.cpu.oneMin ?? 0, sum.cpu.fiveSec ?? 0]}
                color="var(--pnm-ok)"
              />
            </div>
            <div className="h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--pnm-border-subtle)' }}>
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.min(100, Math.max(4, sum.cpu.fiveSec ?? 0))}%`,
                  backgroundColor: (sum.cpu.fiveSec ?? 0) > 85 ? 'var(--pnm-critical)' : 'var(--pnm-ok)'
                }}
              />
            </div>
            <div className="text-[10px] font-mono text-[var(--pnm-text-muted)] truncate">
              {sum.cpu.chipset || '--'} ({sum.cpu.coreClock || '--'})
            </div>
          </div>

          {/* RAM */}
          <div className="pnm-card-interactive p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--pnm-text-muted)]">
              <InfoTip term="memória" value={sum.memory.usedPct}>
                <span>Memória RAM</span>
              </InfoTip>
              <span className="font-mono pnm-num text-[10px] text-[var(--pnm-text-muted)]">
                {sum.memory.usedKb ? `${Math.round(sum.memory.usedKb / 1024)} MB` : '--'} /{' '}
                {sum.memory.totalKb ? `${Math.round(sum.memory.totalKb / 1024)} MB` : '--'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <div className="text-sm font-mono pnm-num font-semibold text-[var(--pnm-text-primary)]">
                {sum.memory.usedPct ?? '--'}%
              </div>
              <HardDrive className="w-3.5 h-3.5 text-[var(--pnm-text-muted)]" />
            </div>
            <div className="h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--pnm-border-subtle)' }}>
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.min(100, Math.max(4, sum.memory.usedPct ?? 0))}%`,
                  backgroundColor: (sum.memory.usedPct ?? 0) > 88 ? 'var(--pnm-warn)' : 'var(--pnm-good)'
                }}
              />
            </div>
            <div className="text-[10px] text-[var(--pnm-text-muted)]">Uso de memória em operação</div>
          </div>

          {/* Thermal */}
          <div className="pnm-card-interactive p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--pnm-text-muted)]">
              <InfoTip term="temperatura">
                <span>Sensores Térmicos</span>
              </InfoTip>
              <span
                style={{
                  color: sum.temperatures.some((t) => t.tempC > 65) ? 'var(--pnm-critical)' : 'var(--pnm-ok)'
                }}
                className="font-mono text-[10px] font-semibold"
              >
                {sum.temperatures.some((t) => t.tempC > 65) ? 'Alerta' : 'Nominal'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-mono pnm-num font-semibold text-[var(--pnm-text-primary)] truncate">
                {sum.temperatures.map((t) => `${t.location}: ${t.tempC.toFixed(1)}°C`).slice(0, 2).join(' • ') || '--'}
              </div>
              <Thermometer className="w-3.5 h-3.5 text-[var(--pnm-text-muted)] shrink-0" />
            </div>
            {(() => {
              const maxTemp = Math.max(0, ...sum.temperatures.map((t) => t.tempC));
              return (
                <div className="h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--pnm-border-subtle)' }}>
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(6, Math.round((maxTemp / 80) * 100)))}%`,
                      backgroundColor: maxTemp > 65 ? 'var(--pnm-critical)' : 'var(--pnm-warn)'
                    }}
                  />
                </div>
              );
            })()}
            <div className="text-[10px] text-[var(--pnm-text-muted)]">
              {sum.temperatures.length} sensores monitorados
            </div>
          </div>

          {/* Fans */}
          <div className="pnm-card-interactive p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--pnm-text-muted)]">
              <InfoTip term="fan">
                <span>Coolers / Fans</span>
              </InfoTip>
              <Fan className="w-3.5 h-3.5" style={{ color: 'var(--pnm-ok)' }} />
            </div>
            <div className="text-sm font-mono pnm-num font-semibold text-[var(--pnm-text-primary)]">
              {sum.fanModuleStatus || `${sum.fans.length} Fans`}
            </div>
            {(() => {
              const avgDuty =
                sum.fans.length > 0
                  ? Math.round(sum.fans.reduce((acc, f) => acc + (f.dutyCycle || 0), 0) / sum.fans.length)
                  : 0;
              return (
                <div className="h-[3px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--pnm-border-subtle)' }}>
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(8, avgDuty))}%`,
                      backgroundColor: 'var(--pnm-text-secondary)'
                    }}
                  />
                </div>
              );
            })()}
            <div className="text-[10px] font-mono pnm-num text-[var(--pnm-text-muted)] truncate">
              {sum.fans.map((f) => `${f.location}:${f.dutyCycle}%`).join(' ') || 'Normal'}
            </div>
          </div>
        </div>
      )}

      {portCtx && (
        <ContextMenu
          x={portCtx.x}
          y={portCtx.y}
          onClose={() => setPortCtx(null)}
          items={[
            {
              label: `Abrir ONUs & Sinais (${portCtx.iface})`,
              icon: <Radio className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-onus', { oltId: olt.id, iface: portCtx.iface })
            },
            {
              label: `Ler Sinais, Perfis & MACs (${portCtx.iface})`,
              icon: <RefreshCw className="w-3.5 h-3.5" />,
              onClick: () => {
                onCollectPonPort(olt.id, portCtx.iface);
              }
            },
            {
              label: `Provisionar ONU em ${portCtx.iface}`,
              icon: <Plus className="w-3.5 h-3.5" />,
              divider: true,
              onClick: () => onProvisionOnu(olt.id, portCtx.iface)
            }
          ]}
        />
      )}
    </div>
  );
};
