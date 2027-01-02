import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Flame,
  Radio,
  RefreshCw,
  ShieldAlert,
  X
} from 'lucide-react';
import type { MutedMaintenanceScope, OutageIncidentItem, OutageVerifyingCandidate } from '../types';

interface MassOutageQuickDrawerProps {
  open: boolean;
  incidents: OutageIncidentItem[];
  verifying?: OutageVerifyingCandidate[];
  mutedScopes?: MutedMaintenanceScope[];
  busy?: boolean;
  isNocOrAdmin?: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onOpenPon: (oltId: string, iface?: string) => void;
  onOpenFullCenter: () => void;
  onConfirmIncident?: (id: string) => void | Promise<void>;
  onDismissIncident?: (id: string) => void | Promise<void>;
}

function classifyRootCauseBadge(inc: OutageIncidentItem): { label: string; color: string; bg: string; border: string } {
  const txt = `${inc.kind || ''} ${inc.title || ''} ${inc.detail || ''}`.toLowerCase();
  if (/energia|dying/.test(txt)) {
    return {
      label: 'ENERGIA / Dying Gasp',
      color: 'var(--pnm-warn)',
      bg: 'var(--pnm-warn-soft)',
      border: 'var(--pnm-warn-border)'
    };
  }
  if (/atenuac|sinal|degrad/.test(txt)) {
    return {
      label: 'ATENUAÇÃO COLETIVA',
      color: '#fb923c',
      bg: 'rgba(251, 146, 60, 0.14)',
      border: 'rgba(251, 146, 60, 0.36)'
    };
  }
  if (/los|romp|fibra|pon_mass/.test(txt)) {
    return {
      label: 'ROMPIMENTO FIBRA / LOSi',
      color: 'var(--pnm-critical)',
      bg: 'var(--pnm-critical-soft)',
      border: 'var(--pnm-critical-border)'
    };
  }
  return {
    label: inc.kind || 'QUEDA MASSIVA',
    color: 'var(--pnm-text-secondary)',
    bg: 'var(--pnm-bg-elevated)',
    border: 'var(--pnm-border-default)'
  };
}

