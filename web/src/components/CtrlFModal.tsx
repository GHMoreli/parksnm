import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  Check,
  Copy,
  Edit3,
  ExternalLink,
  History,
  Loader2,
  PlusCircle,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Terminal,
  Trash2,
  Wifi,
  X
} from 'lucide-react';
import { api } from '../api';
import { copyTextToClipboard } from '../utils/clipboard';
import { useInteractionGuard } from '../hooks/useInteractionGuard';
import { useModalGuard } from '../hooks/useModalGuard';
import type {
  LocateProgressEvent,
  OltDevice,
  OltRuntimeState,
  OnuStabilityBadge,
  SearchOnuCard,
  SearchResponse,
  SearchVerdict
} from '../types';
import { InfoTip } from './InfoTip';
import { MicroSparkline } from './TactileHistoryCharts';
import { formatOltCompact } from '../utils/oltDisplay';

interface CtrlFModalProps {
  open: boolean;
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  selectedOltId: string | null;
  locateProgress: LocateProgressEvent | null;
  isBackupMode?: boolean;
  onClose: () => void;
  onNavigateToOlt: (oltId: string) => void;
  onNavigateToPon: (oltId: string, iface: string, serial?: string) => void;
  onInspectOnu: (oltId: string, serial: string, iface: string) => void;
  onInspectOnuHistory?: (oltId: string, serial: string, iface: string) => void;
  onEditOnu: (oltId: string, iface: string, serial: string) => void;
  onProvisionOnu: (oltId: string, iface: string, serial: string, model?: string) => void;
  onOpenSsh: (oltId: string) => void;
  onRequestEnableOnu?: (oltId: string, iface: string, serial: string) => void;
  onRequestRemoveDuplicatesAll?: (serial: string, keepOltId?: string, keepIface?: string) => void;
  onRequestClearBlacklistAll?: (serial: string) => void;
  onRequestResolveLosFixa?: (serial: string) => void;
  onRemoveOnu?: (oltId: string, iface: string, serial: string) => void;
  onOpenOnuScripts?: (oltId: string, serial: string, iface: string) => void;
}

type FilterChip = 'ALL' | 'ACTIVE' | 'INACTIVE' | 'UNCONFIGURED' | 'BLACKLIST' | 'CONFLICT';

