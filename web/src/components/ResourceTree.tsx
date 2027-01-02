import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  HardDrive,
  Layers,
  Lock,
  Network,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldAlert,
  Terminal,
  Wifi,
  X
} from 'lucide-react';
import type { InspectorTarget, OltDevice, OltRuntimeState, WorkspaceTabKind } from '../types';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { InfoTip } from './InfoTip';
import { SegmentedHealthBar } from './PrecisionUi';
import { formatOltLabel, getOltAlias } from '../utils/oltDisplay';

interface ResourceTreeProps {
  cityName: string;
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  inspectorTarget: InspectorTarget;
  onInspect: (target: InspectorTarget) => void;
  onOpenTab: (
    kind: WorkspaceTabKind,
    opts?: {
      oltId?: string;
      iface?: string;
      operationsSubTab?: 'incidents' | 'alarms' | 'maintenance' | 'reports' | 'notes';
    }
  ) => void;
  onCollectSummary: (oltId: string) => void;
  onCollectPonPort: (oltId: string, iface: string) => void;
  onProvisionOnu: (oltId: string, iface: string) => void;
  onRequestSaveStartup: (oltId: string) => void;
  onOpenSsh: (oltId?: string) => void;
  onOpenMassOutages?: () => void;
  confirmedOutagesCount?: number;
  possibleOutagesCount?: number;
  verifyingOutagesCount?: number;
  onPingOlt: (oltId: string) => void;
  onPingAll: () => void;
  onRefreshProgressive: () => void;
  onOpenAddOlt: () => void;
  unconfCount?: number;
  blacklistCount?: number;
  clusterNodesCount?: number;
  canSeeCluster?: boolean;
  isNocOrAdmin?: boolean;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
}

