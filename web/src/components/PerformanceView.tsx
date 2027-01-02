import React from 'react';
import { Activity, Clock, Cpu, Gauge, HardDrive } from 'lucide-react';
import type { DowntimeEvent, OltDevice, OltRuntimeState } from '../types';
import { InfoTip } from './InfoTip';

interface PerformanceViewProps {
  olts: OltDevice[];
  states: Record<string, OltRuntimeState>;
  downtimeEvents: DowntimeEvent[];
  selectedOltId: string | null;
  onSelectOlt: (id: string) => void;
}

export const PerformanceView: React.FC<PerformanceViewProps> = ({
  olts,
  states,
  downtimeEvents,
  selectedOltId,
  onSelectOlt
}) => {
  const olt = olts.find((o) => o.id === selectedOltId) || olts[0];
  const st = olt ? states[olt.id] : undefined;
  const sum = st?.summary;
  const history = st?.history || [];
  const maxLatency = Math.max(15, ...history.map((h) => h.latencyMs || 0));
  const oltDowntimes = olt ? downtimeEvents.filter((d) => d.oltId === olt.id) : [];

  return (
    <div className="h-full overflow-y-auto bg-black p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#09090b] border border-zinc-800/80 rounded-xl p-3">
        <div className="flex items-center gap-2.5">
          <Activity className="w-4 h-4 text-zinc-400" />
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
            Status, Downtime & Performance
          </span>
          <select
            value={olt?.id || ''}
            onChange={(e) => onSelectOlt(e.target.value)}
            className="bg-black border border-zinc-800 rounded-md px-2.5 py-1 text-xs font-semibold text-zinc-100"
          >
            {olts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} ({o.host})
              </option>
            ))}
          </select>
        </div>
        <span className="text-[11px] text-zinc-500 font-mono">
          Amostras ICMP reais: {history.length}/120
        </span>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <InfoTip term="disponibilidade" value={st?.availabilityPct}>
              <span>Disponibilidade (Sessão)</span>
            </InfoTip>
            <Clock className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-mono font-semibold text-zinc-100 mt-1.5">
            {st?.availabilityPct ?? 100}%
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            <InfoTip term="perda" value={st?.packetLossPct}>
              <span>Perda recente: {st?.packetLossPct ?? 0}%</span>
            </InfoTip>
          </div>
        </div>

        <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <InfoTip term="latência" value={st?.latencyMs}>
              <span>Latência ICMP</span>
            </InfoTip>
            <Gauge className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-mono font-semibold text-zinc-100 mt-1.5">
            {st?.latencyMs !== null && st?.latencyMs !== undefined ? `${st.latencyMs} ms` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            Porta SSH {olt?.port}: {st?.sshPortOpen ? 'Aberta' : 'Fechada'}
          </div>
        </div>

        <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <InfoTip term="cpu 5s" value={sum?.cpu.fiveSec}>
              <span>CPU (5s / 1m)</span>
            </InfoTip>
            <Cpu className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-mono font-semibold text-zinc-100 mt-1.5">
            {sum?.cpu.fiveSec !== null && sum?.cpu.fiveSec !== undefined ? `${sum.cpu.fiveSec}%` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            1m: {sum?.cpu.oneMin ?? '--'}% • 5m: {sum?.cpu.fiveMin ?? '--'}%
          </div>
        </div>

        <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <InfoTip term="memória" value={sum?.memory.usedPct}>
              <span>Memória RAM</span>
            </InfoTip>
            <HardDrive className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-mono font-semibold text-zinc-100 mt-1.5">
            {sum?.memory.usedPct !== null && sum?.memory.usedPct !== undefined ? `${sum.memory.usedPct}%` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 truncate">
            <InfoTip term="uptime" value={sum?.uptime.uptime}>
              <span>Uptime OLT: {sum?.uptime.uptime || '--'}</span>
            </InfoTip>
          </div>
        </div>
      </div>

      {/* Chart + Downtime List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Histórico de Latência ({olt?.name})
            </h4>
            <span className="text-[11px] text-zinc-500 font-mono">Máx: {maxLatency} ms</span>
          </div>

          <div className="h-44 bg-black border border-zinc-900 rounded-lg p-3 flex items-end gap-1">
            {history.length === 0 ? (
              <div className="w-full h-full flex items-center justify-center text-xs text-zinc-600">
                Aguardando amostras de ping...
              </div>
            ) : (
              history.map((h, i) => {
                const pct =
                  h.ok && h.latencyMs !== null ? Math.max(8, Math.round((h.latencyMs / maxLatency) * 100)) : 100;
                return (
                  <div
                    key={i}
                    className="flex-1 h-full flex items-end"
                    title={`${new Date(h.ts).toLocaleTimeString('pt-BR')} — ${h.ok ? `${h.latencyMs}ms` : 'Offline'}`}
                  >
                    <div
                      className={`w-full rounded-t ${
                        !h.ok ? 'bg-rose-500/70' : (h.latencyMs || 0) > 120 ? 'bg-amber-400/80' : 'bg-zinc-300/80'
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#09090b] border border-zinc-800/80 rounded-xl p-4 flex flex-col">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 mb-3">
            Downtime Registrado ({olt?.name})
          </h4>
          {oltDowntimes.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-600 bg-black rounded-lg border border-zinc-900 p-4">
              Sem quedas registradas para esta OLT.
            </div>
          ) : (
            <div className="divide-y divide-zinc-900 text-xs overflow-y-auto max-h-44">
              {oltDowntimes.map((d) => (
                <div key={d.id} className="py-2 flex items-center justify-between">
                  <span className={d.type === 'down' ? 'text-rose-400' : 'text-emerald-400'}>
                    {d.type === 'down' ? 'Offline' : 'Retornou'}
                  </span>
                  <span className="font-mono text-zinc-400">
                    {new Date(d.startedAt).toLocaleTimeString('pt-BR')}
                  </span>
                  <span className="font-mono text-zinc-200">
                    {d.durationSec !== null ? `${d.durationSec}s` : 'Em queda'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Unified Matrix */}
      <div className="bg-[#09090b] border border-zinc-800/80 rounded-xl p-4">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 mb-3">
          Visão Geral de Disponibilidade
        </h4>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="text-[10px] uppercase text-zinc-500 border-b border-zinc-800">
              <tr>
                <th className="py-2 px-3">OLT</th>
                <th className="py-2 px-3">IP</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3">
                  <InfoTip term="latência"><span>Latência</span></InfoTip>
                </th>
                <th className="py-2 px-3">
                  <InfoTip term="disponibilidade"><span>Disponibilidade</span></InfoTip>
                </th>
                <th className="py-2 px-3">
                  <InfoTip term="uptime"><span>Uptime OLT (SSH)</span></InfoTip>
                </th>
                <th className="py-2 px-3">Tráfego Uplink (RX/TX)</th>
                <th className="py-2 px-3">
                  <InfoTip term="cpu 5s"><span>CPU</span></InfoTip>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900">
              {olts.map((o) => {
                const s = states[o.id];
                let rxK = 0;
                let txK = 0;
                for (const it of s?.summary?.interfaces || []) {
                  if (/^(?:10?giga-ethernet|giga-ethernet)/i.test(it.iface) && it.lineProtocol === 'up') {
                    rxK += it.inputRateKbps;
                    txK += it.outputRateKbps;
                  }
                }
                const fmt = (k: number) =>
                  k >= 1000000 ? `${(k / 1000000).toFixed(2)}G` : k >= 1000 ? `${(k / 1000).toFixed(1)}M` : `${k}K`;
                return (
                  <tr
                    key={o.id}
                    onClick={() => onSelectOlt(o.id)}
                    className="hover:bg-zinc-900/50 cursor-pointer"
                  >
                    <td className="py-2 px-3 font-medium text-zinc-100">{o.name}</td>
                    <td className="py-2 px-3 font-mono text-zinc-400">{o.host}</td>
                    <td className="py-2 px-3">
                      <span
                        className={`font-mono text-[11px] ${
                          s?.status === 'online'
                            ? 'text-emerald-400'
                            : s?.status === 'degraded'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {s?.status || 'checking'}
                      </span>
                    </td>
                    <td className="py-2 px-3 font-mono text-zinc-300">
                      {s?.latencyMs !== null && s?.latencyMs !== undefined ? `${s.latencyMs} ms` : '--'}
                    </td>
                    <td className="py-2 px-3 font-mono text-zinc-300">{s?.availabilityPct ?? 100}%</td>
                    <td className="py-2 px-3 font-mono text-zinc-400">{s?.summary?.uptime.uptime || '--'}</td>
                    <td className="py-2 px-3 font-mono text-zinc-300">
                      {s?.summary ? `↓${fmt(rxK)} / ↑${fmt(txK)}` : '--'}
                    </td>
                    <td className="py-2 px-3 font-mono text-zinc-300">
                      {s?.summary?.cpu.fiveSec !== null && s?.summary?.cpu.fiveSec !== undefined
                        ? `${s.summary.cpu.fiveSec}%`
                        : '--'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
