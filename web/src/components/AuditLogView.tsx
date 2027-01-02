import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileText,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  User
} from 'lucide-react';
import { api } from '../api';
import { fetchAndSaveToDownloads } from '../utils/csvExport';
import type { AuditLogEntry, OltDevice } from '../types';

interface AuditLogViewProps {
  olts: OltDevice[];
  liveEntry?: AuditLogEntry | null;
  liveEntries?: AuditLogEntry[];
}

const CATEGORY_LABELS: Record<string, string> = {
  olt_write: 'Escrita OLT',
  ssh_terminal: 'Terminal SSH',
  onu_script: 'Script ONU',
  config_change: 'Configuração',
  inventory: 'Inventário',
  release: 'Repositório',
  auth: 'Autenticação'
};

export const AuditLogView: React.FC<AuditLogViewProps> = ({ olts, liveEntry, liveEntries }) => {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [actors, setActors] = useState<string[]>([]);
  const [logOlts, setLogOlts] = useState<{ oltId: string; oltName: string; oltHost: string }[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [oldestDate, setOldestDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [actor, setActor] = useState('');
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [olt, setOlt] = useState('');
  const [versionFilter, setVersionFilter] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAuditLogs({
        actor: actor || undefined,
        status: status || undefined,
        category: category || undefined,
        olt: olt || undefined,
        version: versionFilter.trim() || undefined,
        from: from || undefined,
        to: to || undefined,
        q: q.trim() || undefined,
        limit: 250
      });
      setEntries(res.entries || []);
      setTotal(res.total || 0);
      setActors(res.actors || []);
      setLogOlts(res.olts || []);
      setRetentionDays(res.retentionDays || 30);
      setOldestDate(res.oldestDate || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar logs de auditoria.');
    } finally {
      setLoading(false);
    }
  }, [actor, status, category, olt, versionFilter, from, to, q]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    const incoming = [
      ...(liveEntry ? [liveEntry] : []),
      ...(Array.isArray(liveEntries) ? liveEntries : [])
    ];
    if (incoming.length === 0) return;
    const newActors: string[] = [];
    const matching: AuditLogEntry[] = [];
    for (const item of incoming) {
      if (!item?.id) continue;
      if (item.actorUser) newActors.push(item.actorUser);
      if (actor && item.actorUser.toLowerCase() !== actor.toLowerCase()) continue;
      if (status && item.status !== status) continue;
      if (category && item.category !== category) continue;
      if (
        olt &&
        item.oltId.toLowerCase() !== olt.toLowerCase() &&
        item.oltName.toLowerCase() !== olt.toLowerCase() &&
        item.oltHost.toLowerCase() !== olt.toLowerCase()
      ) {
        continue;
      }
      matching.push(item);
    }
    if (newActors.length > 0) {
      setActors((prev) => {
        const set = new Set(prev);
        let changed = false;
        for (const a of newActors) {
          if (!set.has(a)) {
            set.add(a);
            changed = true;
          }
        }
        return changed ? Array.from(set).sort((a, b) => a.localeCompare(b)) : prev;
      });
    }
    if (matching.length === 0) return;
    let added = 0;
    setEntries((prev) => {
      const existing = new Set(prev.map((e) => e.id));
      const fresh = matching.filter((m) => !existing.has(m.id));
      if (fresh.length === 0) return prev;
      added = fresh.length;
      const merged = [...fresh, ...prev];
      const uniq = Array.from(new Map(merged.map((e) => [e.id, e])).values());
      uniq.sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')));
      return uniq.slice(0, 250);
    });
    if (added > 0) setTotal((prev) => prev + added);
  }, [liveEntry, liveEntries, actor, status, category, olt]);

  const okCount = entries.filter((e) => e.status === 'ok').length;
  const errCount = entries.filter((e) => e.status === 'error').length;
  const blockedCount = entries.filter((e) => e.status === 'blocked').length;

  const oltOptions = (() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const o of olts) {
      map.set(o.id, { id: o.id, label: `${o.name} (${o.host})` });
    }
    for (const o of logOlts) {
      if (!map.has(o.oltId)) {
        map.set(o.oltId, { id: o.oltId, label: `${o.oltName}${o.oltHost ? ` (${o.oltHost})` : ''}` });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  })();

  const csvHref = api.getAuditCsvUrl({
    actor: actor || undefined,
    status: status || undefined,
    category: category || undefined,
    olt: olt || undefined,
    version: versionFilter.trim() || undefined,
    from: from || undefined,
    to: to || undefined,
    q: q.trim() || undefined
  });

  const handleExportCsv = async () => {
    setExportBusy(true);
    setError(null);
    try {
      await fetchAndSaveToDownloads(csvHref, 'ParksNM_Auditoria', undefined, 'csv');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao exportar auditoria CSV.');
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-black text-zinc-100 overflow-hidden">
      {/* Cabeçalho & Retenção */}
      <div className="px-4 py-3 border-b border-zinc-800/80 bg-[#09090b] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5">
          <FileText className="w-4 h-4 text-[#e07a3f]" />
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-100">
              Auditoria Individual de Ações &amp; Comandos SSH
            </h2>
            <p className="text-[11px] text-zinc-500">
              Registro imutável por usuário responsável (inclusive ações via Servidor/Admin), visível para toda a equipe.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black border border-zinc-800 font-mono text-[11px] text-zinc-300">
            <Clock className="w-3.5 h-3.5 text-sky-400" />
            Expiração no servidor: {retentionDays} dias
            {oldestDate ? ` (desde ${oldestDate})` : ''}
          </span>
          <button
            type="button"
            disabled={exportBusy}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 transition disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportBusy ? 'Exportando...' : 'Exportar CSV'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-black text-xs font-semibold disabled:opacity-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="px-4 py-2 border-b border-zinc-900 bg-[#07080a] grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0">
        <div className="px-3 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Eventos</span>
          <span className="font-mono text-xs font-semibold text-zinc-100">{total}</span>
        </div>
        <div className="px-3 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Sucesso</span>
          <span className="font-mono text-xs font-semibold text-emerald-400">{okCount}</span>
        </div>
        <div className="px-3 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Erros</span>
          <span className="font-mono text-xs font-semibold text-rose-400">{errCount}</span>
        </div>
        <div className="px-3 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Bloqueados</span>
          <span className="font-mono text-xs font-semibold text-amber-400">{blockedCount}</span>
        </div>
        <div className="px-3 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center justify-between">
          <span className="text-[11px] text-zinc-400">Operadores</span>
          <span className="font-mono text-xs font-semibold text-sky-400">{actors.length}</span>
        </div>
      </div>

      {/* Filtros */}
      <div className="px-4 py-2.5 border-b border-zinc-800/80 bg-[#09090b] flex flex-wrap items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 mr-1">
          <Filter className="w-3.5 h-3.5" />
          <span>Filtros:</span>
        </div>

        <select
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200 font-mono"
        >
          <option value="">Todos usuários</option>
          {actors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
        >
          <option value="">Todos status</option>
          <option value="error">Somente Erros</option>
          <option value="blocked">Bloqueados</option>
          <option value="ok">Somente OK</option>
        </select>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
        >
          <option value="">Todas categorias</option>
          {Object.entries(CATEGORY_LABELS).map(([k, lbl]) => (
            <option key={k} value={k}>
              {lbl}
            </option>
          ))}
        </select>

        <select
          value={olt}
          onChange={(e) => setOlt(e.target.value)}
          className="bg-black border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-200"
        >
          <option value="">Todas OLTs</option>
          {oltOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={versionFilter}
          onChange={(e) => setVersionFilter(e.target.value)}
          placeholder="Versão (ex: 3.5.0)"
          className="w-32 bg-black border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-200 font-mono"
        />

        <input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          title="Data inicial"
          className="bg-black border border-zinc-800 rounded-lg px-2 py-1 text-xs text-zinc-200 font-mono"
        />
        <input
          type="text"
          value={versionFilter}
          onChange={(e) => setVersionFilter(e.target.value)}
          placeholder="Versão (ex: 3.5.0)"
          className="w-32 bg-black border border-zinc-800 rounded-lg px-2 py-1.5 text-xs text-zinc-200 font-mono"
        />

        <input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          title="Data final"
          className="bg-black border border-zinc-800 rounded-lg px-2 py-1 text-xs text-zinc-200 font-mono"
        />

        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar serial, comando, PON, IP ou PC..."
            className="w-full bg-black border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-100"
          />
        </div>

        {(actor || status || category || olt || versionFilter || from || to || q) && (
          <button
            type="button"
            onClick={() => {
              setActor('');
              setStatus('');
              setCategory('');
              setOlt('');
              setVersionFilter('');
              setFrom('');
              setTo('');
              setQ('');
            }}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300"
          >
            Limpar
          </button>
        )}
      </div>

      {/* Lista */}
      <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
        {error && (
          <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
            {error}
          </div>
        )}

        {loading && entries.length === 0 ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Carregando logs de auditoria...</span>
          </div>
        ) : entries.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-500">
            Nenhum registro de auditoria encontrado com os filtros atuais.
          </div>
        ) : (
          entries.map((entry) => {
            const isOpen = expandedId === entry.id;
            const d = new Date(entry.ts);
            const dateText = Number.isNaN(d.getTime())
              ? entry.ts
              : d.toLocaleString('pt-BR', {
                  day: '2-digit',
                  month: '2-digit',
                  year: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit'
                });

            return (
              <div
                key={entry.id}
                className={`rounded-lg border transition ${
                  entry.status === 'error'
                    ? 'bg-rose-950/15 border-rose-900/50'
                    : entry.status === 'blocked'
                    ? 'bg-amber-950/15 border-amber-800/50'
                    : 'bg-[#09090b] border-zinc-800/80'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? null : entry.id)}
                  className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02]"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    )}

                    {entry.status === 'error' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    ) : entry.status === 'blocked' ? (
                      <Ban className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}

                    <span className="font-mono text-[11px] text-zinc-400 shrink-0">{dateText}</span>

                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#e07a3f]/15 border border-[#e07a3f]/40 font-mono text-[11px] font-semibold text-amber-200 shrink-0">
                      <User className="w-3 h-3 text-[#e07a3f]" />
                      {entry.actorUser}
                    </span>

                    {entry.oltName && (
                      <span className="font-mono text-[11px] text-sky-300 shrink-0">
                        {entry.oltName}
                        {entry.iface ? `/${entry.iface}` : ''}
                      </span>
                    )}

                    <span className="text-xs text-zinc-200 truncate">{entry.summary || entry.action}</span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono text-zinc-500">
                    <span className="hidden md:inline px-1.5 py-0.5 rounded bg-black border border-zinc-800">
                      {CATEGORY_LABELS[entry.category] || entry.category}
                    </span>
                    {entry.clientIp && <span className="hidden lg:inline">{entry.clientIp}</span>}
                    {entry.durationMs > 0 && <span>{entry.durationMs}ms</span>}
                  </div>
                </button>

                {isOpen && (
                  <div className="px-4 pb-3 pt-2 border-t border-zinc-800/70 space-y-2 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
                      <div className="p-2 rounded bg-black border border-zinc-800/80">
                        <div className="text-zinc-500">Operador Responsável</div>
                        <div className="font-mono text-zinc-100 mt-0.5">{entry.actorUser}</div>
                      </div>
                      <div className="p-2 rounded bg-black border border-zinc-800/80">
                        <div className="text-zinc-500">Conta SSH usada na OLT</div>
                        <div className="font-mono text-emerald-300 mt-0.5 flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" />
                          {entry.sshAccountUsed || '-'}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-black border border-zinc-800/80">
                        <div className="text-zinc-500">Estação / IP / Usuário SO</div>
                        <div className="font-mono text-zinc-200 mt-0.5">
                          {entry.clientIp || '-'} • {entry.workstationHost || '-'}
                          {entry.workstationUser ? ` (${entry.workstationUser})` : ''}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-black border border-zinc-800/80">
                        <div className="text-zinc-500">Origem → Execução</div>
                        <div className="font-mono text-zinc-200 mt-0.5">
                          {entry.originRole || '-'} → {entry.serverRole}:{entry.serverHost || 'local'}
                        </div>
                      </div>
                    </div>

                    {(entry.oltHost || entry.serial || entry.action) && (
                      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-zinc-400">
                        <span>Ação: {entry.action}</span>
                        {entry.oltHost && <span>Host OLT: {entry.oltHost}</span>}
                        {entry.iface && <span>Porta: {entry.iface}</span>}
                        {entry.serial && <span>Serial: {entry.serial}</span>}
                      </div>
                    )}

                    {Array.isArray(entry.commands) && entry.commands.length > 0 && (
                      <div>
                        <div className="text-[11px] text-zinc-400 mb-1">Comandos executados:</div>
                        <pre className="p-2.5 rounded bg-black border border-zinc-800 font-mono text-[11px] text-emerald-200 overflow-x-auto whitespace-pre-wrap">
                          {entry.commands.join('\n')}
                        </pre>
                      </div>
                    )}

                    {entry.detail && (
                      <div>
                        <div className="text-[11px] text-zinc-400 mb-1">Detalhe / Mensagem:</div>
                        <pre className="p-2.5 rounded bg-black border border-zinc-800 font-mono text-[11px] text-rose-200 overflow-x-auto whitespace-pre-wrap">
                          {entry.detail}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