export const ResourceTree: React.FC<ResourceTreeProps> = ({
  cityName,
  olts,
  states,
  inspectorTarget,
  onInspect,
  onOpenTab,
  onCollectSummary,
  onCollectPonPort,
  onProvisionOnu,
  onRequestSaveStartup,
  onOpenSsh,
  onOpenMassOutages,
  confirmedOutagesCount = 0,
  possibleOutagesCount = 0,
  verifyingOutagesCount = 0,
  onPingOlt,
  onPingAll,
  onRefreshProgressive,
  onOpenAddOlt,
  unconfCount = 0,
  blacklistCount = 0,
  clusterNodesCount = 0,
  canSeeCluster = false,
  isNocOrAdmin = false,
  isDrawer = false,
  onCloseDrawer
}) => {
  const [query, setQuery] = useState('');
  const [expandedOlts, setExpandedOlts] = useState<Record<string, boolean>>({});
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [ctx, setCtx] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  const q = query.trim().toLowerCase();
  const filtered = olts.filter(
    (o) =>
      !q ||
      o.name.toLowerCase().includes(q) ||
      getOltAlias(o).toLowerCase().includes(q) ||
      o.host.toLowerCase().includes(q) ||
      o.originGroup.toLowerCase().includes(q)
  );

  const toggleOlt = (oltId: string) => {
    setExpandedOlts((prev) => ({ ...prev, [oltId]: !prev[oltId] }));
  };

  const toggleFolder = (key: string) => {
    setExpandedFolders((prev) => ({ ...prev, [key]: prev[key] === false ? true : !prev[key] }));
  };

  const statusDot = (st?: OltRuntimeState) => {
    if (!st || st.status === 'checking') return 'bg-zinc-500 animate-pulse';
    if (st.status === 'online') return 'bg-emerald-400';
    if (st.status === 'degraded') return 'bg-amber-400';
    return 'bg-rose-500';
  };

  const openCityCtx = (e: React.MouseEvent) => {
    e.preventDefault();
    onInspect({ kind: 'city' });
    setCtx({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Abrir Topologia Principal',
          icon: <Network className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('topology')
        },
        {
          label: 'Consulta Global de ONUs',
          icon: <Search className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('global-query')
        },
        {
          label: 'Desprovisionadas Geral',
          icon: <Radio className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('global-unauth')
        },
        {
          label: 'Blacklist Geral',
          icon: <Ban className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('global-blacklist')
        },
        {
          label: 'Anomalias & Duplicadas',
          icon: <AlertTriangle className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('global-anomalies')
        },
        {
          label: 'Ping ICMP / TCP em Todas',
          icon: <Wifi className="w-3.5 h-3.5" />,
          divider: true,
          onClick: onPingAll
        },
        {
          label: 'Re-sincronizar OLTs & PONs',
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          onClick: onRefreshProgressive
        },
        {
          label: 'Anexar Nova OLT...',
          icon: <Plus className="w-3.5 h-3.5" />,
          divider: true,
          onClick: onOpenAddOlt
        }
      ]
    });
  };

  const openOltCtx = (e: React.MouseEvent, olt: OltDevice) => {
    e.preventDefault();
    onInspect({ kind: 'olt', oltId: olt.id });
    setCtx({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: `Abrir Chassi / Faceplate (${olt.name})`,
          icon: <Server className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-shelf', { oltId: olt.id })
        },
        {
          label: 'Portas GPON & ONUs',
          icon: <Radio className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-onus', { oltId: olt.id })
        },
        {
          label: 'Desprovisionadas da OLT',
          icon: <Plus className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-unauth', { oltId: olt.id })
        },
        {
          label: 'Profiles, VLANs & Blacklist',
          icon: <Layers className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-profiles', { oltId: olt.id })
        },
        {
          label: 'Tráfego & Backups',
          icon: <HardDrive className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-traffic', { oltId: olt.id })
        },
        {
          label: 'Atualizar Resumo (SSH)',
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          divider: true,
          onClick: () => onCollectSummary(olt.id)
        },
        {
          label: 'Ping ICMP / TCP Agora',
          icon: <Wifi className="w-3.5 h-3.5" />,
          onClick: () => onPingOlt(olt.id)
        },
        {
          label: 'Salvar Startup (copy r s)',
          icon: <Save className="w-3.5 h-3.5" />,
          onClick: () => onRequestSaveStartup(olt.id)
        },
        {
          label: 'Abrir Terminal SSH',
          icon: <Terminal className="w-3.5 h-3.5" />,
          divider: true,
          onClick: () => onOpenSsh(olt.id)
        }
      ]
    });
  };

  const openPonCtx = (e: React.MouseEvent, olt: OltDevice, iface: string) => {
    e.preventDefault();
    onInspect({ kind: 'pon', oltId: olt.id, iface });
    setCtx({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: `Abrir ONUs & Sinais (${iface})`,
          icon: <Radio className="w-3.5 h-3.5" />,
          onClick: () => onOpenTab('olt-onus', { oltId: olt.id, iface })
        },
        {
          label: `Ler Sinais, Perfis & MACs agora (${iface})`,
          icon: <RefreshCw className="w-3.5 h-3.5" />,
          onClick: () => {
            onOpenTab('olt-onus', { oltId: olt.id, iface });
            onCollectPonPort(olt.id, iface);
          }
        },
        {
          label: `Provisionar ONU em ${iface}`,
          icon: <Plus className="w-3.5 h-3.5" />,
          divider: true,
          onClick: () => onProvisionOnu(olt.id, iface)
        }
      ]
    });
  };

  const openAndMaybeClose = (fn: () => void) => {
    fn();
    if (isDrawer) onCloseDrawer?.();
  };

  return (
    <aside
      style={{
        width: isDrawer ? 'min(264px, 84vw)' : 'var(--pnm-sidebar-w)',
        backgroundColor: 'var(--pnm-bg-shell)',
        borderColor: 'var(--pnm-border-default)'
      }}
      className={`${
        isDrawer ? 'fixed inset-y-0 left-0 z-50 shadow-2xl pnm-drawer-left' : 'shrink-0'
      } border-r flex flex-col select-none`}
    >
      {/* Tree Header */}
      <div
        className="p-2.5 border-b space-y-2 shrink-0"
        style={{ borderColor: 'var(--pnm-border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="text-[10px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--pnm-text-secondary)' }}
          >
            Árvore de Rede
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openAndMaybeClose(onOpenAddOlt)}
              title="Anexar OLT"
              className="pnm-btn p-1"
            >
              <Plus className="w-3 h-3" />
            </button>
            {isDrawer && onCloseDrawer && (
              <button
                type="button"
                onClick={onCloseDrawer}
                title="Fechar Árvore"
                className="pnm-btn p-1"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="relative">
          <Search
            className="w-3 h-3 absolute left-2.5 top-2"
            style={{ color: 'var(--pnm-text-muted)' }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filtrar OLT ou IP..."
            style={{
              backgroundColor: 'var(--pnm-bg-canvas)',
              borderColor: 'var(--pnm-border-default)',
              color: 'var(--pnm-text-primary)'
            }}
            className="w-full border rounded-md pl-7 pr-2.5 py-1 text-[11px] focus:outline-none focus:border-[var(--pnm-border-focus)] transition-colors"
          />
        </div>
      </div>

      {/* 3-Level Hierarchical Tree */}
      <div className="flex-1 overflow-y-auto p-1.5 text-xs space-y-1">
        {/* Global Views (1-Click) */}
        <div className="space-y-0.5 pb-1.5 border-b" style={{ borderColor: 'var(--pnm-border-subtle)' }}>
          <button
            type="button"
            onClick={() =>
              openAndMaybeClose(() => {
                onInspect({ kind: 'city' });
                onOpenTab('topology');
              })
            }
            onContextMenu={openCityCtx}
            className={`pnm-row-interactive w-full flex items-center justify-between px-2 py-1 rounded text-[11px] border transition ${
              inspectorTarget.kind === 'city'
                ? 'pnm-tree-selected font-medium'
                : 'border-transparent text-[var(--pnm-text-primary)]'
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Network className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--pnm-accent)' }} />
              <span className="truncate">{cityName || 'Rede Unificada'}</span>
            </span>
            <span className="font-mono pnm-num text-[10px]" style={{ color: 'var(--pnm-text-secondary)' }}>
              {olts.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openAndMaybeClose(() => onOpenTab('global-unauth'))}
            className="pnm-row-interactive w-full flex items-center justify-between px-2 py-1 rounded text-[11px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Radio className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-good)' }} />
              <span className="truncate">Desprovisionadas Geral</span>
            </span>
            <span className="font-mono pnm-num text-[10px] font-semibold" style={{ color: 'var(--pnm-good)' }}>
              {unconfCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openAndMaybeClose(() => onOpenTab('global-blacklist'))}
            className="pnm-row-interactive w-full flex items-center justify-between px-2 py-1 rounded text-[11px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Ban className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-critical)' }} />
              <span className="truncate">Blacklist Geral</span>
            </span>
            <span className="font-mono pnm-num text-[10px] font-semibold" style={{ color: 'var(--pnm-critical)' }}>
              {blacklistCount}
            </span>
          </button>

          {canSeeCluster && (
            <button
              type="button"
              onClick={() => openAndMaybeClose(() => onOpenTab('cluster-nodes'))}
              className="pnm-row-interactive w-full flex items-center justify-between px-2 py-1 rounded text-[11px] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Server className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-text-muted)' }} />
                <span className="truncate">Cluster & Nós</span>
              </span>
              <span className="font-mono pnm-num text-[10px]" style={{ color: 'var(--pnm-text-muted)' }}>
                {clusterNodesCount}
              </span>
            </button>
          )}

          {/* Atalhos Rápidos Compactos */}
          <div className="pt-1 flex items-center gap-1 flex-wrap px-0.5">
            <button
              type="button"
              onClick={() => openAndMaybeClose(() => onOpenTab('audit-logs'))}
              title="Auditoria"
              className="pnm-btn px-1.5 py-0.5 text-[10px] inline-flex items-center gap-1"
            >
              <FileText className="w-2.5 h-2.5" style={{ color: 'var(--pnm-accent)' }} />
              <span>Audit</span>
            </button>
            {isNocOrAdmin && (
              <button
                type="button"
                onClick={() => openAndMaybeClose(() => onOpenSsh(olts[0]?.id))}
                title="Terminal SSH"
                className="pnm-btn px-1.5 py-0.5 text-[10px] inline-flex items-center gap-1"
              >
                <Terminal className="w-2.5 h-2.5" style={{ color: 'var(--pnm-ok)' }} />
                <span>SSH</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                openAndMaybeClose(() =>
                  onOpenMassOutages
                    ? onOpenMassOutages()
                    : onOpenTab('operations', { operationsSubTab: 'incidents' })
                )
              }
              title={
                confirmedOutagesCount > 0
                  ? `${confirmedOutagesCount} massiva(s) confirmada(s) e ${possibleOutagesCount} possível(is)`
                  : possibleOutagesCount > 0
                  ? `${possibleOutagesCount} possível(is) massiva(s) aguardando confirmação manual`
                  : verifyingOutagesCount > 0
                  ? `${verifyingOutagesCount} PON(s) em verificação multi-rodada`
                  : 'Radar de Massivas (0 ativas)'
              }
              style={{
                backgroundColor:
                  confirmedOutagesCount > 0
                    ? 'var(--pnm-critical-soft)'
                    : possibleOutagesCount > 0
                    ? 'var(--pnm-warn-soft)'
                    : undefined,
                borderColor:
                  confirmedOutagesCount > 0
                    ? 'var(--pnm-critical-border)'
                    : possibleOutagesCount > 0
                    ? 'var(--pnm-warn-border)'
                    : undefined,
                color:
                  confirmedOutagesCount > 0
                    ? 'var(--pnm-critical)'
                    : possibleOutagesCount > 0
                    ? 'var(--pnm-warn)'
                    : undefined
              }}
              className="pnm-btn px-1.5 py-0.5 text-[10px] inline-flex items-center gap-1 font-mono pnm-num"
            >
              <Radio
                className={`w-2.5 h-2.5 shrink-0 ${confirmedOutagesCount > 0 ? 'pnm-led-pulse' : ''}`}
                style={{
                  color:
                    confirmedOutagesCount > 0
                      ? 'var(--pnm-critical)'
                      : possibleOutagesCount > 0
                      ? 'var(--pnm-warn)'
                      : 'var(--pnm-ok)'
                }}
              />
              <span>Massivas</span>
              {confirmedOutagesCount > 0 && (
                <span className="px-1 rounded text-[9px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                  C:{confirmedOutagesCount}
                </span>
              )}
              {possibleOutagesCount > 0 && (
                <span className="px-1 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                  P:{possibleOutagesCount}
                </span>
              )}
              {verifyingOutagesCount > 0 && (
                <span className="px-1 rounded text-[9px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                  ⟳{verifyingOutagesCount}
                </span>
              )}
              {confirmedOutagesCount === 0 && possibleOutagesCount === 0 && verifyingOutagesCount === 0 && (
                <span className="font-bold opacity-70">0</span>
              )}
            </button>
          </div>
        </div>

        {/* Lista de OLTs com LED, Latência, ACT/TOT & Micro-barra segmentada */}
        <div className="space-y-0.5">
          {filtered.map((olt) => {
            const st = states[olt.id];
            const sum = st?.summary;
            const isExp = Boolean(expandedOlts[olt.id]);
            const isOltSelected = inspectorTarget.kind === 'olt' && inspectorTarget.oltId === olt.id;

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

            const pons =
              sum?.ponSummary && sum.ponSummary.length > 0
                ? sum.ponSummary
                : Array.from({ length: 8 }, (_, i) => ({
                    iface: `gpon1/${i + 1}`,
                    act: 0,
                    pen: 0,
                    ina: 0,
                    inv: 0,
                    dis: 0,
                    con: 0,
                    pro: 0,
                    tot: 0
                  }));

            const uplinks = (sum?.interfaces || []).filter((i) =>
              /^(?:10?giga-ethernet|giga-ethernet)/i.test(i.iface)
            );

            const ponsFolderKey = `${olt.id}:pons`;
            const uplinksFolderKey = `${olt.id}:uplinks`;
            const ponsExpanded = expandedFolders[ponsFolderKey] !== false;
            const uplinksExpanded = Boolean(expandedFolders[uplinksFolderKey]);

            return (
              <div key={olt.id}>
                {/* Level 1: OLT Node */}
                <div
                  onClick={() => onInspect({ kind: 'olt', oltId: olt.id })}
                  onDoubleClick={() => openAndMaybeClose(() => onOpenTab('olt-shelf', { oltId: olt.id }))}
                  onContextMenu={(e) => openOltCtx(e, olt)}
                  className={`group pnm-row-interactive px-1.5 py-1.5 rounded cursor-pointer border transition ${
                    isOltSelected
                      ? 'pnm-tree-selected'
                      : 'border-transparent text-[var(--pnm-text-secondary)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleOlt(olt.id);
                        }}
                        className="text-[var(--pnm-text-muted)] hover:text-[var(--pnm-text-primary)] shrink-0"
                      >
                        {isExp ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                      </button>
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot(st)}`} />
                      <span
                        className="font-semibold text-[11px] truncate text-[var(--pnm-text-primary)]"
                        title={formatOltLabel(olt)}
                      >
                        {getOltAlias(olt)}
                      </span>
                      {olt.passwordLocked && (
                        <Lock className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--pnm-warn)' }} />
                      )}
                      {st?.overload?.state === 'protected' && (
                        <InfoTip term="sobrecarga" value={st.overload.reason} showIcon={false}>
                          <span title="Protegida por sobrecarga" className="inline-flex shrink-0">
                            <ShieldAlert className="w-3 h-3" style={{ color: 'var(--pnm-critical)' }} />
                          </span>
                        </InfoTip>
                      )}
                      {st?.overload?.state === 'warn' && (
                        <span title="Carga elevada" className="inline-flex shrink-0">
                          <AlertTriangle className="w-3 h-3" style={{ color: 'var(--pnm-warn)' }} />
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <div className="hidden group-hover:flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPingOlt(olt.id);
                          }}
                          title="Ping agora"
                          className="p-0.5 rounded hover:bg-[var(--pnm-bg-hover)] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
                        >
                          <Wifi className="w-2.5 h-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openAndMaybeClose(() => onOpenSsh(olt.id));
                          }}
                          title="Terminal SSH"
                          className="p-0.5 rounded hover:bg-[var(--pnm-bg-hover)] text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)]"
                        >
                          <Terminal className="w-2.5 h-2.5" />
                        </button>
                      </div>
                      {st?.latencyMs != null && (
                        <span className="font-mono pnm-num text-[9px] text-[var(--pnm-text-muted)] group-hover:hidden">
                          {st.latencyMs}ms
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="pl-5 pr-0.5 mt-0.5 flex items-center justify-between text-[10px] font-mono pnm-num">
                    <span className="truncate text-[var(--pnm-text-muted)]">{olt.host}</span>
                    {tot > 0 && (
                      <span className="shrink-0">
                        <strong style={{ color: 'var(--pnm-ok)' }}>{act}</strong>
                        <span style={{ color: 'var(--pnm-text-muted)' }}>/{tot}</span>
                      </span>
                    )}
                  </div>

                  {tot > 0 && (
                    <div className="pl-5 pr-0.5 mt-1">
                      <SegmentedHealthBar active={act} inactive={ina} invalid={inv} total={tot} height={2} />
                    </div>
                  )}
                </div>

                {/* Level 2: OLT Children */}
                {isExp && (
                  <div
                    className="pl-3.5 ml-2.5 border-l space-y-0.5 py-0.5 text-[11px]"
                    style={{ borderColor: 'var(--pnm-border-default)' }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        openAndMaybeClose(() => {
                          onInspect({ kind: 'olt', oltId: olt.id });
                          onOpenTab('olt-shelf', { oltId: olt.id });
                        })
                      }
                      className="pnm-row-interactive w-full px-2 py-1 rounded text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] flex items-center gap-1.5 text-left"
                    >
                      <Server className="w-3 h-3 text-[var(--pnm-text-muted)]" />
                      <span>Chassi / Faceplate</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openAndMaybeClose(() => onOpenTab('olt-unauth', { oltId: olt.id }))}
                      className="pnm-row-interactive w-full px-2 py-1 rounded text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] flex items-center justify-between text-left"
                    >
                      <span className="flex items-center gap-1.5">
                        <Plus className="w-3 h-3 text-[var(--pnm-text-muted)]" />
                        <span>Desprovisionadas</span>
                      </span>
                      <span className="font-mono pnm-num text-[10px]" style={{ color: 'var(--pnm-warn)' }}>
                        {sum?.unconfiguredOnus?.length ?? 0}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openAndMaybeClose(() => onOpenTab('olt-profiles', { oltId: olt.id }))}
                      className="pnm-row-interactive w-full px-2 py-1 rounded text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] flex items-center gap-1.5 text-left"
                    >
                      <Layers className="w-3 h-3 text-[var(--pnm-text-muted)]" />
                      <span>Profiles & VLANs</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openAndMaybeClose(() => onOpenTab('olt-traffic', { oltId: olt.id }))}
                      className="pnm-row-interactive w-full px-2 py-1 rounded text-[var(--pnm-text-secondary)] hover:text-[var(--pnm-text-primary)] flex items-center gap-1.5 text-left"
                    >
                      <HardDrive className="w-3 h-3 text-[var(--pnm-text-muted)]" />
                      <span>Tráfego & Backup</span>
                    </button>

                      {/* GPON Ports Subfolder */}
                      <div>
                        <button
                          onClick={() => toggleFolder(ponsFolderKey)}
                          className="w-full px-1.5 py-1 rounded hover:bg-zinc-900/50 text-zinc-400 flex items-center justify-between text-left"
                        >
                          <span className="flex items-center gap-1">
                            {ponsExpanded ? (
                              <ChevronDown className="w-3 h-3" />
                            ) : (
                              <ChevronRight className="w-3 h-3" />
                            )}
                            <FolderOpen className="w-3 h-3 text-zinc-500" />
                            <span>Portas GPON ({pons.length})</span>
                          </span>
                        </button>

                        {ponsExpanded && (
                          <div className="pl-3 space-y-0.5 mt-0.5">
                            {pons.map((p) => {
                              const pDet = st?.ponDetails?.[p.iface];
                              const crit = pDet?.stats?.criticalRx ?? 0;
                              const isPonSel =
                                inspectorTarget.kind === 'pon' &&
                                inspectorTarget.oltId === olt.id &&
                                inspectorTarget.iface === p.iface;
                              return (
                                <button
                                  key={p.iface}
                                  onClick={() => onInspect({ kind: 'pon', oltId: olt.id, iface: p.iface })}
                                  onDoubleClick={() => onOpenTab('olt-onus', { oltId: olt.id, iface: p.iface })}
                                  onContextMenu={(e) => openPonCtx(e, olt, p.iface)}
                                  className={`w-full px-2 py-1 rounded flex items-center justify-between font-mono text-[10px] border transition ${
                                    isPonSel
                                      ? 'pnm-tree-selected'
                                      : 'border-transparent hover:bg-zinc-900/60 text-zinc-400'
                                  }`}
                                >
                                  <span className="flex items-center gap-1.5">
                                    <span
                                      className={`w-1.5 h-1.5 rounded-full ${
                                        pDet ? 'bg-emerald-400' : 'bg-zinc-700'
                                      }`}
                                    />
                                    <span className="text-zinc-200">{p.iface}</span>
                                  </span>
                                  <span className="flex items-center gap-1">
                                    {crit > 0 && (
                                      <span className="px-1 rounded bg-rose-950/70 text-rose-300 text-[9px]">
                                        {crit}!
                                      </span>
                                    )}
                                    <span>
                                      <strong className="text-emerald-400">{p.act}</strong>/
                                      <span className="text-rose-400">{p.ina}</span>/{p.tot}
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Uplinks Subfolder */}
                      <div>
                        <button
                          onClick={() => toggleFolder(uplinksFolderKey)}
                          className="w-full px-1.5 py-1 rounded hover:bg-zinc-900/50 text-zinc-400 flex items-center justify-between text-left"
                        >
                          <span className="flex items-center gap-1">
                            {uplinksExpanded ? (
                              <ChevronDown className="w-3 h-3" />
                            ) : (
                              <ChevronRight className="w-3 h-3" />
                            )}
                            <Activity className="w-3 h-3 text-zinc-500" />
                            <span>Uplinks ({uplinks.length})</span>
                          </span>
                        </button>

                        {uplinksExpanded && (
                          <div className="pl-3 space-y-0.5 mt-0.5">
                            {uplinks.length === 0 ? (
                              <div className="px-2 py-1 text-[10px] text-zinc-600">Sem leitura em cache</div>
                            ) : (
                              uplinks.map((u) => {
                                const isUp = u.lineProtocol === 'up';
                                const isUplinkSel =
                                  inspectorTarget.kind === 'uplink' &&
                                  inspectorTarget.oltId === olt.id &&
                                  inspectorTarget.iface === u.iface;
                                return (
                                  <button
                                    key={u.iface}
                                    onClick={() => onInspect({ kind: 'uplink', oltId: olt.id, iface: u.iface })}
                                    className={`w-full px-2 py-1 rounded flex items-center justify-between font-mono text-[10px] border transition ${
                                      isUplinkSel
                                        ? 'bg-zinc-900 border-zinc-700 text-white'
                                        : 'border-transparent hover:bg-zinc-900/60 text-zinc-400'
                                    }`}
                                  >
                                    <span className="flex items-center gap-1.5 truncate">
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                          isUp ? 'bg-emerald-400' : 'bg-zinc-700'
                                        }`}
                                      />
                                      <span className="truncate">{u.iface}</span>
                                    </span>
                                    <span className="text-[9px] text-zinc-500 shrink-0">
                                      {isUp ? `${Math.round(u.inputRateKbps / 1000)}M` : 'DOWN'}
                                    </span>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
      </div>

      <div
        style={{
          backgroundColor: 'var(--pnm-bg-canvas)',
          borderColor: 'var(--pnm-border-subtle)',
          color: 'var(--pnm-text-muted)'
        }}
        className="px-2.5 py-1 border-t text-[10px] flex items-center justify-between shrink-0"
      >
        <span>Clique: Inspetor • Duplo: Abrir</span>
        <span className="font-mono">CLI</span>
      </div>

      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctx.items} onClose={() => setCtx(null)} />}
    </aside>
  );
};