function formatDurationPt(totalSec: number | null | undefined): string {
  if (totalSec === null || totalSec === undefined || totalSec < 0) return '--';
  const s = Math.floor(totalSec);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}min`;
  return `${s}s`;
}

function formatObservedDate(iso: string | null | undefined): string {
  if (!iso) return '--';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '--';
  const dd = String(dt.getDate()).padStart(2, '0');
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

function verdictMeta(v: SearchVerdict) {
  switch (v) {
    case 'ATIVA_PROVISIONADA':
      return {
        label: 'Ativa e provisionada',
        badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
      };
    case 'PROVISIONADA_INATIVA':
      return {
        label: 'Provisionada • Inativa',
        badge: 'bg-rose-500/15 text-rose-300 border-rose-500/35'
      };
    case 'PROVISIONADA_INVALID':
      return {
        label: 'Provisionada • Inválida',
        badge: 'bg-amber-500/15 text-amber-300 border-amber-500/35'
      };
    case 'DESPROVISIONADA':
      return {
        label: 'Desprovisionada aguardando',
        badge: 'bg-sky-500/15 text-sky-300 border-sky-500/35'
      };
    case 'NA_BLACKLIST':
      return {
        label: 'Na Blacklist',
        badge: 'bg-rose-500/20 text-rose-200 border-rose-500/50'
      };
    case 'EM_VARIOS_LUGARES':
      return {
        label: 'Conflito / Múltiplos locais',
        badge: 'bg-violet-500/20 text-violet-200 border-violet-500/45'
      };
    default:
      return {
        label: 'Não encontrada',
        badge: 'bg-zinc-800 text-zinc-400 border-zinc-700'
      };
  }
}

function bandMeta(band: SearchOnuCard['signal']['band']) {
  if (band === 'excellent') return { label: 'Excelente', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
  if (band === 'good') return { label: 'Boa', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' };
  if (band === 'warn') return { label: 'Atenção', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
  if (band === 'critical') return { label: 'Crítico', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/35' };
  return null;
}

export const CtrlFModal: React.FC<CtrlFModalProps> = ({
  open,
  olts,
  states,
  selectedOltId,
  locateProgress,
  isBackupMode = false,
  onClose,
  onNavigateToOlt,
  onNavigateToPon,
  onInspectOnu,
  onInspectOnuHistory,
  onEditOnu,
  onProvisionOnu,
  onOpenSsh,
  onRequestEnableOnu,
  onRequestRemoveDuplicatesAll,
  onRequestClearBlacklistAll,
  onRequestResolveLosFixa,
  onRemoveOnu,
  onOpenOnuScripts
}) => {
  const [query, setQuery] = useState('');
  const [filterChip, setFilterChip] = useState<FilterChip>('ALL');
  const [searchRes, setSearchRes] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [refreshingUnconf, setRefreshingUnconf] = useState(false);
  const [liveMeta, setLiveMeta] = useState<{ elapsedMs: number; searchedOlts: number } | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [stabilityBadges, setStabilityBadges] = useState<Record<string, OnuStabilityBadge>>({});
  const [backupOltId, setBackupOltId] = useState<string>(selectedOltId || olts[0]?.id || '');
  const displayOltById = (oltId?: string | null, fallbackName?: string) => {
    const found = oltId ? olts.find((o) => o.id === oltId) : null;
    if (found) return formatOltCompact(found);
    return fallbackName || 'OLT';
  };

  useEffect(() => {
    if (!backupOltId && (selectedOltId || olts[0]?.id)) {
      setBackupOltId(selectedOltId || olts[0]?.id || '');
    }
  }, [backupOltId, selectedOltId, olts]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastLiveRefreshRef = useRef<number>(0);

  useInteractionGuard('ctrl-f-locate', open && locating, 'global');

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 30);
    } else {
      setLocating(false);
    }
  }, [open]);

  // Debounced instant search against server cache + persisted OnuTracker
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchRes(null);
      setLiveMeta(null);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    setErrorMsg(null);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchOnus(trimmed, 50);
        if (!cancelled) {
          setSearchRes(res);
          setSelectedIdx(0);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Erro na consulta local.');
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  // Silent real-time refresh while Ctrl+F modal stays open and WS delta updates arrive (max 1 req / 2s)
  useEffect(() => {
    if (!open || locating) return;
    const trimmed = query.trim();
    if (!trimmed) return;
    const now = Date.now();
    if (now - lastLiveRefreshRef.current < 2000) return;
    lastLiveRefreshRef.current = now;
    let cancelled = false;
    void api.searchOnus(trimmed, 50).then((res) => {
      if (!cancelled) setSearchRes(res);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, locating, query, states]);

  const handleRunLiveLocate = async (customQuery?: string) => {
    const q = (customQuery ?? query).trim();
    if (!q || locating) return;
    setLocating(true);
    setErrorMsg(null);
    setLiveMeta(null);
    try {
      const targetOlt = isBackupMode ? (backupOltId || undefined) : undefined;
      const res = await api.locateOnuLive(q, targetOlt);
      setSearchRes(res);
      setSelectedIdx(0);
      if (res.message) {
        setErrorMsg(res.message);
      }
      if (res.elapsedMs !== undefined && res.searchedOlts !== undefined) {
        setLiveMeta({ elapsedMs: res.elapsedMs, searchedOlts: res.searchedOlts });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro na busca ao vivo.');
    } finally {
      setLocating(false);
    }
  };

  const handleRefreshUnconf = async () => {
    if (refreshingUnconf) return;
    setRefreshingUnconf(true);
    setErrorMsg(null);
    try {
      const targetOlt = isBackupMode ? (backupOltId || undefined) : undefined;
      const res = await api.refreshUnconfiguredAll(targetOlt);
      if (res && !res.ok && res.message) {
        setErrorMsg(res.message);
      }
      if (query.trim()) {
        const res = await api.searchOnus(query.trim(), 50);
        setSearchRes(res);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao atualizar desprovisionadas.');
    } finally {
      setRefreshingUnconf(false);
    }
  };

  const copyText = (txt: string, key: string) => {
    void copyTextToClipboard(txt).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    });
  };

  const overviewStats = useMemo(() => {
    let totalOnus = 0;
    const unconfList: { oltId: string; oltName: string; iface: string; serial: string; model: string }[] = [];
    const blList: { oltId: string; oltName: string; slot: string; port: string; serial: string; cause: string }[] = [];
    for (const o of olts) {
      const st = states[o.id];
      if (!st?.summary) continue;
      totalOnus += st.summary.ponSummary?.reduce((acc, p) => acc + p.tot, 0) || st.summary.onuIndex?.length || 0;
      for (const u of st.summary.unconfiguredOnus || []) {
        unconfList.push({ oltId: o.id, oltName: o.name, ...u });
      }
      for (const b of st.summary.blacklist || []) {
        blList.push({ oltId: o.id, oltName: o.name, ...b });
      }
    }
    return { totalOnus, unconfList, blList };
  }, [olts, states]);

  const cards = searchRes?.cards || [];
  const chipCounts = useMemo(() => {
    return {
      ALL: cards.length,
      ACTIVE: cards.filter((c) => c.status === 'ACTIVE').length,
      INACTIVE: cards.filter((c) => c.status === 'INACTIVE' || c.status === 'INVALID').length,
      UNCONFIGURED: cards.filter((c) => c.unconfigured.length > 0 || c.verdict === 'DESPROVISIONADA').length,
      BLACKLIST: cards.filter((c) => c.blacklist.length > 0 || c.verdict === 'NA_BLACKLIST').length,
      CONFLICT: cards.filter((c) => c.conflicts.length > 0 || c.verdict === 'EM_VARIOS_LUGARES').length
    };
  }, [cards]);

  const filteredCards = useMemo(() => {
    if (filterChip === 'ALL') return cards;
    if (filterChip === 'ACTIVE') return cards.filter((c) => c.status === 'ACTIVE');
    if (filterChip === 'INACTIVE') return cards.filter((c) => c.status === 'INACTIVE' || c.status === 'INVALID');
    if (filterChip === 'UNCONFIGURED') {
      return cards.filter((c) => c.unconfigured.length > 0 || c.verdict === 'DESPROVISIONADA');
    }
    if (filterChip === 'BLACKLIST') return cards.filter((c) => c.blacklist.length > 0 || c.verdict === 'NA_BLACKLIST');
    return cards.filter((c) => c.conflicts.length > 0 || c.verdict === 'EM_VARIOS_LUGARES');
  }, [cards, filterChip]);

  useEffect(() => {
    if (selectedIdx >= filteredCards.length) {
      setSelectedIdx(Math.max(0, filteredCards.length - 1));
    }
  }, [filteredCards.length, selectedIdx]);

  const badgeSerialKey = useMemo(
    () =>
      filteredCards
        .slice(0, 60)
        .map((c) => c.serial.toLowerCase())
        .filter(Boolean)
        .join(','),
    [filteredCards]
  );

  useEffect(() => {
    if (!open || !badgeSerialKey) return;
    let alive = true;
    const serials = badgeSerialKey.split(',').filter(Boolean);
    void api
      .getOnusStabilityBadges(serials)
      .then((res) => {
        if (alive && res?.ok && res.badges) {
          setStabilityBadges(res.badges);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, badgeSerialKey]);

  const runPrimaryAction = (card: SearchOnuCard) => {
    if (card.unconfigured.length > 0 && card.verdict === 'DESPROVISIONADA') {
      const target = card.unconfigured[0];
      onProvisionOnu(target.oltId, target.iface, card.serial, target.model || card.model);
      onClose();
      return;
    }
    if (card.where.oltId && card.where.iface) {
      onNavigateToPon(card.where.oltId, card.where.iface, card.serial);
      onClose();
      return;
    }
    if (card.where.oltId) {
      onNavigateToOlt(card.where.oltId);
      onClose();
    }
  };

  const guard = useModalGuard({
    open,
    isDirty: false,
    onClose
  });

  if (!open) return null;

  const isBatch = Boolean(searchRes?.batch);
  const progressPct =
    locateProgress && locateProgress.total > 0
      ? Math.round((locateProgress.done / locateProgress.total) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-start justify-center pt-2 sm:pt-8 px-2 sm:px-4 pb-3 sm:pb-6"
      {...guard.backdropProps}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          handleRunLiveLocate();
        } else if (e.key === 'ArrowDown' && filteredCards.length > 0) {
          e.preventDefault();
          setSelectedIdx((i) => Math.min(filteredCards.length - 1, i + 1));
        } else if (e.key === 'ArrowUp' && filteredCards.length > 0) {
          e.preventDefault();
          setSelectedIdx((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter' && !e.shiftKey) {
          const activeEl = document.activeElement;
          const isButton = activeEl && activeEl.tagName === 'BUTTON';
          if (!isButton && filteredCards[selectedIdx]) {
            e.preventDefault();
            runPrimaryAction(filteredCards[selectedIdx]);
          }
        }
      }}
    >
      <div
        className="pnm-modal-box w-full max-w-4xl bg-[#09090b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[min(86vh,calc(100vh-16px))]"
        {...guard.contentProps}
      >
        {/* Top Search Bar */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-zinc-800 bg-black/50">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text');
              if (pasted && /[\r\n,;]/.test(pasted)) {
                e.preventDefault();
                setQuery(pasted.trim());
              }
            }}
            placeholder="Localizar ONU por serial (prks... / final), alias, MAC, IPHOST, VLAN, perfil ou cole vários seriais..."
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none"
          />
          {(searching || locating) && <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />}
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setSearchRes(null);
                setLiveMeta(null);
                inputRef.current?.focus();
              }}
              className="text-zinc-500 hover:text-zinc-200 px-1"
              title="Limpar busca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          {isBackupMode && olts.length > 0 && (
            <select
              value={backupOltId}
              onChange={(e) => setBackupOltId(e.target.value)}
              title="No Modo Backup, selecione 1 OLT para consulta SSH sob demanda"
              className="bg-black border border-amber-500/40 rounded-lg px-2 py-1 text-[11px] font-mono text-amber-200 shrink-0"
            >
              {olts.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={refreshingUnconf}
            onClick={handleRefreshUnconf}
            title={
              isBackupMode
                ? 'Atualizar desprovisionadas apenas da OLT selecionada ao lado'
                : 'Atualizar ONUs desprovisionadas e blacklist em todas as OLTs'
            }
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingUnconf ? 'animate-spin text-sky-400' : 'text-zinc-400'}`} />
            <span>Atualizar Desprov.</span>
          </button>
          <button
            type="button"
            disabled={!query.trim() || locating}
            onClick={() => handleRunLiveLocate()}
            title={
              isBackupMode
                ? 'Buscar ao vivo na 1 OLT selecionada (Ctrl+Enter)'
                : 'Consultar ao vivo via SSH paralelo nas OLTs online (Ctrl+Enter)'
            }
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[11px] font-medium text-sky-300 disabled:opacity-40 shrink-0"
          >
            <Wifi className="w-3.5 h-3.5" />
            <span>
              {locating
                ? 'Buscando...'
                : isBackupMode
                ? 'Buscar ao vivo (1 OLT)'
                : 'Procurar ao vivo nas OLTs'}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-zinc-500 hover:text-white p-1"
            title="Fechar (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Locate Progress */}
        {locating && (
          <div className="px-4 py-2 bg-sky-950/25 border-b border-sky-500/20 flex items-center gap-3 text-[11px] text-sky-200">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1">
                <span>
                  Consultando OLTs ao vivo...{' '}
                  {locateProgress
                    ? `${locateProgress.done}/${locateProgress.total} (${locateProgress.oltName})`
                    : `${olts.length} OLTs`}
                </span>
                <span className="font-mono text-sky-300">{progressPct}%</span>
              </div>
              <div className="h-1 w-full bg-zinc-900 rounded-full overflow-hidden">
                <div
                  className="h-full bg-sky-400 transition-all duration-150"
                  style={{ width: `${Math.max(8, progressPct)}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Filter Chips + Status Row */}
        {query.trim() && !isBatch && (
          <div className="px-4 py-2 border-b border-zinc-800/80 bg-zinc-950/60 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'ALL', label: 'Todas' },
                  { id: 'ACTIVE', label: 'Ativas' },
                  { id: 'INACTIVE', label: 'Inativas' },
                  { id: 'UNCONFIGURED', label: 'Desprovisionadas' },
                  { id: 'BLACKLIST', label: 'Blacklist' },
                  { id: 'CONFLICT', label: 'Conflito / Alerta' }
                ] as { id: FilterChip; label: string }[]
              ).map((chip) => {
                const count = chipCounts[chip.id];
                const active = filterChip === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setFilterChip(chip.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition ${
                      active
                        ? 'bg-zinc-100 text-black border-zinc-100'
                        : 'bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {chip.label} ({count})
                  </button>
                );
              })}
            </div>
            {liveMeta && (
              <span className="text-[10px] font-mono text-emerald-400">
                Ao vivo em {liveMeta.searchedOlts} OLTs ({(liveMeta.elapsedMs / 1000).toFixed(1)}s)
              </span>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="px-4 py-2 bg-rose-950/30 border-b border-rose-500/30 text-xs text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Results Body */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {!query.trim() ? (
            <div className="space-y-4 p-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">ONUs em Cache</div>
                  <div className="text-lg font-mono font-semibold text-zinc-100 mt-0.5">{overviewStats.totalOnus}</div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">Pesquisa instantânea em {olts.length} OLTs</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">Desprovisionadas Atuais</div>
                  <div className="text-lg font-mono font-semibold text-sky-400 mt-0.5">
                    {overviewStats.unconfList.length}
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">Prontas para subir / provisionar</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500">Em Blacklist GPON</div>
                  <div className="text-lg font-mono font-semibold text-rose-400 mt-0.5">
                    {overviewStats.blList.length}
                  </div>
                  <div className="text-[10px] text-zinc-500 mt-0.5">Bloqueadas por conflito/regra</div>
                </div>
              </div>

              {overviewStats.unconfList.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-1.5">
                    Desprovisionadas recentes (clique para inspecionar ou provisionar)
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                    {overviewStats.unconfList.slice(0, 8).map((u, idx) => (
                      <div
                        key={`${u.oltId}-${u.serial}-${idx}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/80 hover:border-zinc-700"
                      >
                        <button
                          type="button"
                          onClick={() => setQuery(u.serial)}
                          className="text-left min-w-0 flex-1"
                        >
                          <div className="text-xs font-mono font-semibold text-sky-300 truncate">{u.serial}</div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {u.oltName} • {u.iface} • {u.model}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onProvisionOnu(u.oltId, u.iface, u.serial, u.model);
                            onClose();
                          }}
                          className="px-2 py-1 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[10px] text-sky-200 font-medium shrink-0"
                        >
                          Provisionar
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {overviewStats.blList.length > 0 && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-1.5">
                    Seriais atualmente em Blacklist
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {overviewStats.blList.slice(0, 10).map((b, idx) => (
                      <button
                        key={`${b.oltId}-${b.serial}-${idx}`}
                        type="button"
                        onClick={() => setQuery(b.serial)}
                        className="px-2.5 py-1 rounded-md bg-rose-950/30 border border-rose-500/30 text-[11px] font-mono text-rose-300 hover:bg-rose-950/50"
                      >
                        {b.serial} ({b.oltName} {b.slot}/{b.port})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="text-center text-[11px] text-zinc-500 pt-2">
                Dica: cole múltiplos seriais separados por linha ou vírgula para checagem em lote instantânea.
              </div>
            </div>
          ) : isBatch ? (
            /* Batch Pasted Serials Table */
            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs text-zinc-300 font-medium">
                  Checagem em lote: {cards.length} serial(is) analisado(s)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const summaryText = cards
                      .map((c) => {
                        const v = verdictMeta(c.verdict).label;
                        const loc = c.where.oltName ? `${c.where.oltName} ${c.where.iface}` : '--';
                        const sig = c.signal.rxDbm !== null ? `${c.signal.rxDbm} dBm` : '--';
                        const extra = c.conflicts[0] || c.alias || '';
                        return `${c.serial}\t${v}\t${loc}\t${sig}\t${extra}`;
                      })
                      .join('\n');
                    copyText(summaryText, 'batch-summary');
                  }}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200"
                >
                  {copiedKey === 'batch-summary' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-zinc-400" />
                  )}
                  <span>{copiedKey === 'batch-summary' ? 'Resumo copiado!' : 'Copiar resumo'}</span>
                </button>
              </div>
              <div className="border border-zinc-800 rounded-xl overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-zinc-950 text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
                    <tr>
                      <th className="px-3 py-2">Serial</th>
                      <th className="px-3 py-2">Veredito</th>
                      <th className="px-3 py-2">Onde</th>
                      <th className="px-3 py-2">Sinal</th>
                      <th className="px-3 py-2">Observações</th>
                      <th className="px-3 py-2 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {cards.map((c) => {
                      const vm = verdictMeta(c.verdict);
                      return (
                        <tr key={c.serial} className="hover:bg-zinc-900/40">
                          <td className="px-3 py-2 font-mono text-zinc-100">
                            <div>{c.serial}</div>
                            {c.alias && <div className="text-[10px] text-zinc-400">{c.alias}</div>}
                            {Array.isArray((c as any).matchSources) && (c as any).matchSources.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-0.5">
                                {((c as any).matchSources as string[]).map((src) => (
                                  <span
                                    key={src}
                                    className="px-1 py-0 rounded bg-sky-500/15 border border-sky-500/30 text-[9px] uppercase text-sky-300"
                                  >
                                    {src}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <span className={`inline-block px-2 py-0.5 rounded border text-[10px] ${vm.badge}`}>
                              {vm.label}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-zinc-300">
                            {c.where.oltName ? `${c.where.oltName} • ${c.where.iface || '--'}` : '--'}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-zinc-300">
                            {c.signal.rxDbm !== null ? `${c.signal.rxDbm} dBm` : '--'}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-zinc-400">
                            {c.conflicts[0] ||
                              (c.activeForSec !== null
                                ? `Ativa há ${formatDurationPt(c.activeForSec)}`
                                : c.model || '--')}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                            {c.unconfigured.length > 0 && c.verdict === 'DESPROVISIONADA' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const u = c.unconfigured[0];
                                  onProvisionOnu(u.oltId, u.iface, c.serial, u.model || c.model);
                                  onClose();
                                }}
                                className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[10px] text-sky-300"
                              >
                                Provisionar
                              </button>
                            )}
                            {c.where.oltId && c.where.iface && (
                              <button
                                type="button"
                                onClick={() => runPrimaryAction(c)}
                                className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-200"
                              >
                                Abrir PON
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Matching OLTs */}
              {(searchRes?.oltHits?.length || 0) > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap pb-1">
                  <span className="text-[10px] uppercase tracking-wider text-zinc-500 mr-1">OLTs:</span>
                  {searchRes!.oltHits.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => {
                        onNavigateToOlt(o.id);
                        onClose();
                      }}
                      className={`px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1.5 hover:bg-zinc-800 ${
                        selectedOltId === o.id
                          ? 'bg-zinc-900 border-zinc-600 text-zinc-100'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                      }`}
                    >
                      <Server className="w-3 h-3 text-zinc-400" />
                      <span className="font-semibold">{o.name}</span>
                      <span className="text-[10px] font-mono text-zinc-500">{o.host}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Empty state with Live Locate CTA */}
              {!searching && filteredCards.length === 0 && (
                <div className="py-10 px-4 text-center rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 space-y-3">
                  <div className="text-sm text-zinc-300 font-medium">
                    {cards.length > 0
                      ? 'Nenhuma ONU corresponde ao filtro selecionado acima.'
                      : `Nenhuma ONU encontrada para "${query.trim()}" nos caches locais.`}
                  </div>
                  <p className="text-xs text-zinc-500 max-w-lg mx-auto">
                    A ONU pode ter acabado de subir na fibra, mudado de porta ou entrado em desprovisionamento agora mesmo.
                  </p>
                  {cards.length === 0 && (
                    <button
                      type="button"
                      disabled={locating}
                      onClick={() => handleRunLiveLocate()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-xs font-semibold text-sky-200 disabled:opacity-50"
                    >
                      <Wifi className="w-4 h-4" />
                      <span>{locating ? 'Consultando as OLTs...' : 'Procurar ao vivo em todas as OLTs online'}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Rich ONU-Centric Cards */}
              {filteredCards.map((card, idx) => {
                const vm = verdictMeta(card.verdict);
                const bm = bandMeta(card.signal.band);
                const isSel = idx === selectedIdx;
                const oltState = card.where.oltId ? states[card.where.oltId] : undefined;
                const oltOffline = oltState?.status === 'offline';

                return (
                  <div
                    key={`${card.serial}-${card.where.oltId || 'none'}-${idx}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    className={`rounded-xl border p-3.5 transition ${
                      isSel
                        ? 'bg-zinc-900/75 border-zinc-600'
                        : 'bg-zinc-950/85 border-zinc-800/90 hover:border-zinc-700'
                    }`}
                  >
                    {/* Header Row */}
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-bold text-zinc-100">{card.serial}</span>
                          {card.alias && (
                            <span className="text-xs font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded">
                              {card.alias}
                            </span>
                          )}
                          <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${vm.badge}`}>
                            {vm.label}
                          </span>
                          {bm && (
                            <InfoTip term="power level" value={card.signal.rxDbm} showIcon={false}>
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${bm.cls}`}>
                                Sinal: {bm.label}
                              </span>
                            </InfoTip>
                          )}
                          {(() => {
                            const b = stabilityBadges[card.serial.toLowerCase()];
                            if (!b) return null;
                            const toneCls =
                              b.classification === 'intermitente' || b.classification === 'oscilante'
                                ? 'bg-rose-950/60 border-rose-500/40 text-rose-300'
                                : b.classification === 'erros_linha' || b.classification === 'atencao'
                                ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                                : 'bg-emerald-950/50 border-emerald-500/35 text-emerald-300';
                            return (
                              <span className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded border text-[10px] font-mono ${toneCls}`}>
                                <MicroSparkline values={b.sparkRx} width={38} height={12} />
                                <span>{b.stabilityScore}/100</span>
                                {b.lastErrorDelta > 0 && <span className="text-amber-300">ERR:+{b.lastErrorDelta}</span>}
                                {b.isDuplicate && <span className="text-cyan-300 font-bold">DUP</span>}
                              </span>
                            );
                          })()}
                          {Array.isArray((card as any).matchSources) && (card as any).matchSources.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap">
                              {((card as any).matchSources as string[]).map((src) => (
                                <span
                                  key={src}
                                  className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-[9px] font-mono uppercase text-sky-300"
                                >
                                  {src}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Location & Observed Uptime Row */}
                        <div className="flex items-center gap-3 flex-wrap text-xs text-zinc-300">
                          {card.where.oltName ? (
                            <span className="flex items-center gap-1.5 font-mono">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  oltOffline ? 'bg-rose-500' : 'bg-emerald-500'
                                }`}
                              />
                              <span className="font-semibold text-zinc-100">{card.where.oltName}</span>
                              {card.where.iface && <span className="text-sky-300">• {card.where.iface}</span>}
                              {card.where.onuIndex !== null && (
                                <span className="text-zinc-400">• ID {card.where.onuIndex}</span>
                              )}
                            </span>
                          ) : (
                            <span className="text-zinc-500">Sem vínculo atual nas OLTs conhecidas</span>
                          )}

                          {card.status === 'ACTIVE' && card.activeForSec !== null && (
                            <InfoTip term="ativa há" value={formatDurationPt(card.activeForSec)}>
                              <span className="text-[11px] text-emerald-300/90 font-mono">
                                ATIVA há {formatDurationPt(card.activeForSec)} — observado desde{' '}
                                {formatObservedDate(card.statusSince)}
                              </span>
                            </InfoTip>
                          )}

                          {(card.status === 'INACTIVE' || card.status === 'INVALID') && card.statusSince && (
                            <span className="text-[11px] text-rose-300/90 font-mono">
                              {card.status} desde {formatObservedDate(card.statusSince)}
                            </span>
                          )}

                          {card.dataAgeSec !== null && (
                            <span
                              className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                card.dataAgeSec <= 60
                                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                  : card.dataAgeSec <= 300
                                  ? 'bg-zinc-900 border-zinc-700 text-zinc-300'
                                  : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
                              }`}
                              title="Idade da última leitura recebida pelo servidor (SNMP/SSH)"
                            >
                              {card.dataAgeSec <= 60 ? `Ao vivo • ${card.dataAgeSec}s` : `há ${formatDurationPt(card.dataAgeSec)}`}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Signal Box */}
                      {(card.signal.rxDbm !== null || card.signal.rssiDbm !== null) && (
                        <div className="text-right font-mono text-xs bg-black/60 border border-zinc-800 rounded-lg px-2.5 py-1.5 shrink-0">
                          <div>
                            <span className="text-zinc-500 text-[10px] mr-1">RX ONU:</span>
                            <span
                              className={
                                card.signal.band === 'critical'
                                  ? 'text-rose-400 font-semibold'
                                  : card.signal.band === 'warn'
                                  ? 'text-amber-300 font-semibold'
                                  : 'text-emerald-300 font-semibold'
                              }
                            >
                              {card.signal.rxDbm !== null ? `${card.signal.rxDbm} dBm` : '--'}
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-500 text-[10px] mr-1">RSSI:</span>
                            <span className="text-zinc-300">
                              {card.signal.rssiDbm !== null ? `${card.signal.rssiDbm} dBm` : '--'}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Metadata Chips: Profiles, VLANs, MACs, IPHOST, Model */}
                    {(card.flowProfile ||
                      card.vlans.length > 0 ||
                      card.macs.length > 0 ||
                      card.iphost ||
                      card.model) && (
                      <div className="mt-2 pt-2 border-t border-zinc-800/70 flex items-center gap-2 flex-wrap text-[11px] text-zinc-400">
                        {card.model && card.model !== '--' && (
                          <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                            Modelo: <strong className="text-zinc-200">{card.model}</strong>
                          </span>
                        )}
                        {card.flowProfile && (
                          <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                            Flow: <strong className="text-zinc-200">{card.flowProfile}</strong>
                          </span>
                        )}
                        {card.vlans.length > 0 && (
                          <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                            VLAN: <strong className="text-zinc-200">{card.vlans.join(', ')}</strong>
                          </span>
                        )}
                        {card.iphost && (
                          <span
                            title={card.iphostGw ? `Gateway: ${card.iphostGw}` : undefined}
                            className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/35 font-mono text-emerald-200"
                          >
                            IPHOST:{' '}
                            <strong className="text-emerald-300">
                              {card.iphostCidr ? `${card.iphost}/${card.iphostCidr}` : card.iphost}
                            </strong>
                          </span>
                        )}
                        {card.macs.length > 0 && (
                          <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono">
                            MACs: {card.macs.slice(0, 2).map((m) => `${m.mac} (V${m.vlan})`).join(', ')}
                            {card.macs.length > 2 ? ` +${card.macs.length - 2}` : ''}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Blacklist / Conflicts / Moves Alerts */}
                    {(card.blacklist.length > 0 ||
                      card.conflicts.length > 0 ||
                      card.moves.length > 0 ||
                      (card.provisionedLocations && card.provisionedLocations.length > 1)) && (() => {
                      const isCardActive = /^ACTIVE/i.test(card.status);
                      const sameOltBl = card.where.oltId
                        ? card.blacklist.filter((b) => b.oltId === card.where.oltId)
                        : card.blacklist;
                      const otherOltBl = card.where.oltId
                        ? card.blacklist.filter((b) => b.oltId !== card.where.oltId)
                        : [];
                      return (
                      <div className="mt-2 space-y-1">
                        {!isCardActive && sameOltBl.map((b, bIdx) => {
                          const blSlot = String(b.slot || '').trim();
                          const blIface = blSlot.startsWith('gpon')
                            ? `${blSlot}/${b.port}`
                            : blSlot && b.port
                              ? `gpon${blSlot}/${b.port}`
                              : card.where.iface || '';
                          return (
                            <div
                              key={`${b.oltId}-${bIdx}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-950/35 border border-rose-500/35 text-[11px] text-rose-200"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Ban className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                                <span className="truncate">
                                  <strong>BLACKLIST nesta OLT</strong> ({displayOltById(b.oltId, b.oltName)} • slot {b.slot} / porta {b.port})
                                  {b.cause ? ` — Causa: ${b.cause}` : ''}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {onRequestEnableOnu && b.oltId && blIface && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onRequestEnableOnu(b.oltId, blIface, card.serial);
                                      onClose();
                                    }}
                                    className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[10px] font-semibold text-emerald-200 inline-flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" /> Reabilitar
                                  </button>
                                )}
                                {onRequestClearBlacklistAll && card.blacklist.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onRequestClearBlacklistAll(card.serial);
                                      onClose();
                                    }}
                                    className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[10px] font-semibold text-amber-200"
                                  >
                                    Limpar em todas OLTs
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                        {(otherOltBl.length > 0 || (isCardActive && sameOltBl.length > 0)) && (
                          <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-400">
                            <span className="truncate">
                              Blacklist residual em outra OLT ({card.blacklist.map((b) => `${b.oltName} ${b.slot}/${b.port}`).join(', ')}) — não afeta a ONU ativa.
                            </span>
                            {onRequestClearBlacklistAll && (
                              <button
                                type="button"
                                onClick={() => {
                                  onRequestClearBlacklistAll(card.serial);
                                  onClose();
                                }}
                                className="shrink-0 px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-200"
                              >
                                Remover da Blacklist em todas as OLTs
                              </button>
                            )}
                          </div>
                        )}
                        {card.provisionedLocations && card.provisionedLocations.length > 1 && (
                          <div className="px-2.5 py-2 rounded-lg bg-purple-950/25 border border-purple-500/35 text-[11px] space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 text-purple-200 font-semibold">
                                <Server className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                                <span>Provisionada em {card.provisionedLocations.length} locais (duplicidade entre OLTs/PONs):</span>
                              </div>
                              {onRequestRemoveDuplicatesAll && card.where.oltId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onRequestRemoveDuplicatesAll(card.serial, card.where.oltId!, card.where.iface);
                                    onClose();
                                  }}
                                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-[10px] font-semibold text-rose-200 inline-flex items-center gap-1"
                                >
                                  <Trash2 className="w-3 h-3" /> Remover duplicatas das outras OLTs
                                </button>
                              )}
                            </div>
                            <div className="space-y-1">
                              {card.provisionedLocations.map((loc, lIdx) => {
                                const isInact = /INACTIVE|INVALID/i.test(loc.status);
                                return (
                                  <div
                                    key={`${loc.oltId}-${loc.iface}-${lIdx}`}
                                    className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-black/60 border border-zinc-800/80"
                                  >
                                    <span className="font-mono text-zinc-200 truncate">
                                      {loc.oltName} • {loc.iface}{' '}
                                      <span className={isInact ? 'text-rose-400' : 'text-emerald-400'}>
                                        ({loc.status})
                                      </span>
                                      {loc.alias ? ` — ${loc.alias}` : ''}
                                    </span>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onNavigateToPon(loc.oltId, loc.iface, card.serial);
                                          onClose();
                                        }}
                                        className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300"
                                      >
                                        Abrir
                                      </button>
                                      {onRequestRemoveDuplicatesAll && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onRequestRemoveDuplicatesAll(card.serial, loc.oltId, loc.iface);
                                            onClose();
                                          }}
                                          title="Manter apenas este local e remover das demais OLTs"
                                          className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-emerald-300"
                                        >
                                          Manter esta
                                        </button>
                                      )}
                                      {onRemoveOnu && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onRemoveOnu(loc.oltId, loc.iface, card.serial);
                                            onClose();
                                          }}
                                          title="Remover duplicata (#74 no onu)"
                                          className={`px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 ${
                                            isInact
                                              ? 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/45 text-rose-200 font-semibold'
                                              : 'bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/30 text-rose-300'
                                          }`}
                                        >
                                          <Trash2 className="w-3 h-3" /> Remover (#74)
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {card.conflicts
                          .filter((cf) => !cf.startsWith('Na blacklist de'))
                          .map((cf, cIdx) => (
                            <div
                              key={cIdx}
                              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-amber-950/30 border border-amber-500/30 text-[11px] text-amber-200"
                            >
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              <span>{cf}</span>
                            </div>
                          ))}
                        {card.moves.length > 0 && (
                          <div className="text-[10px] text-zinc-500 px-1">
                            Movida anteriormente de {card.moves[0].oltName} {card.moves[0].iface} em{' '}
                            {formatObservedDate(card.moves[0].at)}
                          </div>
                        )}
                      </div>
                      );
                    })()}

                    {/* Per-Card Actions */}
                    <div className="mt-2.5 pt-2 border-t border-zinc-800/60 flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => copyText(card.serial, `ser-${card.serial}`)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300"
                      >
                        {copiedKey === `ser-${card.serial}` ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3 text-zinc-400" />
                        )}
                        <span>{copiedKey === `ser-${card.serial}` ? 'Copiado' : 'Copiar Serial'}</span>
                      </button>

                      {card.where.oltId && card.where.iface && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateToPon(card.where.oltId!, card.where.iface, card.serial);
                              onClose();
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-100 hover:bg-white text-black text-[11px] font-semibold"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Abrir na PON</span>
                          </button>

                          {card.verdict !== 'DESPROVISIONADA' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  onInspectOnu(card.where.oltId!, card.serial, card.where.iface);
                                  onClose();
                                }}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200"
                              >
                                <Activity className="w-3 h-3 text-sky-400" />
                                <span>Inspecionar</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (onInspectOnuHistory) {
                                    onInspectOnuHistory(card.where.oltId!, card.serial, card.where.iface);
                                  } else {
                                    onInspectOnu(card.where.oltId!, card.serial, card.where.iface);
                                  }
                                  onClose();
                                }}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-cyan-300"
                              >
                                <History className="w-3 h-3 text-cyan-400" />
                                <span>Histórico</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onEditOnu(card.where.oltId!, card.where.iface, card.serial);
                                  onClose();
                                }}
                                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-200"
                              >
                                <Edit3 className="w-3 h-3 text-amber-400" />
                                <span>Editar</span>
                              </button>
                              {(onRequestResolveLosFixa || onRequestEnableOnu) &&
                                (/INACTIVE|INVALID/i.test(card.status) || card.blacklist.length > 0) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (onRequestResolveLosFixa) {
                                        onRequestResolveLosFixa(card.serial);
                                      } else {
                                        onRequestEnableOnu?.(card.where.oltId!, card.where.iface, card.serial);
                                      }
                                      onClose();
                                    }}
                                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] font-semibold text-amber-200"
                                  >
                                    <RotateCcw className="w-3 h-3 text-amber-400" />
                                    <span>Resolver LOS Fixa</span>
                                  </button>
                                )}
                              {onOpenOnuScripts && card.iphost && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onOpenOnuScripts(card.where.oltId!, card.serial, card.where.iface);
                                    onClose();
                                  }}
                                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200"
                                >
                                  <Wifi className="w-3 h-3 text-emerald-400" />
                                  <span>Scripts ONU ({card.iphost})</span>
                                </button>
                              )}
                            </>
                          )}
                        </>
                      )}

                      {card.unconfigured.map((u, uIdx) => (
                        <button
                          key={`${u.oltId}-${u.iface}-${uIdx}`}
                          type="button"
                          onClick={() => {
                            onProvisionOnu(u.oltId, u.iface, card.serial, u.model || card.model);
                            onClose();
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-[11px] font-semibold text-sky-200"
                        >
                          <PlusCircle className="w-3 h-3" />
                          <span>
                            Provisionar em {u.oltName} {u.iface}
                          </span>
                        </button>
                      ))}

                      {card.where.oltId && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenSsh(card.where.oltId!);
                            onClose();
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300"
                        >
                          <Terminal className="w-3 h-3 text-zinc-400" />
                          <span>Abrir SSH</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Shortcuts */}
        <div className="px-4 py-2 border-t border-zinc-800 bg-black/60 flex items-center justify-between text-[10px] text-zinc-500">
          <div className="flex items-center gap-3">
            <span>↑ / ↓ navegar</span>
            <span>Enter ação principal</span>
            <span>Ctrl+Enter buscar ao vivo nas OLTs</span>
            <span>Esc fechar</span>
          </div>
          <div className="flex items-center gap-1 text-zinc-400">
            <Radio className="w-3 h-3 text-emerald-400" />
            <span>Busca instantânea em histórico persistido + varredura paralela</span>
          </div>
        </div>
      </div>
    </div>
  );
};
