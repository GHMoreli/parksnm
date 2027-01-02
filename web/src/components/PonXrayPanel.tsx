import React, { useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Copy, RefreshCw, Zap } from 'lucide-react';
import { api } from '../api';
import type { PonXrayOnuItem, PonXrayResponse } from '../types';
import { MicroSparkline } from './TactileHistoryCharts';

type XrayFilter = 'all' | 'offline' | 'weak_rx' | 'errors' | 'flapping' | 'duplicate';

export const PonXrayPanel: React.FC<{
  oltId: string;
  iface: string;
  onInspectOnu: (serial: string, iface: string) => void;
}> = ({ oltId, iface, onInspectOnu }) => {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<PonXrayResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<XrayFilter>('all');
  const [hovered, setHovered] = useState<PonXrayOnuItem | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getPonXray(oltId, iface, days);
      if (res?.ok) setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [oltId, iface, days]);

  const filtered = useMemo(() => {
    const list = data?.onus || [];
    if (filter === 'all') return list;
    return list.filter((u) => {
      const st = String(u.status || '').toUpperCase();
      const isAct = st.includes('ACTIVE') && !st.includes('INACTIVE') && !st.includes('INVALID');
      if (filter === 'offline') return !isAct;
      if (filter === 'weak_rx') return typeof u.rxDbm === 'number' && u.rxDbm <= -25.0;
      if (filter === 'errors') return u.fecUncorrected > 0 || u.crcErrors > 0 || u.lastErrorDelta >= 20;
      if (filter === 'flapping') return u.flaps24h >= 1 || u.drops7d >= 2;
      if (filter === 'duplicate') return u.isDuplicate;
      return true;
    });
  }, [data, filter]);

  const s = data?.summary;
  const stablePct = s && s.totalOnus > 0 ? Math.round((s.healthyCount / s.totalOnus) * 100) : 0;

  return (
    <div className="p-3 space-y-3 bg-[#09090b] border border-zinc-800 rounded-xl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="w-4 h-4 text-sky-400" />
          <span className="text-xs font-semibold text-zinc-100">
            Raio-X Tátil — {iface}
          </span>
          {data?.maturity && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
              Histórico: {data.maturity.spanDays}d {data.maturity.spanDays >= 7 ? '✓' : '(maturando p/ auto-confirm)'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {[1, 7, 30].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={`px-2 h-6 rounded text-[10px] font-mono border ${
                days === d ? 'bg-zinc-800 text-zinc-100 border-zinc-600' : 'bg-black text-zinc-500 border-zinc-800 hover:text-zinc-300'
              }`}
            >
              {d === 1 ? '24h' : `${d}d`}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="pnm-btn px-2 h-6 text-[10px] inline-flex items-center gap-1"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Qualitative KPI strip */}
      {s && (
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-[11px] font-mono">
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">Saúde PON</div>
            <div className={`text-sm font-semibold ${stablePct >= 85 ? 'text-emerald-400' : stablePct >= 65 ? 'text-amber-300' : 'text-rose-400'}`}>
              {stablePct}% ({s.healthyCount}/{s.totalOnus})
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">RX / RSSI Méd.</div>
            <div className="text-sm font-semibold text-sky-300">
              {s.avgRxDbm ?? '--'} / {s.avgRssiDbm ?? '--'}
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">Quedas Reais ({days}d)</div>
            <div className={`text-sm font-semibold ${s.realDropsPeriod > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
              {s.realDropsPeriod}
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">ONUs c/ Erros</div>
            <div className={`text-sm font-semibold ${s.errorOnusCount > 0 ? 'text-amber-300' : 'text-zinc-300'}`}>
              {s.errorOnusCount}
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">Duplicadas Isol.</div>
            <div className={`text-sm font-semibold ${s.duplicateOnusCount > 0 ? 'text-cyan-300' : 'text-zinc-400'}`}>
              {s.duplicateOnusCount}
            </div>
          </div>
          <div className="px-2.5 py-1.5 rounded-lg bg-black border border-zinc-800">
            <div className="text-[9px] text-zinc-500 uppercase">Erros Porta PON</div>
            <div className="text-sm font-semibold text-zinc-200">
              {s.ponInputErrorsDelta + s.ponOutputErrorsDelta} / drp {s.ponDroppedDelta}
            </div>
          </div>
        </div>
      )}

      {/* Quick Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
        {[
          { id: 'all', label: `Todas (${data?.onus?.length || 0})` },
          { id: 'offline', label: `Offline/LOS (${(data?.onus || []).filter((u) => !/^ACTIVE/i.test(u.status) || /INACTIVE|INVALID/i.test(u.status)).length})` },
          { id: 'weak_rx', label: `RX ≤ -25 (${(data?.onus || []).filter((u) => typeof u.rxDbm === 'number' && u.rxDbm <= -25).length})` },
          { id: 'errors', label: `Erros BIP8/FEC (${s?.errorOnusCount || 0})` },
          { id: 'flapping', label: `Oscilantes (${(data?.onus || []).filter((u) => u.flaps24h >= 1 || u.drops7d >= 2).length})` },
          { id: 'duplicate', label: `Duplicadas (${s?.duplicateOnusCount || 0})` }
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id as XrayFilter)}
            className={`px-2.5 h-6 rounded-full border transition ${
              filter === f.id ? 'bg-sky-500/20 border-sky-400/60 text-sky-200 font-semibold' : 'bg-black border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Tactile Heatmap Grid */}
      <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-1.5" onMouseLeave={() => setHovered(null)}>
        {filtered.map((u) => {
          const tileCls =
            u.tileState === 'critical'
              ? 'bg-rose-950/70 border-rose-500/60 text-rose-100 hover:bg-rose-900/70'
              : u.tileState === 'warn'
              ? 'bg-amber-950/55 border-amber-500/50 text-amber-100 hover:bg-amber-900/60'
              : 'bg-emerald-950/45 border-emerald-500/35 text-emerald-100 hover:bg-emerald-900/50';
          return (
            <button
              key={u.serialKey}
              type="button"
              onMouseEnter={() => setHovered(u)}
              onClick={() => onInspectOnu(u.serial, iface)}
              className={`p-1.5 rounded-lg border text-left transition ${tileCls} ${
                u.isDuplicate ? 'border-dashed border-cyan-400/80' : ''
              }`}
              title={`${u.alias} (${u.serial}) • RX ${u.rxDbm ?? '--'} dBm • Quedas ${days}d: ${u.drops7d}`}
            >
              <div className="flex items-center justify-between gap-1 text-[9px] font-mono">
                <span className="opacity-70">#{u.onuIndex ?? '--'}</span>
                {u.isDuplicate ? (
                  <Copy className="w-2.5 h-2.5 text-cyan-300 shrink-0" />
                ) : u.fecUncorrected > 0 || u.crcErrors > 0 ? (
                  <Zap className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                ) : u.tileState === 'critical' ? (
                  <AlertTriangle className="w-2.5 h-2.5 text-rose-300 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                )}
              </div>
              <div className="text-[10px] font-medium truncate leading-tight mt-0.5">{u.alias}</div>
              <div className="text-[9px] font-mono opacity-80">{u.rxDbm !== null ? `${u.rxDbm}` : u.status.slice(0, 4)}</div>
            </button>
          );
        })}
      </div>

      {/* Hover detail bar */}
      <div className="px-3 py-1.5 rounded-lg bg-black border border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono min-h-[30px]">
        {hovered ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <strong className="text-zinc-100">{hovered.alias}</strong>
              <span className="text-zinc-500">{hovered.serial}</span>
              <span className="text-sky-300">RX {hovered.rxDbm ?? '--'} dBm</span>
              <span className="text-amber-300">RSSI {hovered.oltRssiDbm ?? '--'} dBm</span>
              <span className="text-zinc-300">Estab. {hovered.stabilityScore}/100</span>
              <span className={hovered.drops7d > 0 ? 'text-rose-400' : 'text-emerald-400'}>Quedas: {hovered.drops7d}</span>
              {(hovered.fecUncorrected > 0 || hovered.bip8Errors > 0) && (
                <span className="text-amber-300">BIP8 {hovered.bip8Errors} • FEC n/c {hovered.fecUncorrected}</span>
              )}
              {hovered.isDuplicate && <span className="text-cyan-300">Duplicada isolada</span>}
            </div>
            <MicroSparkline values={hovered.sparkRx} />
          </>
        ) : (
          <span className="text-zinc-500">
            Passe o mouse sobre qualquer bloco para detalhes ou clique para abrir o Dossiê Completo do cliente.
          </span>
        )}
      </div>
    </div>
  );
};
