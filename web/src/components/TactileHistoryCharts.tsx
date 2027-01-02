import React, { useMemo, useState } from 'react';

export interface UptimeBucket {
  bucket: string;
  state: 'ok' | 'warn' | 'down' | 'no_data';
  uptimePct: number | null;
  dropsCount: number;
  primaryCause: string;
  maxErrorDelta: number;
  avgRxDbm: number | null;
}

export const UptimeStatusStrip: React.FC<{
  buckets: UptimeBucket[];
  selectedBucket: string | null;
  onSelectBucket: (bucket: string | null) => void;
}> = ({ buckets, selectedBucket, onSelectBucket }) => {
  const [hover, setHover] = useState<UptimeBucket | null>(null);

  const avgUptime = useMemo(() => {
    const valid = (buckets || []).filter((b) => typeof b.uptimePct === 'number');
    if (valid.length === 0) return null;
    return (valid.reduce((a, b) => a + Number(b.uptimePct || 0), 0) / valid.length).toFixed(2);
  }, [buckets]);

  if (!buckets || buckets.length === 0) return null;

  const colorOf = (s: UptimeBucket['state']) =>
    s === 'ok'
      ? 'bg-emerald-500/80 hover:bg-emerald-400'
      : s === 'warn'
      ? 'bg-amber-400/85 hover:bg-amber-300'
      : s === 'down'
      ? 'bg-rose-500/90 hover:bg-rose-400'
      : 'bg-zinc-800/70 hover:bg-zinc-700';

  const fmtLabel = (b: string) => (b.length > 10 ? `${b.slice(8, 10)}/${b.slice(5, 7)} ${b.slice(11, 13)}h` : `${b.slice(8, 10)}/${b.slice(5, 7)}`);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
        <span className="text-zinc-300 font-semibold uppercase tracking-wider">
          Disponibilidade (clique na fatia para filtrar)
        </span>
        <span className={avgUptime !== null && Number(avgUptime) >= 99 ? 'text-emerald-400' : 'text-amber-300'}>
          {avgUptime !== null ? `${avgUptime}% estável` : 'Aguardando dados'}
        </span>
      </div>

      <div className="flex items-center gap-[2px] h-7" onMouseLeave={() => setHover(null)}>
        {buckets.map((b) => {
          const isSel = selectedBucket === b.bucket;
          return (
            <button
              key={b.bucket}
              type="button"
              onMouseEnter={() => setHover(b)}
              onClick={() => onSelectBucket(isSel ? null : b.bucket)}
              className={`flex-1 h-full rounded-[2px] transition-colors ${colorOf(b.state)} ${
                isSel ? 'ring-2 ring-sky-300 ring-offset-1 ring-offset-black' : ''
              }`}
              title={`${fmtLabel(b.bucket)} • ${b.dropsCount} queda(s) • Err Δ${b.maxErrorDelta}`}
            />
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-500">
        <span>{fmtLabel(buckets[0].bucket)}</span>
        <span className="text-zinc-300 min-h-[14px]">
          {hover ? (
            <>
              <strong>{fmtLabel(hover.bucket)}</strong>
              {hover.uptimePct !== null ? ` • ${hover.uptimePct}%` : ' • sem coleta'}
              {hover.dropsCount > 0 ? ` • ${hover.dropsCount} queda(s)${hover.primaryCause ? ` (${hover.primaryCause})` : ''}` : ''}
              {hover.avgRxDbm !== null ? ` • RX ${hover.avgRxDbm} dBm` : ''}
              {hover.maxErrorDelta > 0 ? ` • Err Δ${hover.maxErrorDelta}` : ''}
            </>
          ) : selectedBucket ? (
            <span className="text-sky-300">Filtro ativo: {fmtLabel(selectedBucket)} (clique para limpar)</span>
          ) : (
            <span>Passe o mouse ou clique em uma fatia</span>
          )}
        </span>
        <span>{fmtLabel(buckets[buckets.length - 1].bucket)}</span>
      </div>
    </div>
  );
};

export interface SyncedOpticalPoint {
  sampledAt: string;
  rxDbm: number | null;
  oltRssiDbm: number | null;
}

export interface SyncedErrorPoint {
  sampledAt: string;
  bip8Delta: number;
  fecUncorrDelta: number;
  crcDelta: number;
}

export interface SyncedDropPin {
  droppedAt: string;
  cause: string;
  durationSec: number | null;
}

export const SyncedSignalErrorChart: React.FC<{
  opticalSeries: SyncedOpticalPoint[];
  errorSeries: SyncedErrorPoint[];
  drops: SyncedDropPin[];
}> = ({ opticalSeries, errorSeries, drops }) => {
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const W = 740;
  const padL = 44;
  const padR = 14;
  const plotW = W - padL - padR;

  const { minMs, maxMs, optMin, optMax, rxPath, rssiPath, errMax } = useMemo(() => {
    const allTs: number[] = [];
    opticalSeries.forEach((p) => { const t = Date.parse(p.sampledAt); if (!Number.isNaN(t)) allTs.push(t); });
    errorSeries.forEach((p) => { const t = Date.parse(p.sampledAt); if (!Number.isNaN(t)) allTs.push(t); });
    drops.forEach((p) => { const t = Date.parse(p.droppedAt); if (!Number.isNaN(t)) allTs.push(t); });
    const tMin = allTs.length ? Math.min(...allTs) : Date.now() - 86400000;
    const tMax = allTs.length ? Math.max(...allTs, tMin + 60000) : Date.now();

    const vals: number[] = [];
    opticalSeries.forEach((p) => {
      if (typeof p.rxDbm === 'number') vals.push(p.rxDbm);
      if (typeof p.oltRssiDbm === 'number') vals.push(p.oltRssiDbm);
    });
    let yLo = vals.length ? Math.min(...vals, -28.5) : -30;
    let yHi = vals.length ? Math.max(...vals, -16) : -14;
    const sp = Math.max(4, yHi - yLo);
    yLo = Math.floor(yLo - sp * 0.1);
    yHi = Math.ceil(yHi + sp * 0.1);

    const xOf = (ms: number) => padL + ((ms - tMin) / Math.max(1, tMax - tMin)) * plotW;
    const yOf = (v: number) => 14 + ((yHi - v) / (yHi - yLo)) * 124;

    let rxD = '';
    let rssiD = '';
    opticalSeries.forEach((p) => {
      const t = Date.parse(p.sampledAt);
      if (Number.isNaN(t)) return;
      const x = xOf(t);
      if (typeof p.rxDbm === 'number') rxD += `${rxD ? ' L ' : 'M '}${x.toFixed(1)} ${yOf(p.rxDbm).toFixed(1)}`;
      if (typeof p.oltRssiDbm === 'number') rssiD += `${rssiD ? ' L ' : 'M '}${x.toFixed(1)} ${yOf(p.oltRssiDbm).toFixed(1)}`;
    });

    const eMax = Math.max(1, ...errorSeries.map((e) => e.bip8Delta + e.fecUncorrDelta + e.crcDelta));
    return { minMs: tMin, maxMs: tMax, optMin: yLo, optMax: yHi, rxPath: rxD, rssiPath: rssiD, errMax: eMax };
  }, [opticalSeries, errorSeries, drops, plotW]);

  const xOf = (ms: number) => padL + ((ms - minMs) / Math.max(1, maxMs - minMs)) * plotW;
  const yOpt = (v: number) => 14 + ((optMax - v) / (optMax - optMin)) * 124;

  const hoverX = hoverMs !== null ? xOf(hoverMs) : null;
  const nearestOpt = useMemo(() => {
    if (hoverMs === null || opticalSeries.length === 0) return null;
    let best = opticalSeries[0];
    let bd = Infinity;
    for (const p of opticalSeries) {
      const d = Math.abs(Date.parse(p.sampledAt) - hoverMs);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }, [hoverMs, opticalSeries]);

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const rx = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = Math.max(0, Math.min(1, (rx - padL) / plotW));
    setHoverMs(minMs + ratio * (maxMs - minMs));
  };

  if (opticalSeries.length === 0 && errorSeries.length === 0 && drops.length === 0) {
    return (
      <div className="h-[140px] flex items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-black/40 text-xs text-zinc-500">
        Sem amostras ópticas ou de erros registradas neste período.
      </div>
    );
  }

  const fmtShort = (ms: number) => {
    const d = new Date(ms);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return (
    <div className="space-y-1">
      <svg viewBox={`0 0 ${W} 214`} className="w-full h-auto block select-none" onMouseMove={handleMove} onMouseLeave={() => setHoverMs(null)}>
        {/* Top panel: Signal RX/RSSI + Drop Pins */}
        {[optMax, (optMax + optMin) / 2, optMin].map((tv, idx) => (
          <g key={idx}>
            <line x1={padL} y1={yOpt(tv)} x2={W - padR} y2={yOpt(tv)} stroke="#27272a" strokeWidth={1} />
            <text x={padL - 6} y={yOpt(tv) + 3} textAnchor="end" fontSize={9.5} fill="#71717a" fontFamily="monospace">{tv.toFixed(0)}</text>
          </g>
        ))}
        {optMin <= -25 && optMax >= -25 && (
          <line x1={padL} y1={yOpt(-25)} x2={W - padR} y2={yOpt(-25)} stroke="#f59e0b" strokeOpacity={0.5} strokeWidth={1} strokeDasharray="4 4" />
        )}
        {optMin <= -28 && optMax >= -28 && (
          <line x1={padL} y1={yOpt(-28)} x2={W - padR} y2={yOpt(-28)} stroke="#f43f5e" strokeOpacity={0.6} strokeWidth={1} strokeDasharray="4 4" />
        )}
        {rssiPath && <path d={rssiPath} fill="none" stroke="#f59e0b" strokeWidth={1.6} strokeLinejoin="round" />}
        {rxPath && <path d={rxPath} fill="none" stroke="#38bdf8" strokeWidth={2} strokeLinejoin="round" />}

        {/* Drop Pins on signal axis */}
        {drops.slice(0, 80).map((d, i) => {
          const t = Date.parse(d.droppedAt);
          if (Number.isNaN(t)) return null;
          const x = xOf(t);
          const cLow = String(d.cause || '').toLowerCase();
          const pinColor = /dying|gasp|power/.test(cLow) ? '#f59e0b' : /pon_cut|olt/.test(cLow) ? '#a855f7' : '#f43f5e';
          return (
            <g key={i}>
              <line x1={x} y1={14} x2={x} y2={138} stroke={pinColor} strokeOpacity={0.35} strokeWidth={1} strokeDasharray="2 2" />
              <circle cx={x} cy={14} r={3.5} fill={pinColor} />
            </g>
          );
        })}

        {/* Divider & Bottom panel: Error deltas (BIP8 / FEC Uncorr / CRC) */}
        <line x1={padL} y1={154} x2={W - padR} y2={154} stroke="#3f3f46" strokeWidth={1} />
        <text x={padL - 6} y={164} textAnchor="end" fontSize={8.5} fill="#71717a" fontFamily="monospace">ERR</text>
        <line x1={padL} y1={194} x2={W - padR} y2={194} stroke="#27272a" strokeWidth={1} />
        {errorSeries.map((e, i) => {
          const t = Date.parse(e.sampledAt);
          if (Number.isNaN(t)) return null;
          const x = xOf(t);
          const tot = e.bip8Delta + e.fecUncorrDelta + e.crcDelta;
          if (tot <= 0) return null;
          const h = Math.max(3, (tot / errMax) * 34);
          const col = e.fecUncorrDelta > 0 || e.crcDelta > 0 ? '#f43f5e' : '#f59e0b';
          return <rect key={i} x={x - 2.5} y={194 - h} width={5} height={h} rx={1} fill={col} fillOpacity={0.85} />;
        })}

        <text x={padL} y={208} fontSize={9} fill="#71717a" fontFamily="monospace">{fmtShort(minMs)}</text>
        <text x={W - padR} y={208} textAnchor="end" fontSize={9} fill="#71717a" fontFamily="monospace">{fmtShort(maxMs)}</text>

        {hoverX !== null && (
          <>
            <line x1={hoverX} y1={10} x2={hoverX} y2={194} stroke="#94a3b8" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="3 3" />
            {nearestOpt && (
              <g
                transform={`translate(${Math.max(padL + 2, Math.min(W - padR - 142, hoverX + (hoverX > W - padR - 150 ? -144 : 6)))}, 14)`}
              >
                <rect width={138} height={30} rx={4} fill="#09090b" fillOpacity={0.94} stroke="#3f3f46" strokeWidth={1} />
                <text x={6} y={12} fontSize={8.5} fill="#cbd5e1" fontFamily="monospace">
                  {fmtShort(Date.parse(nearestOpt.sampledAt))}
                </text>
                <text x={6} y={24} fontSize={8.5} fill="#38bdf8" fontFamily="monospace">
                  RX {nearestOpt.rxDbm ?? '--'} | RSSI {nearestOpt.oltRssiDbm ?? '--'}
                </text>
              </g>
            )}
          </>
        )}
      </svg>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-sky-400" /> RX ONU</span>
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-amber-400" /> RSSI OLT</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" /> LOS</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400" /> Energia (DG)</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-purple-500" /> PON/OLT</span>
          <span className="text-zinc-500">Barras inf.: Δ BIP8/FEC/CRC</span>
        </div>
        {nearestOpt && hoverMs !== null ? (
          <span className="text-zinc-200">
            {fmtShort(Date.parse(nearestOpt.sampledAt))} • RX <strong className="text-sky-300">{nearestOpt.rxDbm ?? '--'}</strong> • RSSI <strong className="text-amber-300">{nearestOpt.oltRssiDbm ?? '--'}</strong>
          </span>
        ) : (
          <span>{opticalSeries.length} óptic. • {errorSeries.length} err. • {drops.length} queda(s)</span>
        )}
      </div>
    </div>
  );
};

export const MicroSparkline: React.FC<{ values: number[]; width?: number; height?: number }> = ({
  values,
  width = 56,
  height = 16
}) => {
  if (!values || values.length < 2) {
    return <span className="inline-block text-[9px] font-mono text-zinc-600" style={{ width }}>--</span>;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(0.8, max - min);
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * (width - 2) + 1;
      const y = height - 2 - ((v - min) / span) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const last = values[values.length - 1];
  const color = last <= -28 ? '#f43f5e' : last <= -25.5 ? '#f59e0b' : '#38bdf8';
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="inline-block align-middle shrink-0">
      <polyline fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" points={pts} />
    </svg>
  );
};
