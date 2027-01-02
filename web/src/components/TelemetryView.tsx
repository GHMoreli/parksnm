import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Download,
  RefreshCw,
  Search,
  ShieldCheck
} from 'lucide-react';
import { api } from '../api';
import { fetchAndSaveToDownloads } from '../utils/csvExport';
import type { TelemetryEventItem, TelemetryFingerprintGroup } from '../types';

export const TelemetryView: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [events, setEvents] = useState<TelemetryEventItem[]>([]);
  const [groups, setGroups] = useState<TelemetryFingerprintGroup[]>([]);
  const [versionHealth, setVersionHealth] = useState<
    { version: string; total: number; errors: number; bootCount: number; stationsCount: number }[]
  >([]);
  const [facets, setFacets] = useState<{
    versions: string[];
    actors: string[];
    categories: string[];
    eventTypes: string[];
  }>({ versions: [], actors: [], categories: [], eventTypes: [] });
  const [stats, setStats] = useState<{ byLevel: Record<string, number>; byRole: Record<string, number> }>({
    byLevel: {},
    byRole: {}
  });
  const [levelFilter, setLevelFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [versionFilter, setVersionFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [queryFilter, setQueryFilter] = useState('');
  const [selectedFingerprint, setSelectedFingerprint] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [localSnapshotInfo, setLocalSnapshotInfo] = useState<{
    installId?: string;
    bootId?: string;
    faultTail?: string;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [remoteRes, localRes] = await Promise.all([
        api.getTelemetryEvents({
          level: levelFilter || undefined,
          role: roleFilter || undefined,
          version: versionFilter || undefined,
          category: categoryFilter || undefined,
          operatorUser: actorFilter || undefined,
          from: fromFilter || undefined,
          to: toFilter || undefined,
          fingerprint: selectedFingerprint || undefined,
          q: queryFilter.trim() || undefined,
          limit: 200
        }),
        window.pywebview?.api?.get_telemetry_context?.().catch(() => null)
      ]);
      setEvents(remoteRes.events || []);
      setGroups(remoteRes.groups || []);
      setStats(remoteRes.stats || { byLevel: {}, byRole: {} });
      if (remoteRes.versionHealth) setVersionHealth(remoteRes.versionHealth);
      if (remoteRes.facets) setFacets(remoteRes.facets);
      if (localRes) {
        setLocalSnapshotInfo({
          installId: localRes.installId,
          bootId: localRes.bootId,
          faultTail: localRes.faultTail
        });
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Falha ao carregar eventos de telemetria.');
    } finally {
      setLoading(false);
    }
  }, [levelFilter, roleFilter, versionFilter, categoryFilter, actorFilter, fromFilter, toFilter, queryFilter, selectedFingerprint]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filterParams = {
    level: levelFilter || undefined,
    role: roleFilter || undefined,
    version: versionFilter || undefined,
    category: categoryFilter || undefined,
    operatorUser: actorFilter || undefined,
    from: fromFilter || undefined,
    to: toFilter || undefined,
    fingerprint: selectedFingerprint || undefined,
    q: queryFilter.trim() || undefined
  };

  const handleExportBundle = async () => {
    setExportBusy(true);
    setErr(null);
    try {
      await fetchAndSaveToDownloads(
        '/api/telemetry/diagnostic-bundle',
        'ParksNM_Diagnostico_Completo',
        { method: 'POST', body: JSON.stringify({ limit: 500 }) },
        'json'
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao exportar bundle forense.');
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportCsv = async (scope: 'events' | 'groups') => {
    setExportBusy(true);
    setErr(null);
    try {
      await fetchAndSaveToDownloads(
        api.getTelemetryCsvUrl(scope, filterParams),
        scope === 'groups' ? 'ParksNM_Telemetria_Grupos' : 'ParksNM_Telemetria',
        undefined,
        'csv'
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao exportar CSV de telemetria.');
    } finally {
      setExportBusy(false);
    }
  };

  const levelBadge = (lv: string) => {
    const low = String(lv || 'info').toLowerCase();
    if (low === 'fatal' || low === 'error') {
      return 'bg-rose-500/15 border-rose-500/40 text-rose-300';
    }
    if (low === 'warn') {
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300';
    }
    return 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300';
  };

  const fatalCount = (stats.byLevel.fatal || 0) + (stats.byLevel.error || 0);
  const warnCount = stats.byLevel.warn || 0;
  const infoCount = stats.byLevel.info || 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-6 bg-[#07080a] text-zinc-100 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#e07a3f]" />
            <span>Telemetria Forense &amp; Saúde das Estações</span>
          </h2>
          <p className="text-xs text-zinc-400">
            Logs estruturados rotativos (redigidos contra senhas e tokens) correlacionados por estação, versão e fingerprint.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv('events')}
            disabled={exportBusy}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>Eventos CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv('groups')}
            disabled={exportBusy}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs text-zinc-200 flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-sky-400" />
            <span>Grupos CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportBundle()}
            disabled={exportBusy}
            className="px-3 py-1.5 rounded-lg bg-[#e07a3f] hover:brightness-110 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exportBusy ? 'Gerando...' : 'Pacote Diagnóstico'}</span>
          </button>
        </div>
      </div>

      {/* Cards de resumo */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="p-3 rounded-xl bg-[#0e1015] border border-zinc-800">
          <div className="text-[11px] text-zinc-400">Erros / Fatais</div>
          <div className="text-lg font-mono font-bold text-rose-400">{fatalCount}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#0e1015] border border-zinc-800">
          <div className="text-[11px] text-zinc-400">Alertas (Warn)</div>
          <div className="text-lg font-mono font-bold text-amber-400">{warnCount}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#0e1015] border border-zinc-800">
          <div className="text-[11px] text-zinc-400">Eventos Ciclo de Vida</div>
          <div className="text-lg font-mono font-bold text-emerald-400">{infoCount}</div>
        </div>
        <div className="p-3 rounded-xl bg-[#0e1015] border border-zinc-800">
          <div className="text-[11px] text-zinc-400 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
            Privacidade
          </div>
          <div className="text-xs font-mono text-zinc-300 mt-1">Redação + Rotação 5MB×5</div>
        </div>
      </div>

      {localSnapshotInfo?.faultTail && (
        <div className="p-3 rounded-xl bg-rose-950/30 border border-rose-500/40 space-y-1">
          <div className="text-xs font-semibold text-rose-300 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" /> Falha nativa detectada em execução anterior desta estação
          </div>
          <pre className="text-[11px] font-mono text-rose-200/80 whitespace-pre-wrap max-h-28 overflow-auto">
            {localSnapshotInfo.faultTail}
          </pre>
        </div>
      )}

      {err && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      {/* Grupos por Fingerprint */}
      {groups.length > 0 && (
        <div className="p-3 rounded-xl bg-[#0c0e12] border border-zinc-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-300">Agrupamento por Assinatura (Fingerprint)</span>
            {selectedFingerprint && (
              <button
                type="button"
                onClick={() => setSelectedFingerprint('')}
                className="text-[11px] text-sky-400 hover:underline"
              >
                Limpar filtro fingerprint ({selectedFingerprint})
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
            {groups.slice(0, 8).map((g) => (
              <button
                key={g.fingerprint}
                type="button"
                onClick={() =>
                  setSelectedFingerprint((cur) => (cur === g.fingerprint ? '' : g.fingerprint))
                }
                className={`text-left p-2 rounded-lg border transition text-xs ${
                  selectedFingerprint === g.fingerprint
                    ? 'bg-[#e07a3f]/15 border-[#e07a3f]/60'
                    : 'bg-black/60 border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-zinc-200 truncate">
                    {g.component} • {g.eventType}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${levelBadge(g.level)}`}>
                    {g.count}× ({g.stationCount} nó(s))
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 truncate mt-0.5">{g.sampleMessage}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={queryFilter}
            onChange={(e) => setQueryFilter(e.target.value)}
            placeholder="Filtrar por mensagem, evento, estação ou operador..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-100"
          />
        </div>
        <select
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200"
        >
          <option value="">Todos os níveis</option>
          <option value="fatal">Fatal</option>
          <option value="error">Error</option>
          <option value="warn">Warn</option>
          <option value="info">Info</option>
        </select>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200"
        >
          <option value="">Todas as edições</option>
          <option value="server">Server</option>
          <option value="admin">Admin</option>
          <option value="client">Client</option>
          <option value="backup">Backup</option>
        </select>
        <select
          value={versionFilter}
          onChange={(e) => setVersionFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200 font-mono"
        >
          <option value="">Todas versões</option>
          {facets.versions.map((v) => (
            <option key={v} value={v}>
              v{v}
            </option>
          ))}
        </select>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200"
        >
          <option value="">Todas categorias</option>
          {facets.categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={actorFilter}
          onChange={(e) => setActorFilter(e.target.value)}
          className="px-2.5 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200 font-mono"
        >
          <option value="">Todos operadores</option>
          {facets.actors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <input
          type="date"
          value={fromFilter}
          onChange={(e) => setFromFilter(e.target.value)}
          title="Data inicial"
          className="px-2 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200 font-mono"
        />
        <input
          type="date"
          value={toFilter}
          onChange={(e) => setToFilter(e.target.value)}
          title="Data final"
          className="px-2 py-1.5 rounded-lg bg-[#0e1015] border border-zinc-800 text-xs text-zinc-200 font-mono"
        />
      </div>

      {/* Saúde por versão */}
      {versionHealth.length > 0 && (
        <div className="p-3 rounded-xl bg-[#0c0e12] border border-zinc-800 flex flex-wrap gap-2 items-center">
          <span className="text-[11px] font-semibold text-zinc-400 mr-1">Saúde por Versão:</span>
          {versionHealth.map((vh) => (
            <button
              key={vh.version}
              type="button"
              onClick={() => setVersionFilter((cur) => (cur === vh.version ? '' : vh.version))}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono transition ${
                versionFilter === vh.version
                  ? 'bg-[#e07a3f]/20 border-[#e07a3f] text-zinc-100'
                  : 'bg-black/60 border-zinc-800 text-zinc-300 hover:border-zinc-700'
              }`}
            >
              v{vh.version} • {vh.stationsCount} nó(s) • {vh.bootCount} boot(s) •{' '}
              <span className={vh.errors > 0 ? 'text-rose-400 font-semibold' : 'text-emerald-400'}>
                {vh.errors} erro(s)
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Tabela de Eventos */}
      <div className="rounded-xl border border-zinc-800 bg-[#0b0d11] overflow-hidden">
        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#11141b] text-zinc-400 border-b border-zinc-800 sticky top-0">
              <tr>
                <th className="py-2 px-3">Horário</th>
                <th className="py-2 px-2">Nível</th>
                <th className="py-2 px-2">Estação / Edição</th>
                <th className="py-2 px-2">Evento</th>
                <th className="py-2 px-3">Mensagem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {events.map((ev) => {
                const isOpen = expandedId === ev.eventId;
                return (
                  <React.Fragment key={ev.eventId}>
                    <tr
                      onClick={() => setExpandedId(isOpen ? null : ev.eventId)}
                      className="hover:bg-zinc-900/50 cursor-pointer"
                    >
                      <td className="py-2 px-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">
                        {new Date(ev.ts).toLocaleString('pt-BR')}
                      </td>
                      <td className="py-2 px-2">
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${levelBadge(ev.level)}`}>
                          {ev.level}
                        </span>
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-zinc-300 whitespace-nowrap">
                        {ev.hostname || '-'} ({ev.role} v{ev.appVersion})
                      </td>
                      <td className="py-2 px-2 font-mono text-[11px] text-sky-300 whitespace-nowrap">
                        {ev.component}.{ev.eventType}
                      </td>
                      <td className="py-2 px-3 text-zinc-200 max-w-md truncate">{ev.message}</td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-black/70">
                        <td colSpan={5} className="p-3 font-mono text-[11px] text-zinc-300">
                          <div className="flex flex-wrap gap-4 text-[10px] text-zinc-500 mb-1.5">
                            <span>eventId: {ev.eventId}</span>
                            <span>fingerprint: {ev.fingerprint}</span>
                            {ev.installId && <span>installId: {ev.installId}</span>}
                            {ev.bootId && <span>bootId: {ev.bootId}</span>}
                            {ev.clientIp && <span>ip: {ev.clientIp}</span>}
                          </div>
                          <pre className="whitespace-pre-wrap text-[11px] text-zinc-300 overflow-x-auto">
                            {JSON.stringify(ev.data || {}, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {events.length === 0 && !loading && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-zinc-500">
                    Nenhum evento de telemetria encontrado para os filtros aplicados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