function formatConfidencePct(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function formatIncidentCopy(inc: OutageIncidentItem): string {
  const tierLabel = inc.tier === 'possible' ? 'POSSIVEL MASSIVA' : 'MASSIVA CONFIRMADA';
  const cause = classifyRootCauseBadge(inc).label;
  const pct = inc.totalOnus > 0 ? Math.round((inc.affectedCount / inc.totalOnus) * 100) : Math.round((inc.dropRatio || 0) * 100);
  const peak = Number(inc.peakAffectedCount || inc.affectedCount || 0);
  const rec = Number(inc.recoveredCount || 0);
  const still = Number(inc.stillOfflineCount ?? Math.max(0, peak - rec));
  const confPct = formatConfidencePct(inc.causeConfidence);
  const lines = [
    `[ParksNM • ${tierLabel}] ${inc.oltName}${inc.iface ? ` • ${inc.iface}` : ''}${inc.cto ? ` • CTO ${inc.cto}` : ''}`,
    `Impacto: ${inc.affectedCount}/${inc.totalOnus} ONUs (${pct}%) | Pico: ${peak} • Ainda fora: ${still} • Retornaram: ${rec}`,
    `Causa Provável: ${cause} (Confiança ${confPct}%)`,
    `Início: ${new Date(inc.startedAt).toLocaleString('pt-BR')}`,
    `Detalhe: ${inc.detail}`
  ];
  const clients = Array.isArray(inc.affectedClients) ? inc.affectedClients : [];
  if (clients.length > 0) {
    lines.push('', `Clientes Afetados (Voalle ERP — ${clients.length}):`);
    clients.slice(0, 20).forEach((c) => {
      const tag = [
        c.clientName || c.alias || c.serial,
        c.contractId ? `Contrato #${c.contractId}` : '',
        c.cto ? `CTO ${c.cto}` : '',
        c.lastTicketProtocol ? `OS #${c.lastTicketProtocol}` : ''
      ]
        .filter(Boolean)
        .join(' • ');
      lines.push(`- ${tag} [${c.serial}]`);
    });
  }
  return lines.join('\n');
}

export const MassOutageQuickDrawer: React.FC<MassOutageQuickDrawerProps> = ({
  open,
  incidents,
  verifying = [],
  mutedScopes = [],
  busy = false,
  isNocOrAdmin = false,
  onClose,
  onRefresh,
  onOpenPon,
  onOpenFullCenter,
  onConfirmIncident,
  onDismissIncident
}) => {
  const [filterTier, setFilterTier] = useState<'all' | 'confirmed' | 'possible' | 'muted'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const confirmedList = useMemo(
    () => incidents.filter((i) => (i.manuallyConfirmed === true || (i as any).autoConfirmed === true) && i.tier === 'confirmed'),
    [incidents]
  );
  const possibleList = useMemo(
    () => incidents.filter((i) => !((i.manuallyConfirmed === true || (i as any).autoConfirmed === true) && i.tier === 'confirmed')),
    [incidents]
  );

  const visibleIncidents = useMemo(() => {
    if (filterTier === 'confirmed') return confirmedList;
    if (filterTier === 'possible') return possibleList;
    if (filterTier === 'muted') return [];
    return [...confirmedList, ...possibleList];
  }, [filterTier, confirmedList, possibleList]);

  if (!open) return null;

  const handleCopy = (inc: OutageIncidentItem) => {
    const txt = formatIncidentCopy(inc);
    void navigator.clipboard?.writeText(txt);
    setCopiedId(inc.id);
    window.setTimeout(() => setCopiedId((prev) => (prev === inc.id ? null : prev)), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex justify-end bg-black/65"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: 'var(--pnm-bg-surface)',
          borderColor: 'var(--pnm-border-strong)'
        }}
        className="w-full max-w-[520px] h-full border-l flex flex-col shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div
          style={{ backgroundColor: 'var(--pnm-bg-shell)', borderColor: 'var(--pnm-border-default)' }}
          className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Radio className="w-4 h-4 shrink-0" style={{ color: confirmedList.length > 0 ? 'var(--pnm-critical)' : 'var(--pnm-accent)' }} />
            <div className="min-w-0">
              <div className="text-xs font-semibold uppercase tracking-wider text-[var(--pnm-text-primary)] truncate">
                Radar Rápido de Massivas
              </div>
              <div className="text-[11px] text-[var(--pnm-text-muted)] truncate">
                Somente quedas ativas recentes (≤ 5 min) • Offline &gt;24h e cancelados ignorados
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={busy}
              className="pnm-btn pnm-ctrl-sm"
              title="Atualizar radar agora"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="pnm-btn pnm-ctrl-sm"
              title="Fechar painel"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Tier Filter Bar */}
        <div
          style={{ backgroundColor: 'var(--pnm-bg-elevated)', borderColor: 'var(--pnm-border-default)' }}
          className="px-4 py-2 border-b pnm-toolbar shrink-0"
        >
          <button
            type="button"
            onClick={() => setFilterTier('all')}
            className={`pnm-ctrl-sm border ${
              filterTier === 'all'
                ? 'bg-zinc-800 border-[var(--pnm-accent-border)] text-white font-semibold'
                : 'border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Todas ({confirmedList.length + possibleList.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterTier('confirmed')}
            className={`pnm-ctrl-sm border ${
              filterTier === 'confirmed'
                ? 'bg-rose-950/60 border-rose-500/60 text-rose-200 font-semibold'
                : 'border-zinc-800 text-rose-300/80 hover:text-rose-200'
            }`}
          >
            <Flame className="w-3 h-3" /> Confirmadas ({confirmedList.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterTier('possible')}
            className={`pnm-ctrl-sm border ${
              filterTier === 'possible'
                ? 'bg-amber-950/60 border-amber-500/60 text-amber-200 font-semibold'
                : 'border-zinc-800 text-amber-300/80 hover:text-amber-200'
            }`}
          >
            <AlertTriangle className="w-3 h-3" /> Possíveis ({possibleList.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterTier('muted')}
            className={`pnm-ctrl-sm border ${
              filterTier === 'muted'
                ? 'bg-sky-950/60 border-sky-500/60 text-sky-200 font-semibold'
                : 'border-zinc-800 text-sky-300/80 hover:text-sky-200'
            }`}
          >
            <BellOff className="w-3 h-3" /> Silenciadas ({mutedScopes.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {filterTier === 'muted' ? (
            mutedScopes.length === 0 ? (
              <div className="p-6 rounded-xl border border-zinc-800 bg-black/40 text-center text-xs text-zinc-400">
                Nenhuma janela de manutenção silenciando alertas no momento.
              </div>
            ) : (
              mutedScopes.map((m) => (
                <div
                  key={m.jobId}
                  className="p-3 rounded-xl border border-sky-500/35 bg-sky-950/20 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sky-200 flex items-center gap-1.5">
                      <BellOff className="w-3.5 h-3.5" /> {m.title}
                    </span>
                    <span className="font-mono text-[10px] text-sky-300">
                      até {new Date(m.untilIso).toLocaleTimeString('pt-BR')}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono">
                    OLTs: {m.oltIds.length > 0 ? m.oltIds.join(', ') : 'Todas'} {m.iface ? `• PON ${m.iface}` : ''}
                  </div>
                </div>
              ))
            )
          ) : visibleIncidents.length === 0 ? (
            <div className="p-6 rounded-xl border border-emerald-900/40 bg-emerald-950/15 text-center space-y-1.5">
              <div className="text-xs font-semibold text-emerald-300">
                {verifying.length > 0
                  ? `${verifying.length} PON(s) em verificação multi-rodada`
                  : 'Nenhuma massiva ou queda correlacionada ativa'}
              </div>
              <p className="text-[11px] text-zinc-400">
                ONUs inativas crônicas e exceções manuais registradas no SQLite central são filtradas automaticamente. Confirmação 100% manual pelo NOC.
              </p>
            </div>
          ) : (
            visibleIncidents.map((inc) => {
              const isAutoConfirmed = Boolean((inc as any).autoConfirmed === true && inc.manuallyConfirmed !== true && inc.tier === 'confirmed');
              const isConfirmed = (inc.manuallyConfirmed === true || isAutoConfirmed) && inc.tier === 'confirmed';
              const cause = classifyRootCauseBadge(inc);
              const clients = Array.isArray(inc.affectedClients) ? inc.affectedClients : [];
              const expanded = expandedId === inc.id;
              const pct = inc.totalOnus > 0 ? Math.round((inc.affectedCount / inc.totalOnus) * 100) : Math.round((inc.dropRatio || 0) * 100);

              return (
                <div
                  key={inc.id}
                  style={{
                    borderColor: isConfirmed ? 'var(--pnm-critical-border)' : 'var(--pnm-warn-border)',
                    backgroundColor: isConfirmed ? 'rgba(244, 63, 94, 0.06)' : 'rgba(245, 158, 11, 0.05)'
                  }}
                  className="p-3 rounded-xl border space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase border ${
                            isConfirmed
                              ? 'bg-rose-950/80 border-rose-500/60 text-rose-200'
                              : 'bg-amber-950/80 border-amber-500/60 text-amber-200'
                          }`}
                        >
                          {isConfirmed
                            ? isAutoConfirmed
                              ? `MASSIVA AUTO-CONFIRMADA (${(inc as any).autoConfirmEvidence?.historySpanDays ?? '≥7'}d HIST.)`
                              : 'MASSIVA CONFIRMADA (MANUAL)'
                            : 'POSSÍVEL MASSIVA (AGUARDANDO CONFIRMAÇÃO)'}
                        </span>
                        <span
                          style={{ color: cause.color, backgroundColor: cause.bg, borderColor: cause.border }}
                          className="px-1.5 py-0.5 rounded text-[9px] font-mono border"
                        >
                          {cause.label}
                        </span>
                        {inc.cto && (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-zinc-900 border border-zinc-700 text-zinc-200">
                            CTO {inc.cto}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-semibold text-zinc-100 truncate">
                        {inc.oltName}{inc.iface ? ` • ${inc.iface}` : ''}
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono text-[11px]">
                      <div className={isConfirmed ? 'text-rose-300 font-bold' : 'text-amber-300 font-bold'}>
                        {inc.affectedCount}/{inc.totalOnus} ativas ({pct}%)
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        Conf. {formatConfidencePct(inc.causeConfidence)}% • {new Date(inc.startedAt).toLocaleTimeString('pt-BR')}
                      </div>
                      {(Number(inc.peakAffectedCount || 0) > 0 || Number(inc.recoveredCount || 0) > 0) && (
                        <div className="text-[9px] text-zinc-400">
                          Pico {inc.peakAffectedCount ?? inc.affectedCount} • Fora {inc.stillOfflineCount ?? inc.affectedCount} • Ret. {inc.recoveredCount ?? 0}
                        </div>
                      )}
                    </div>
                  </div>

                  <p className="text-[11px] text-zinc-300 leading-snug">{inc.detail}</p>

                  <div className="pnm-toolbar pt-1">
                    <button
                      type="button"
                      onClick={() => handleCopy(inc)}
                      className="pnm-btn pnm-ctrl-sm"
                    >
                      {copiedId === inc.id ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          <span>Copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copiar Resumo NOC / OS</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onOpenPon(inc.oltId, inc.iface);
                        onClose();
                      }}
                      className="pnm-btn pnm-ctrl-sm"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Abrir PON na OLT</span>
                    </button>

                    {isNocOrAdmin && !isConfirmed && onConfirmIncident && (
                      <button
                        type="button"
                        disabled={actionBusyId === inc.id}
                        onClick={async () => {
                          setActionBusyId(inc.id);
                          try {
                            await onConfirmIncident(inc.id);
                          } finally {
                            setActionBusyId(null);
                          }
                        }}
                        className="pnm-ctrl-sm border border-rose-500/60 bg-rose-950/50 hover:bg-rose-900/60 text-rose-200 font-semibold disabled:opacity-50"
                      >
                        <Check className="w-3 h-3" />
                        <span>Confirmar Massiva</span>
                      </button>
                    )}

                    {isNocOrAdmin && onDismissIncident && (
                      <button
                        type="button"
                        disabled={actionBusyId === inc.id}
                        onClick={async () => {
                          setActionBusyId(inc.id);
                          try {
                            await onDismissIncident(inc.id);
                          } finally {
                            setActionBusyId(null);
                          }
                        }}
                        className="pnm-btn pnm-ctrl-sm text-zinc-300 hover:text-white disabled:opacity-50"
                      >
                        <X className="w-3 h-3" />
                        <span>Descartar</span>
                      </button>
                    )}

                    {clients.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : inc.id)}
                        className="pnm-btn pnm-ctrl-sm ml-auto"
                      >
                        {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                        <span>Clientes Voalle ({clients.length})</span>
                      </button>
                    )}
                  </div>

                  {expanded && clients.length > 0 && (
                    <div className="mt-1 rounded-lg bg-black/70 border border-zinc-800 max-h-48 overflow-y-auto divide-y divide-zinc-800/80">
                      {clients.map((c, idx) => (
                        <div key={`${c.serial}-${idx}`} className="px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium text-zinc-100 truncate">
                              {c.clientName || c.alias || c.serial}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-400 truncate">
                              {c.serial}
                              {c.contractId ? ` • Contrato #${c.contractId}` : ''}
                              {c.cto ? ` • CTO ${c.cto}` : ''}
                              {c.lastTicketProtocol ? ` • OS #${c.lastTicketProtocol}` : ''}
                            </div>
                          </div>
                          {(() => {
                            const st = String(c.contractStatusNorm || c.contractStatus || '').toLowerCase();
                            if (!st || st === 'unknown') return null;
                            const isActiveSt = st === 'active' || st === 'normal' || st === 'ativo';
                            const isBlockedSt = st === 'blocked' || st === 'financial_block' || st === 'suspended' || st === 'bloqueado';
                            return (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-mono uppercase shrink-0 border ${
                                  isActiveSt
                                    ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-300'
                                    : isBlockedSt
                                    ? 'bg-amber-950/60 border-amber-700/60 text-amber-300'
                                    : 'bg-rose-950/60 border-rose-700/60 text-rose-300'
                                }`}
                              >
                                {st}
                              </span>
                            );
                          })()}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {filterTier !== 'muted' && verifying.length > 0 && (
            <div className="p-3 rounded-xl border border-amber-700/40 bg-amber-950/15 space-y-1.5">
              <div className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" />
                <span>Em verificação multi-rodada ({verifying.length})</span>
              </div>
              <div className="space-y-1">
                {verifying.map((v) => (
                  <div
                    key={v.scopeKey}
                    className="flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-300 border-t border-amber-900/30 pt-1"
                  >
                    <span className="truncate">
                      {v.oltAlias || v.oltName} • {v.iface} ({v.affectedCount} ONUs)
                    </span>
                    <span className="shrink-0 text-amber-300">
                      Rodada {v.rounds}/{v.requiredRounds}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{ backgroundColor: 'var(--pnm-bg-shell)', borderColor: 'var(--pnm-border-default)' }}
          className="px-4 py-2.5 border-t flex items-center justify-between gap-2 shrink-0"
        >
          <span className="text-[10px] font-mono text-zinc-500 flex items-center gap-1.5">
            <Activity className="w-3 h-3" style={{ color: 'var(--pnm-accent)' }} />
            Binomial Z &ge; 4.5σ sobre pool ativo (&le;24h)
          </span>
          <button
            type="button"
            onClick={() => {
              onOpenFullCenter();
              onClose();
            }}
            className="pnm-btn-primary pnm-ctrl-sm"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Centro de Incidentes</span>
          </button>
        </div>
      </div>
    </div>
  );
};
