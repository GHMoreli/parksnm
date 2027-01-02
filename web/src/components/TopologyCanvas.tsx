import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownUp,
  Globe,
  Grid,
  HardDrive,
  Layers,
  LayoutGrid,
  Lock,
  Maximize2,
  Network,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  Terminal,
  Unlock,
  Wifi,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import type {
  InspectorTarget,
  OltDevice,
  OltRuntimeState,
  OpticalBand,
  WorkspaceTabKind
} from '../types';
import { ContextMenu } from './ContextMenu';
import { SegmentedHealthBar } from './PrecisionUi';
import { useViewportProfile } from '../hooks/useViewportProfile';
import { getOltAlias } from '../utils/oltDisplay';

interface TopologyCanvasProps {
  cityName: string;
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  positions: Record<string, { x: number; y: number }>;
  onSavePositions: (next: Record<string, { x: number; y: number }>) => void;
  onInspect: (target: InspectorTarget) => void;
  onOpenTab: (
    kind: WorkspaceTabKind,
    opts?: { oltId?: string; iface?: string; opticalBand?: 'ALL' | OpticalBand }
  ) => void;
  onCollectSummary: (oltId: string) => void;
  onPingOlt: (oltId: string) => void;
  onRequestSaveStartup: (oltId: string) => void;
  onOpenSsh: (oltId: string) => void;
  isBackupMode?: boolean;
  activeIncidentsByOlt?: Record<string, number>;
}

function classifyOptical(status: string, powerLevelDbm: number | null): OpticalBand {
  if (/INACTIVE|INVALID/i.test(status) || powerLevelDbm === null) return 'inactive';
  if (powerLevelDbm < -28 || powerLevelDbm > -7) return 'critical';
  if (powerLevelDbm < -25.5) return 'warn';
  if (powerLevelDbm < -24) return 'good';
  return 'excellent';
}

function formatKbps(kbps: number) {
  if (kbps >= 1000000) return `${(kbps / 1000000).toFixed(2)}G`;
  if (kbps >= 1000) return `${Math.round(kbps / 1000)}M`;
  return `${Math.round(kbps)}K`;
}

function statusBadge(st?: OltRuntimeState) {
  if (!st || st.status === 'checking') return { label: 'Verificando', dot: 'bg-zinc-500', text: 'text-zinc-400' };
  if (st.status === 'online') return { label: 'Online', dot: 'bg-emerald-400', text: 'text-emerald-400' };
  if (st.status === 'degraded') return { label: 'Latência', dot: 'bg-amber-400', text: 'text-amber-400' };
  return { label: 'Offline', dot: 'bg-rose-500', text: 'text-rose-400' };
}

interface OltTopologyCardProps {
  olt: OltDevice;
  st?: OltRuntimeState;
  isCanvas: boolean;
  pos: { x: number; y: number };
  isSelected: boolean;
  isHovered: boolean;
  matchesSearch: boolean;
  locked: boolean;
  isBackupMode: boolean;
  realAlertCount: number;
  onHoverChange: (oltId: string | null) => void;
  onPointerDown?: (e: React.PointerEvent, oltId: string) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerUp?: (e: React.PointerEvent) => void;
  onInspect: (target: InspectorTarget) => void;
  onOpenTab: TopologyCanvasProps['onOpenTab'];
  onOpenSsh: (oltId: string) => void;
  onOpenContext: (x: number, y: number, olt: OltDevice) => void;
}

