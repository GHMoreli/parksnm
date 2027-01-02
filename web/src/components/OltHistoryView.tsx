import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Clock,
  RefreshCw,
  Server,
  TrendingDown,
  Zap
} from 'lucide-react';
import { api } from '../api';
import type { OltDevice, OltFullHistoryResponse } from '../types';
import { DropActivityBarChart, OltMetricsChart } from './HistorySparkCharts';

interface OltHistoryViewProps {
  olt: OltDevice;
  onBackToShelf?: () => void;
  onInspectOnu?: (oltId: string, serial: string, iface: string) => void;
}

const PERIOD_OPTIONS = [
  { days: 1, label: '24h' },
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' }
];

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export const OltHistoryView: React.FC<OltHistoryViewProps> = ({
  olt,
  onBackToShelf,
  onInspectOnu
}) => {
  const [days, setDays] = useState(7);
  const [chartMode, setChartMode] = useState<'onus' | 'resources' | 'traffic'>('onus');
  const [data, setData] = useState<OltFullHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getOltHistory(olt.id, days);
      if (res?.ok) setData(res);
      else setError('Não foi possível carregar o histórico SQL desta OLT.');
    } catch (e: any) {
      setError(e?.message || 'Erro ao consultar histórico da OLT.');
    } finally {
      setLoading(false);
    }
  }, [olt.id, days]);

  useEffect(() => {
    void load();
  }, [load]);

  const s = data?.summary;

  return (
    <div className="p-4 space-y-4 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div className="flex items-center gap-3 min-w-0">
          {onBackToShelf && (
            <button
              type="button"
              onClick={onBackToShelf}
              className="pnm-btn px-2.5 h-8 text-xs inline-flex items-center gap-1 shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Chassi
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Server className="w-4 h-4 text-sky-400 shrink-0" />
              <h2 className="text-sm font-semibold text-zinc-100 truncate">
                Histórico SQL — {olt.alias || olt.name}
              </h2>
              <span className="text-xs font-mono text-zinc-500">{olt.host}</span>
            </div>
            <div className="text-[11px] text-zinc-500">
              Banco SQLite WAL próprio • retenção inteligente 90d (compactação 6h após 14 dias)
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-black p-0.5">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setDays(opt.days)}
                className={`px-2.5 h-7 rounded-md text-xs font-mono transition ${
                  days === opt.days ? 'bg-zinc-800 text-zinc-100 font-semibold' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="pnm-btn px-3 h-8 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Atualizar
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* 5 Balanced KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        <div className="p-3 rounded-lg bg-[#09090b] border border-zinc-800">
          <div className="text-[10px] text-zinc-500 uppercase tracking-wider">Disponibilidade</div>
          <div className="text-lg font-mono font-semibold text-emerald-400 mt-0.5">
            {s?.availabilityPct !== null && s?.availabilityPct !== undefined ? `${s.availabilityPct}%` : '--'}
          </div>
          <div className="text-[10px] font-mono text-zinc-500">
            {s?.oltDropsCount ?? 0} queda(s) da OLT
          </div>
        </div>
        <div className="p-3 rounded-lg bg-[#09090b] border border-zinc-800">
          <div className="text-[10px] text-zinc-500 uppercase tracking-wider">Latência Média</div>
          <div className="text-lg font-mono font-semibold text-sky-300 mt-0.5">
            {s?.avgLatencyMs !== null && s?.avgLatencyMs !== undefined ? `${s.avgLatencyMs} ms` : '--'}
          </div>
          <div className="text-[10px] font-mono text-zinc-500">{s?.samplesCount ?? 0} amostras SQL</div>
        </div>
        <div className="p-3 rounded-lg bg-[#09090b] border border-zinc-800">
          <div className="text-[10px] text-zinc-500 uppercase tracking-wider">Pico CPU / RAM</div>
          <div className="text-lg font-mono font-semibold text-amber-300 mt-0.5">
            {s?.peakCpuPct !== null && s?.peakCpuPct !== undefined ? `${s.peakCpuPct}%` : '--'} /{' '}
            {s?.peakRamPct !== null && s?.peakRamPct !== undefined ? `${s.peakRamPct}%` : '--'}
          </div>
          <div className="text-[10px] font-mono text-zinc-500">alerta em ≥85%</div>
        </div>
        <div className="p-3 rounded-lg bg-[#09090b] border border-zinc-800">
          <div className="text-[10px] text-zinc-500 uppercase tracking-wider">Pico Tráfego</div>
          <div className="text-lg font-mono font-semibold text-zinc-100 mt-0.5">
            {s?.peakRxMbps !== null && s?.peakRxMbps !== undefined ? `${s.peakRxMbps}` : '--'} /{' '}
            {s?.peakTxMbps !== null && s?.peakTxMbps !== undefined ? `${s.peakTxMbps}` : '--'}
          </div>
          <div className="text-[10px] font-mono text-zinc-500">Down / Up Mbps</div>
        </div>
        <div className="p-3 rounded-lg bg-[#09090b] border border-zinc-800 col-span-2 sm:col-span-1">
          <div className="text-[10px] text-zinc-500 uppercase tracking-wider">Quedas de ONUs</div>
          <div className="text-lg font-mono font-semibold text-rose-400 mt-0.5">
            {s?.totalOnuDropsPeriod ?? 0}
          </div>
          <div className="text-[10px] font-mono text-zinc-500">nos últimos {days}d</div>
        </div>
      </div>

      {/* Main Time-Series Chart */}
      <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <Activity className="w-4 h-4 text-sky-400" />
            Série Temporal da OLT ({days === 1 ? '24h' : `${days}d`})
          </div>
          <div className="inline-flex rounded-lg border border-zinc-800 bg-black p-0.5 text-[11px]">
            {[
              { id: 'onus', label: 'ONUs' },
              { id: 'resources', label: 'CPU / RAM / ms' },
              { id: 'traffic', label: 'Tráfego' }
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setChartMode(m.id as 'onus' | 'resources' | 'traffic')}
                className={`px-2.5 h-6 rounded transition ${
                  chartMode === m.id ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <OltMetricsChart points={data?.healthSeries || []} mode={chartMode} />
      </div>

      {/* Drop distribution + causes */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div className="lg:col-span-2 rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <TrendingDown className="w-3.5 h-3.5 text-rose-400" /> Quedas por Intervalo
          </div>
          <DropActivityBarChart buckets={data?.dropBuckets || []} />
        </div>
        <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> Causas Registradas
          </div>
          {(data?.dropCauses || []).length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">Sem quedas neste período.</div>
          ) : (
            <div className="space-y-1.5">
              {(data?.dropCauses || []).map((c) => {
                const pct = s?.totalOnuDropsPeriod ? Math.round((c.count / s.totalOnuDropsPeriod) * 100) : 0;
                return (
                  <div key={c.cause} className="space-y-0.5 text-[11px]">
                    <div className="flex justify-between font-mono">
                      <span className="text-zinc-300 truncate">{c.cause}</span>
                      <span className="text-zinc-400">{c.count} ({pct}%)</span>
                    </div>
                    <div className="h-1.5 rounded bg-zinc-900 overflow-hidden">
                      <div className="h-full bg-rose-500/75" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Flapping PONs + Most Unstable ONUs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400" /> PONs com Oscilação / Flaps
          </div>
          {(data?.ponFlaps || []).length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">Nenhuma PON oscilando agora.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono">
                <thead className="text-[10px] text-zinc-500 uppercase border-b border-zinc-800">
                  <tr>
                    <th className="py-1.5 text-left">PON</th>
                    <th className="py-1.5 text-right">1h</th>
                    <th className="py-1.5 text-right">24h</th>
                    <th className="py-1.5 text-right">ONUs flap</th>
                    <th className="py-1.5 text-right">Últ.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {(data?.ponFlaps || []).map((p) => (
                    <tr key={p.scopeKey} className="hover:bg-zinc-900/50">
                      <td className="py-1.5 text-zinc-200">{p.iface}</td>
                      <td className="py-1.5 text-right text-amber-300">{p.drops1h}</td>
                      <td className="py-1.5 text-right text-rose-300">{p.drops24h}</td>
                      <td className="py-1.5 text-right text-zinc-300">{p.flappingCount}</td>
                      <td className="py-1.5 text-right text-zinc-500">{fmtDateTime(p.lastFlapAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-rose-400" /> ONUs mais Instáveis (clique para histórico)
          </div>
          {(data?.topUnstableOnus || []).length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">Nenhuma ONU com flaps nas últimas 24h.</div>
          ) : (
            <div className="overflow-x-auto max-h-[240px]">
              <table className="w-full text-[11px] font-mono">
                <thead className="text-[10px] text-zinc-500 uppercase border-b border-zinc-800">
                  <tr>
                    <th className="py-1.5 text-left">ONU</th>
                    <th className="py-1.5 text-left">PON</th>
                    <th className="py-1.5 text-right">1h</th>
                    <th className="py-1.5 text-right">24h</th>
                    <th className="py-1.5 text-right">7d</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {(data?.topUnstableOnus || []).map((u) => {
                    const sk = String(u.serialKey || u.serial || '');
                    return (
                    <tr
                      key={sk}
                      className="hover:bg-zinc-900/70 cursor-pointer"
                      onClick={() => onInspectOnu?.(olt.id, sk.toUpperCase(), u.iface)}
                    >
                      <td className="py-1.5 text-sky-300 truncate max-w-[160px]">{u.alias || sk.toUpperCase()}</td>
                      <td className="py-1.5 text-zinc-400">{u.iface}</td>
                      <td className="py-1.5 text-right text-amber-300">{u.flaps1h}</td>
                      <td className="py-1.5 text-right text-rose-300">{u.flaps24h}</td>
                      <td className="py-1.5 text-right text-zinc-300">{u.flaps7d}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Optical Degradation & Event Timeline */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200">
            ONUs com Degradação Óptica ({days}d)
          </div>
          {(data?.opticalDegradation || []).length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">Sem piora óptica relevante (≥1.0 dB) no período.</div>
          ) : (
            <div className="overflow-x-auto max-h-[240px]">
              <table className="w-full text-[11px] font-mono">
                <thead className="text-[10px] text-zinc-500 uppercase border-b border-zinc-800">
                  <tr>
                    <th className="py-1.5 text-left">ONU</th>
                    <th className="py-1.5 text-left">PON</th>
                    <th className="py-1.5 text-right">Méd.</th>
                    <th className="py-1.5 text-right">Atual</th>
                    <th className="py-1.5 text-right">Δ dB</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900">
                  {(data?.opticalDegradation || []).map((r) => (
                    <tr
                      key={r.serial}
                      className="hover:bg-zinc-900/70 cursor-pointer"
                      onClick={() => onInspectOnu?.(olt.id, r.serial, r.iface)}
                    >
                      <td className="py-1.5 text-zinc-200 truncate max-w-[160px]">{r.alias || r.serial}</td>
                      <td className="py-1.5 text-zinc-400">{r.iface}</td>
                      <td className="py-1.5 text-right text-zinc-400">{r.avgRxDbm ?? '--'}</td>
                      <td className="py-1.5 text-right text-amber-300">{r.currentRxDbm ?? '--'}</td>
                      <td className="py-1.5 text-right text-rose-400">-{Number(r.deltaDb).toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#09090b] border border-zinc-800 p-3.5 space-y-2">
          <div className="text-xs font-semibold text-zinc-200">
            Timeline de Eventos (OLT &amp; PON)
          </div>
          {(data?.events || []).length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">Nenhum evento registrado neste período.</div>
          ) : (
            <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1">
              {(data?.events || []).map((ev, idx) => (
                <div
                  key={`${ev.occurredAt}-${idx}`}
                  className="px-2.5 py-1.5 rounded bg-black/50 border border-zinc-800/80 flex items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <span
                      className={`font-mono font-semibold mr-2 ${
                        ev.severity === 'critical'
                          ? 'text-rose-400'
                          : ev.severity === 'warn'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                      }`}
                    >
                      {ev.eventType}
                    </span>
                    {ev.iface && <span className="font-mono text-zinc-400 mr-2">{ev.iface}</span>}
                    {ev.affectedCount > 0 && (
                      <span className="text-zinc-300">{ev.affectedCount} ONUs</span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-zinc-500 shrink-0">{fmtDateTime(ev.occurredAt)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