const OltTopologyCard = React.memo<OltTopologyCardProps>(
  ({
    olt,
    st,
    isCanvas,
    pos,
    isSelected,
    isHovered,
    matchesSearch,
    locked,
    isBackupMode,
    realAlertCount,
    onHoverChange,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onInspect,
    onOpenTab,
    onOpenSsh,
    onOpenContext
  }) => {
    const badge = statusBadge(st);
    const sum = st?.summary;
    const aliasLabel = getOltAlias(olt);
    let act = 0;
    let ina = 0;
    let inv = 0;
    let tot = 0;
    for (const p of sum?.ponSummary || []) {
      act += p.act;
      ina += p.ina;
      inv += p.inv;
      tot += p.tot;
    }
    let upIn = 0;
    let upOut = 0;
    for (const iface of sum?.interfaces || []) {
      if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(iface.iface) && iface.lineProtocol === 'up') {
        upIn += iface.inputRateKbps;
        upOut += iface.outputRateKbps;
      }
    }
    const unconf = sum?.unconfiguredOnus?.length || 0;
    const alertCount = realAlertCount + (st?.overload?.state === 'protected' ? 1 : 0);

    return (
      <div
        data-pnm-olt-card="1"
        style={
          isCanvas
            ? {
                left: pos.x,
                top: pos.y,
                width: 256,
                height: 126,
                minHeight: 126,
                maxHeight: 126,
                overflow: 'hidden',
                backgroundColor: isSelected ? 'var(--pnm-bg-elevated)' : 'var(--pnm-bg-surface)',
                borderColor: isSelected
                  ? 'var(--pnm-accent)'
                  : isHovered
                  ? 'var(--pnm-border-strong)'
                  : 'var(--pnm-border-default)'
              }
            : {
                height: 126,
                minHeight: 126,
                maxHeight: 126,
                overflow: 'hidden',
                backgroundColor: isSelected ? 'var(--pnm-bg-elevated)' : 'var(--pnm-bg-surface)',
                borderColor: isSelected
                  ? 'var(--pnm-accent)'
                  : isHovered
                  ? 'var(--pnm-border-strong)'
                  : 'var(--pnm-border-default)'
              }
        }
        onMouseEnter={() => onHoverChange(olt.id)}
        onMouseLeave={() => onHoverChange(null)}
        onPointerDown={isCanvas && onPointerDown ? (e) => onPointerDown(e, olt.id) : undefined}
        onPointerMove={isCanvas ? onPointerMove : undefined}
        onPointerUp={isCanvas ? onPointerUp : undefined}
        onClick={() => onInspect({ kind: 'olt', oltId: olt.id })}
        onDoubleClick={() => onOpenTab('olt-shelf', { oltId: olt.id })}
        onContextMenu={(e) => {
          e.preventDefault();
          onInspect({ kind: 'olt', oltId: olt.id });
          onOpenContext(e.clientX, e.clientY, olt);
        }}
        className={`group pnm-olt-card pnm-card-interactive flex flex-col justify-between ${
          isCanvas ? 'absolute select-none' : ''
        } rounded-lg px-3 py-2 border ${
          !locked && isCanvas ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
        } ${isSelected ? 'pnm-olt-card-selected' : ''} ${!matchesSearch ? 'opacity-25' : ''}`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${badge.dot}`} />
            <span
              className="text-xs font-semibold truncate text-[var(--pnm-text-primary)]"
              title={`${aliasLabel} (${olt.name})`}
            >
              {aliasLabel}
            </span>
            <span className="text-[10px] font-mono pnm-num text-[var(--pnm-text-muted)] truncate">
              {olt.host}
            </span>
            {olt.passwordLocked && <Lock className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--pnm-warn)' }} />}
          </div>

          <div className="flex items-center gap-1.5 shrink-0 font-mono pnm-num text-[10px] whitespace-nowrap">
            {alertCount > 0 && (
              <span title={`${alertCount} incidente(s) ativo(s) ou sobrecarga`} style={{ color: 'var(--pnm-critical)' }}>
                ▲ {alertCount}
              </span>
            )}
            <span className={badge.text}>
              {st?.latencyMs != null ? `${st.latencyMs}ms` : badge.label}
            </span>
          </div>
        </div>

        <div className="space-y-1 text-[10px] font-mono pnm-num text-[var(--pnm-text-muted)]">
          <div className="flex items-center justify-between gap-2 whitespace-nowrap">
            <span className="truncate">
              {sum
                ? `CPU ${sum.cpu.fiveSec ?? '--'}% • RAM ${sum.memory.usedPct ?? '--'}%`
                : st?.sshBusy
                ? 'Lendo SSH...'
                : isBackupMode
                ? 'Sob demanda'
                : 'Aguardando'}
            </span>
            {unconf > 0 && (
              <span className="shrink-0" style={{ color: 'var(--pnm-good)' }}>Desp. +{unconf}</span>
            )}
          </div>
          {sum ? (
            <div className="flex items-center justify-between gap-1.5 text-[var(--pnm-text-secondary)] whitespace-nowrap">
              <span className="shrink-0">
                ONUs <strong style={{ color: 'var(--pnm-ok)' }}>{act}</strong>/
                <strong style={{ color: 'var(--pnm-warn)' }}>{ina}</strong>/{tot}
              </span>
              <span className="truncate text-right">
                {upIn > 0 || upOut > 0
                  ? `↓${formatKbps(upIn)} ↑${formatKbps(upOut)}`
                  : sum.version.systemVersion
                  ? `FW ${sum.version.systemVersion}`
                  : '--'}
              </span>
            </div>
          ) : (
            <div className="h-[15px]" />
          )}
        </div>

        <SegmentedHealthBar active={act} inactive={ina} invalid={inv} total={Math.max(1, tot)} height={2} />

        <div
          className="pt-1 border-t flex items-center justify-between gap-1"
          style={{ borderColor: 'var(--pnm-border-subtle)' }}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenTab('olt-shelf', { oltId: olt.id });
              }}
              className="pnm-btn px-1.5 h-[22px] text-[10px] leading-none inline-flex items-center"
            >
              Chassi
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenTab('olt-onus', { oltId: olt.id });
              }}
              className="pnm-btn px-1.5 h-[22px] text-[10px] leading-none inline-flex items-center"
            >
              ONUs
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenTab('olt-history', { oltId: olt.id });
              }}
              title="Histórico SQL da OLT"
              className="pnm-btn px-1.5 h-[22px] text-[10px] leading-none inline-flex items-center"
            >
              Hist.
            </button>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenSsh(olt.id);
            }}
            title="Terminal SSH"
            className="pnm-btn px-1.5 h-[22px] text-[10px] leading-none inline-flex items-center gap-1"
          >
            <Terminal className="w-2.5 h-2.5" style={{ color: 'var(--pnm-ok)' }} />
            <span className="hidden sm:inline">SSH</span>
          </button>
        </div>
      </div>
    );
  },
  (prev, next) => {
    const pSum = prev.st?.summary;
    const nSum = next.st?.summary;
    return (
      prev.olt.id === next.olt.id &&
      prev.olt.name === next.olt.name &&
      prev.olt.alias === next.olt.alias &&
      prev.olt.host === next.olt.host &&
      Boolean(prev.olt.passwordLocked) === Boolean(next.olt.passwordLocked) &&
      prev.isCanvas === next.isCanvas &&
      prev.pos.x === next.pos.x &&
      prev.pos.y === next.pos.y &&
      prev.isSelected === next.isSelected &&
      prev.isHovered === next.isHovered &&
      prev.matchesSearch === next.matchesSearch &&
      prev.locked === next.locked &&
      prev.isBackupMode === next.isBackupMode &&
      prev.realAlertCount === next.realAlertCount &&
      prev.st?.status === next.st?.status &&
      prev.st?.latencyMs === next.st?.latencyMs &&
      prev.st?.sshBusy === next.st?.sshBusy &&
      prev.st?.overload?.state === next.st?.overload?.state &&
      pSum?.collectedAt === nSum?.collectedAt &&
      pSum?.cpu?.fiveSec === nSum?.cpu?.fiveSec &&
      pSum?.memory?.usedPct === nSum?.memory?.usedPct &&
      (pSum?.unconfiguredOnus?.length || 0) === (nSum?.unconfiguredOnus?.length || 0) &&
      (pSum?.ponSummary?.length || 0) === (nSum?.ponSummary?.length || 0)
    );
  }
);

function buildDefaultPositions(olts: OltDevice[]): Record<string, { x: number; y: number }> {
  const cols = 4;
  const startX = 64;
  const startY = 128;
  const stepX = 276;
  const stepY = 148;
  const out: Record<string, { x: number; y: number }> = {};
  olts.forEach((o, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    out[o.id] = { x: startX + col * stepX, y: startY + row * stepY };
  });
  return out;
}

export const TopologyCanvas: React.FC<TopologyCanvasProps> = ({
  cityName,
  olts,
  states,
  selectedOltId,
  positions,
  onSavePositions,
  onInspect,
  onOpenTab,
  onCollectSummary,
  onPingOlt,
  onRequestSaveStartup,
  onOpenSsh,
  isBackupMode = false,
  activeIncidentsByOlt
}) => {
  const viewport = useViewportProfile();
  const [viewMode, setViewMode] = useState<'canvas' | 'grid'>(() =>
    typeof window !== 'undefined' && window.innerWidth <= 960 ? 'grid' : 'canvas'
  );
  const [hoveredOltId, setHoveredOltId] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [filterText, setFilterText] = useState('');
  const [localPos, setLocalPos] = useState<Record<string, { x: number; y: number }>>({});
  const [ctx, setCtx] = useState<{ x: number; y: number; olt: OltDevice } | null>(null);

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVis = () => {
      document.documentElement.setAttribute('data-doc-hidden', document.hidden ? '1' : '0');
    };
    syncVis();
    document.addEventListener('visibilitychange', syncVis);
    return () => {
      document.removeEventListener('visibilitychange', syncVis);
      document.documentElement.removeAttribute('data-doc-hidden');
    };
  }, []);

  React.useEffect(() => {
    if (viewport.isPortraitNarrow) {
      setViewMode('grid');
    }
  }, [viewport.isPortraitNarrow]);

  const dragRef = useRef<{
    oltId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const effectivePositions = useMemo(() => {
    const defaults = buildDefaultPositions(olts);
    const merged: Record<string, { x: number; y: number }> = {};
    for (const o of olts) {
      merged[o.id] = localPos[o.id] || positions[o.id] || defaults[o.id];
    }
    return merged;
  }, [olts, positions, localPos]);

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
        unconfCount += sum.unconfiguredOnus?.length || 0;
        for (const iface of sum.interfaces || []) {
          if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(iface.iface) && iface.lineProtocol === 'up') {
            uplinkInKbps += iface.inputRateKbps;
            uplinkOutKbps += iface.outputRateKbps;
          }
        }
      }
      for (const det of Object.values(st.ponDetails || {})) {
        for (const u of det.onus || []) {
          opticalCounts[classifyOptical(u.status, u.powerLevelDbm)]++;
        }
      }
    }

    const totalOpticalMeasured =
      opticalCounts.excellent +
      opticalCounts.good +
      opticalCounts.warn +
      opticalCounts.critical +
      opticalCounts.inactive;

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
      totalOpticalMeasured
    };
  }, [olts, states]);

  const handlePointerDown = React.useCallback(
    (e: React.PointerEvent, oltId: string) => {
      if (locked || e.button !== 0) return;
      if ((e.target as HTMLElement | null)?.closest('button, a, input, select')) return;
      const pos = effectivePositions[oltId] || { x: 80, y: 120 };
      dragRef.current = {
        oltId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: pos.x,
        origY: pos.y,
        moved: false
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [locked, effectivePositions]
  );

  const handlePointerMove = React.useCallback(
    (e: React.PointerEvent) => {
      if (!dragRef.current) return;
      const d = dragRef.current;
      const dx = (e.clientX - d.startClientX) / zoom;
      const dy = (e.clientY - d.startClientY) / zoom;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
      if (!d.moved) return;
      const nx = Math.max(16, Math.round((d.origX + dx) / 12) * 12);
      const ny = Math.max(84, Math.round((d.origY + dy) / 12) * 12);
      setLocalPos((prev) => ({ ...prev, [d.oltId]: { x: nx, y: ny } }));
    },
    [zoom]
  );

  const handlePointerUp = React.useCallback(
    (e: React.PointerEvent) => {
      if (!dragRef.current) return;
      const d = dragRef.current;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      dragRef.current = null;
      if (d.moved) {
        const next = { ...effectivePositions, ...(localPos[d.oltId] ? { [d.oltId]: localPos[d.oltId] } : {}) };
        onSavePositions(next);
      }
    },
    [effectivePositions, localPos, onSavePositions]
  );

  const handleAutoArrange = () => {
    const arranged = buildDefaultPositions(olts);
    setLocalPos(arranged);
    onSavePositions(arranged);
  };

  const q = filterText.trim().toLowerCase();
  const hubX = 560;
  const hubY = 44;

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--pnm-bg-canvas)' }}>
      {/* Topology Toolbar + Live Metrics Strip */}
      <div
        style={{
          backgroundColor: 'var(--pnm-bg-surface)',
          borderColor: 'var(--pnm-border-default)'
        }}
        className="pnm-compact-y px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
      >
        <div className="pnm-toolbar-scroll gap-3 text-[11px] font-mono pnm-num text-[var(--pnm-text-secondary)]">
          <span className="flex items-center gap-1.5 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full pnm-led-pulse" style={{ backgroundColor: 'var(--pnm-ok)' }} />
            <span>
              OLTs: <strong style={{ color: 'var(--pnm-ok)' }}>{cityStats.onlineOlts}/{olts.length} UP</strong>
            </span>
          </span>
          <span style={{ color: 'var(--pnm-border-strong)' }}>|</span>
          <span className="shrink-0">
            ONUs: <strong style={{ color: 'var(--pnm-ok)' }}>{cityStats.actOnus.toLocaleString('pt-BR')}</strong> ACT •{' '}
            <strong style={{ color: 'var(--pnm-warn)' }}>{cityStats.inaOnus.toLocaleString('pt-BR')}</strong> INA •{' '}
            <strong style={{ color: 'var(--pnm-critical)' }}>{cityStats.invOnus.toLocaleString('pt-BR')}</strong> INV ({cityStats.totOnus.toLocaleString('pt-BR')})
          </span>
          <span style={{ color: 'var(--pnm-border-strong)' }} className="hidden sm:inline">|</span>
          <span className="hidden sm:inline-flex items-center gap-1 shrink-0">
            <ArrowDownUp className="w-3 h-3" style={{ color: 'var(--pnm-text-muted)' }} />
            ↓ {formatKbps(cityStats.uplinkInKbps)} • ↑ {formatKbps(cityStats.uplinkOutKbps)}
          </span>
        </div>

        <div className="pnm-toolbar-scroll gap-1.5 shrink-0">
          <div className="relative shrink-0">
            <Search className="w-3 h-3 absolute left-2 top-1.5" style={{ color: 'var(--pnm-text-muted)' }} />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filtrar OLT no mapa..."
              style={{
                backgroundColor: 'var(--pnm-bg-canvas)',
                borderColor: 'var(--pnm-border-default)',
                color: 'var(--pnm-text-primary)'
              }}
              className="border rounded-md pl-6 pr-2 py-0.5 text-[11px] w-36 sm:w-44 focus:outline-none focus:border-[var(--pnm-border-focus)]"
            />
          </div>

          <div
            style={{
              backgroundColor: 'var(--pnm-bg-canvas)',
              borderColor: 'var(--pnm-border-default)'
            }}
            className="flex items-center gap-0.5 p-0.5 rounded border text-[10px] shrink-0"
          >
            <button
              type="button"
              onClick={() => setViewMode('canvas')}
              style={
                viewMode === 'canvas'
                  ? { backgroundColor: 'var(--pnm-bg-hover)', color: 'var(--pnm-text-primary)' }
                  : undefined
              }
              className={`pnm-pill flex items-center gap-1 px-2 py-0.5 rounded ${
                viewMode === 'canvas' ? 'font-medium' : 'text-[var(--pnm-text-muted)]'
              }`}
            >
              <Network className="w-3 h-3" /> Mapa
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              style={
                viewMode === 'grid'
                  ? { backgroundColor: 'var(--pnm-bg-hover)', color: 'var(--pnm-text-primary)' }
                  : undefined
              }
              className={`pnm-pill flex items-center gap-1 px-2 py-0.5 rounded ${
                viewMode === 'grid' ? 'font-medium' : 'text-[var(--pnm-text-muted)]'
              }`}
            >
              <LayoutGrid className="w-3 h-3" /> Grade
            </button>
          </div>

          {viewMode === 'canvas' && (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
                title="Reduzir Zoom"
                className="pnm-btn p-1"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Resetar Zoom"
                className="pnm-btn px-1.5 py-0.5 text-[10px] font-mono pnm-num"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.4, Number((z + 0.1).toFixed(2))))}
                title="Aumentar Zoom"
                className="pnm-btn p-1"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleAutoArrange}
                title="Auto-organizar posições em grade"
                className="pnm-btn hidden sm:flex items-center gap-1 px-2 py-0.5 text-[10px]"
              >
                <Grid className="w-3 h-3" /> Auto
              </button>
              <button
                type="button"
                onClick={() => setLocked((v) => !v)}
                title={locked ? 'Destravar movimentação de nós' : 'Travar layout da topologia'}
                style={
                  locked
                    ? {
                        backgroundColor: 'var(--pnm-warn-soft)',
                        borderColor: 'var(--pnm-warn-border)',
                        color: 'var(--pnm-warn)'
                      }
                    : undefined
                }
                className="pnm-btn hidden sm:flex items-center gap-1 px-2 py-0.5 text-[10px]"
              >
                {locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Optical Power Distribution Strip */}
      {cityStats.totalOpticalMeasured > 0 && (
        <div
          style={{
            backgroundColor: 'var(--pnm-bg-shell)',
            borderColor: 'var(--pnm-border-subtle)'
          }}
          className="px-3 py-1 border-b flex flex-wrap items-center justify-between gap-2.5 text-[10px] font-mono pnm-num shrink-0"
        >
          <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-md">
            <span className="text-[var(--pnm-text-muted)] shrink-0">
              Potência Óptica ({cityStats.totalOpticalMeasured.toLocaleString('pt-BR')})
            </span>
            <div
              className="flex-1 h-1.5 rounded-full overflow-hidden flex"
              style={{ backgroundColor: 'var(--pnm-border-default)' }}
            >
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

          <div className="pnm-toolbar-scroll gap-2">
            {(
              [
                { band: 'excellent', label: 'Excelente ≥-24', color: 'var(--pnm-ok)' },
                { band: 'good', label: 'Bom', color: 'var(--pnm-good)' },
                { band: 'warn', label: 'Atenção', color: 'var(--pnm-warn)' },
                { band: 'critical', label: 'Crítico', color: 'var(--pnm-critical)' },
                { band: 'inactive', label: 'INA/INV', color: 'var(--pnm-offline)' }
              ] as const
            ).map((b) => (
              <button
                key={b.band}
                type="button"
                onClick={() => onOpenTab('global-query', { opticalBand: b.band })}
                title="Abrir na Consulta Global de ONUs"
                className="pnm-pill inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--pnm-bg-elevated)] text-[var(--pnm-text-secondary)] shrink-0"
              >
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: b.color }} />
                <span>{b.label}:</span>
                <strong style={{ color: 'var(--pnm-text-primary)' }}>
                  {cityStats.opticalCounts[b.band].toLocaleString('pt-BR')}
                </strong>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Topology Workspace */}
      {viewMode === 'canvas' ? (
        <div className="flex-1 overflow-auto oled-grid-bg relative">
          <div
            style={{
              width: 1220,
              height: 680,
              transform: `scale(${zoom})`,
              transformOrigin: '0 0'
            }}
            className="relative"
          >
            {/* Smooth Bezier Vector Links + Animated Optical Flow from Core Hub to each OLT */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none">
              {olts.map((o) => {
                const pos = effectivePositions[o.id] || { x: 80, y: 120 };
                const st = states[o.id];
                const isUp = st?.status === 'online' || st?.status === 'degraded';
                const active = selectedOltId === o.id || hoveredOltId === o.id;
                const x1 = hubX;
                const y1 = hubY + 18;
                const x2 = pos.x + 128;
                const y2 = pos.y + 4;
                const midY = y1 + (y2 - y1) * 0.52;
                const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
                const upIfaces = (st?.summary?.interfaces || []).filter(
                  (i) => String(i.lineProtocol || '').toLowerCase() === 'up' || (i.inputRateKbps || 0) + (i.outputRateKbps || 0) > 0
                );
                const trafficKbps = upIfaces.reduce(
                  (acc, i) => acc + (i.inputRateKbps || 0) + (i.outputRateKbps || 0),
                  0
                );
                const flowDurSec = active
                  ? 1.75
                  : trafficKbps > 500_000
                    ? 2.0
                    : trafficKbps > 50_000
                      ? 2.6
                      : 3.3;
                return (
                  <g key={o.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke={!isUp ? 'var(--pnm-critical)' : active ? 'var(--pnm-accent)' : 'var(--pnm-link-line)'}
                      strokeWidth={active ? 2.1 : 1.3}
                      strokeOpacity={active ? 0.95 : !isUp ? 0.7 : 0.48}
                      strokeDasharray={!isUp ? '3 3' : undefined}
                      style={{ transition: 'stroke 150ms, stroke-width 150ms, stroke-opacity 150ms' }}
                    />
                    {isUp && (
                      <>
                        <path
                          d={d}
                          fill="none"
                          stroke={active ? 'var(--pnm-accent)' : 'var(--pnm-ok)'}
                          strokeWidth={active ? 2.4 : 1.6}
                          strokeOpacity={active ? 0.95 : 0.78}
                          strokeLinecap="round"
                          strokeDasharray="6 18"
                          className="pnm-cable-flow"
                          style={{ animationDuration: `${flowDurSec.toFixed(2)}s` }}
                        />
                        <path
                          d={d}
                          fill="none"
                          stroke={active ? 'var(--pnm-accent)' : 'var(--pnm-good)'}
                          strokeWidth={active ? 3.0 : 2.1}
                          strokeOpacity={active ? 1 : 0.85}
                          strokeLinecap="round"
                          strokeDasharray="2 22"
                          className="pnm-cable-flow-pulse"
                          style={{ animationDuration: `${(flowDurSec * 0.72).toFixed(2)}s` }}
                        />
                      </>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Central City Core Hub Node */}
            <div
              style={{
                left: hubX - 110,
                top: hubY - 14,
                width: 220,
                backgroundColor: 'var(--pnm-bg-surface)',
                borderColor: 'var(--pnm-border-strong)'
              }}
              onClick={() => onInspect({ kind: 'city' })}
              className="absolute pnm-hub-node pnm-card-interactive rounded-lg px-3.5 py-2 border flex items-center justify-between cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full shrink-0 pnm-led-pulse" style={{ backgroundColor: 'var(--pnm-ok)' }} />
                <span className="text-xs font-semibold text-[var(--pnm-text-primary)] truncate">{cityName}</span>
              </div>
              <span className="text-[10px] font-mono pnm-num font-semibold shrink-0" style={{ color: 'var(--pnm-ok)' }}>
                {cityStats.onlineOlts}/{olts.length} UP
              </span>
            </div>

            {olts.map((olt) => {
              const aliasLabel = getOltAlias(olt);
              const matchesSearch =
                !q ||
                olt.name.toLowerCase().includes(q) ||
                aliasLabel.toLowerCase().includes(q) ||
                olt.host.toLowerCase().includes(q);
              return (
                <OltTopologyCard
                  key={olt.id}
                  olt={olt}
                  st={states[olt.id]}
                  isCanvas
                  pos={effectivePositions[olt.id] || { x: 80, y: 120 }}
                  isSelected={selectedOltId === olt.id}
                  isHovered={hoveredOltId === olt.id}
                  matchesSearch={matchesSearch}
                  locked={locked}
                  isBackupMode={isBackupMode}
                  realAlertCount={activeIncidentsByOlt?.[olt.id] || 0}
                  onHoverChange={setHoveredOltId}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onInspect={onInspect}
                  onOpenTab={onOpenTab}
                  onOpenSsh={onOpenSsh}
                  onOpenContext={(x, y, o) => setCtx({ x, y, olt: o })}
                />
              );
            })}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-auto oled-grid-bg p-3 sm:p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 max-w-7xl mx-auto">
            {olts.map((olt) => {
              const aliasLabel = getOltAlias(olt);
              const matchesSearch =
                !q ||
                olt.name.toLowerCase().includes(q) ||
                aliasLabel.toLowerCase().includes(q) ||
                olt.host.toLowerCase().includes(q);
              return (
                <OltTopologyCard
                  key={olt.id}
                  olt={olt}
                  st={states[olt.id]}
                  isCanvas={false}
                  pos={effectivePositions[olt.id] || { x: 80, y: 120 }}
                  isSelected={selectedOltId === olt.id}
                  isHovered={hoveredOltId === olt.id}
                  matchesSearch={matchesSearch}
                  locked={locked}
                  isBackupMode={isBackupMode}
                  realAlertCount={activeIncidentsByOlt?.[olt.id] || 0}
                  onHoverChange={setHoveredOltId}
                  onInspect={onInspect}
                  onOpenTab={onOpenTab}
                  onOpenSsh={onOpenSsh}
                  onOpenContext={(x, y, o) => setCtx({ x, y, olt: o })}
                />
              );
            })}
          </div>
        </div>
      )}

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            {
              label: `Abrir Chassi / Faceplate (${ctx.olt.name})`,
              icon: <Server className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-shelf', { oltId: ctx.olt.id })
            },
            {
              label: 'Gerenciar ONUs & Sinais',
              icon: <Radio className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-onus', { oltId: ctx.olt.id })
            },
            {
              label: 'Desprovisionadas da OLT',
              icon: <Plus className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-unauth', { oltId: ctx.olt.id })
            },
            {
              label: 'Profiles, VLANs & Blacklist',
              icon: <Layers className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-profiles', { oltId: ctx.olt.id })
            },
            {
              label: 'Tráfego & Backups',
              icon: <HardDrive className="w-3.5 h-3.5" />,
              onClick: () => onOpenTab('olt-traffic', { oltId: ctx.olt.id })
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
              label: 'Salvar Startup (copy r s)',
              icon: <Save className="w-3.5 h-3.5" />,
              onClick: () => onRequestSaveStartup(ctx.olt.id)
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
    </div>
  );
};
