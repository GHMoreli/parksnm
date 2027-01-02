import React, { useMemo, useState } from 'react';

function fmtShortTs(iso: string, showTime = true): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 16);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  if (!showTime) return `${dd}/${mm}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi}`;
}

export interface OpticalSeriesPoint {
  sampledAt: string;
  rxDbm: number | null;
  oltRssiDbm: number | null;
  status?: string;
}

export const OpticalHistoryChart: React.FC<{
  points: OpticalSeriesPoint[];
  height?: number;
}> = ({ points, height = 185 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 720;
  const H = height;
  const padL = 44;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { yMin, yMax, rxPath, rssiPath, coords } = useMemo(() => {
    const vals: number[] = [];
    for (const p of points) {
      if (typeof p.rxDbm === 'number' && Number.isFinite(p.rxDbm)) vals.push(p.rxDbm);
      if (typeof p.oltRssiDbm === 'number' && Number.isFinite(p.oltRssiDbm)) vals.push(p.oltRssiDbm);
    }
    let min = vals.length ? Math.min(...vals, -28.5) : -30;
    let max = vals.length ? Math.max(...vals, -16) : -14;
    const span = Math.max(4, max - min);
    min = Math.floor(min - span * 0.08);
    max = Math.ceil(max + span * 0.08);

    const toX = (i: number) =>
      points.length <= 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
    const toY = (v: number) => padT + ((max - v) / (max - min)) * plotH;

    let rxD = '';
    let rssiD = '';
    const c: { x: number; rxY: number | null; rssiY: number | null; p: OpticalSeriesPoint }[] = [];
    points.forEach((p, i) => {
      const x = toX(i);
      const rxY = typeof p.rxDbm === 'number' && Number.isFinite(p.rxDbm) ? toY(p.rxDbm) : null;
      const rssiY = typeof p.oltRssiDbm === 'number' && Number.isFinite(p.oltRssiDbm) ? toY(p.oltRssiDbm) : null;
      if (rxY !== null) rxD += `${rxD ? ' L ' : 'M '}${x.toFixed(1)} ${rxY.toFixed(1)}`;
      if (rssiY !== null) rssiD += `${rssiD ? ' L ' : 'M '}${x.toFixed(1)} ${rssiY.toFixed(1)}`;
      c.push({ x, rxY, rssiY, p });
    });
    return { yMin: min, yMax: max, rxPath: rxD, rssiPath: rssiD, coords: c };
  }, [points, plotW, plotH]);

  if (!points || points.length === 0) {
    return (
      <div className="h-[150px] flex items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-black/40 text-xs text-zinc-500">
        Sem amostras ópticas registradas no SQLite para este período. As leituras acumulam automaticamente.
      </div>
    );
  }

  const toY = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;
  const ticks = [yMax, (yMax + yMin) / 2, yMin];
  const hover = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : null;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!rect.width || coords.length === 0) return;
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0;
          let bestD = Infinity;
          for (let i = 0; i < coords.length; i++) {
            const d = Math.abs(coords[i].x - relX);
            if (d < bestD) { bestD = d; best = i; }
          }
          setHoverIdx(best);
        }}
      >
        {/* Horizontal grid */}
        {ticks.map((tv, i) => {
          const y = toY(tv);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth={1} />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={10} fill="#71717a" fontFamily="monospace">
                {tv.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Threshold guides -25 dBm (warn) and -28 dBm (crit) */}
        {yMin <= -25 && yMax >= -25 && (
          <line
            x1={padL} y1={toY(-25)} x2={W - padR} y2={toY(-25)}
            stroke="#f59e0b" strokeOpacity={0.55} strokeWidth={1} strokeDasharray="4 4"
          />
        )}
        {yMin <= -28 && yMax >= -28 && (
          <line
            x1={padL} y1={toY(-28)} x2={W - padR} y2={toY(-28)}
            stroke="#f43f5e" strokeOpacity={0.65} strokeWidth={1} strokeDasharray="4 4"
          />
        )}

        {/* Lines */}
        {rssiPath && (
          <path d={rssiPath} fill="none" stroke="#f59e0b" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
        )}
        {rxPath && (
          <path d={rxPath} fill="none" stroke="#38bdf8" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        )}

        {/* Single-point markers or few points */}
        {coords.length <= 24 && coords.map((pt, i) => (
          <g key={i}>
            {pt.rxY !== null && <circle cx={pt.x} cy={pt.rxY} r={2.5} fill="#38bdf8" />}
            {pt.rssiY !== null && <circle cx={pt.x} cy={pt.rssiY} r={2.2} fill="#f59e0b" />}
          </g>
        ))}

        {/* X axis labels */}
        <text x={padL} y={H - 6} fontSize={9.5} fill="#71717a" fontFamily="monospace">
          {fmtShortTs(points[0].sampledAt)}
        </text>
        {points.length > 1 && (
          <text x={W - padR} y={H - 6} textAnchor="end" fontSize={9.5} fill="#71717a" fontFamily="monospace">
            {fmtShortTs(points[points.length - 1].sampledAt)}
          </text>
        )}

        {/* Hover crosshair */}
        {hover && (
          <g>
            <line x1={hover.x} y1={padT} x2={hover.x} y2={H - padB} stroke="#52525b" strokeWidth={1} strokeDasharray="3 3" />
            {hover.rxY !== null && <circle cx={hover.x} cy={hover.rxY} r={4} fill="#38bdf8" stroke="#09090b" strokeWidth={1.5} />}
            {hover.rssiY !== null && <circle cx={hover.x} cy={hover.rssiY} r={4} fill="#f59e0b" stroke="#09090b" strokeWidth={1.5} />}
          </g>
        )}
      </svg>

      {/* Legend & hover bar */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-400">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-sky-400 inline-block" /> RX ONU (dBm)</span>
          <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-amber-400 inline-block" /> RSSI OLT (dBm)</span>
          <span className="inline-flex items-center gap-1 text-amber-400/80">- - -25 dBm</span>
          <span className="inline-flex items-center gap-1 text-rose-400/80">- - -28 dBm</span>
        </div>
        {hover ? (
          <span className="text-zinc-200">
            {fmtShortTs(hover.p.sampledAt)} • RX:{' '}
            <strong className="text-sky-300">{hover.p.rxDbm !== null ? `${hover.p.rxDbm} dBm` : '--'}</strong> • RSSI:{' '}
            <strong className="text-amber-300">{hover.p.oltRssiDbm !== null ? `${hover.p.oltRssiDbm} dBm` : '--'}</strong>
          </span>
        ) : (
          <span>{points.length} amostra(s) • passe o mouse para inspecionar</span>
        )}
      </div>
    </div>
  );
};

export interface OltHealthSeriesPoint {
  sampledAt: string;
  reachable: boolean;
  latencyMs: number | null;
  cpuPct: number | null;
  ramPct: number | null;
  onlineOnus: number;
  offlineOnus: number;
  rxMbps: number | null;
  txMbps: number | null;
}

export const OltMetricsChart: React.FC<{
  points: OltHealthSeriesPoint[];
  mode: 'onus' | 'resources' | 'traffic';
  height?: number;
}> = ({ points, mode, height = 200 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 760;
  const H = height;
  const padL = 46;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const seriesCfg = useMemo(() => {
    if (mode === 'onus') {
      return [
        { key: 'onlineOnus' as const, label: 'Online', color: '#10b981' },
        { key: 'offlineOnus' as const, label: 'Offline', color: '#f43f5e' }
      ];
    }
    if (mode === 'traffic') {
      return [
        { key: 'rxMbps' as const, label: 'Down (Mbps)', color: '#38bdf8' },
        { key: 'txMbps' as const, label: 'Up (Mbps)', color: '#f59e0b' }
      ];
    }
    return [
      { key: 'cpuPct' as const, label: 'CPU %', color: '#f59e0b' },
      { key: 'ramPct' as const, label: 'RAM %', color: '#38bdf8' },
      { key: 'latencyMs' as const, label: 'Latência ms', color: '#10b981' }
    ];
  }, [mode]);

  const { yMax, paths, coords } = useMemo(() => {
    const vals: number[] = [];
    for (const p of points) {
      for (const s of seriesCfg) {
        const v = p[s.key];
        if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
      }
    }
    const maxRaw = vals.length ? Math.max(...vals) : (mode === 'resources' ? 100 : 10);
    const max = Math.max(mode === 'resources' ? 100 : 5, Math.ceil(maxRaw * 1.12));
    const toX = (i: number) => (points.length <= 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);
    const toY = (v: number) => padT + ((max - v) / max) * plotH;
    const pMap: Record<string, string> = {};
    for (const s of seriesCfg) {
      let d = '';
      points.forEach((p, i) => {
        const v = p[s.key];
        if (typeof v === 'number' && Number.isFinite(v)) {
          d += `${d ? ' L ' : 'M '}${toX(i).toFixed(1)} ${toY(v).toFixed(1)}`;
        }
      });
      pMap[s.key] = d;
    }
    const c = points.map((p, i) => ({ x: toX(i), p }));
    return { yMax: max, paths: pMap, coords: c };
  }, [points, seriesCfg, mode, plotW, plotH]);

  if (!points || points.length === 0) {
    return (
      <div className="h-[160px] flex items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-black/40 text-xs text-zinc-500">
        Aguardando amostras de saúde desta OLT no SQLite. O coletor grava automaticamente a cada mudança ou a cada 15 min.
      </div>
    );
  }

  const ticks = [yMax, Math.round(yMax / 2), 0];
  const hover = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : null;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block select-none"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!rect.width || coords.length === 0) return;
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0;
          let bestD = Infinity;
          for (let i = 0; i < coords.length; i++) {
            const d = Math.abs(coords[i].x - relX);
            if (d < bestD) { bestD = d; best = i; }
          }
          setHoverIdx(best);
        }}
      >
        {ticks.map((tv, i) => {
          const y = padT + ((yMax - tv) / yMax) * plotH;
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#27272a" strokeWidth={1} />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={10} fill="#71717a" fontFamily="monospace">
                {tv}
              </text>
            </g>
          );
        })}
        {seriesCfg.map((s) =>
          paths[s.key] ? (
            <path key={s.key} d={paths[s.key]} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ) : null
        )}
        <text x={padL} y={H - 6} fontSize={9.5} fill="#71717a" fontFamily="monospace">
          {fmtShortTs(points[0].sampledAt)}
        </text>
        {points.length > 1 && (
          <text x={W - padR} y={H - 6} textAnchor="end" fontSize={9.5} fill="#71717a" fontFamily="monospace">
            {fmtShortTs(points[points.length - 1].sampledAt)}
          </text>
        )}
        {hover && (
          <line x1={hover.x} y1={padT} x2={hover.x} y2={H - padB} stroke="#52525b" strokeWidth={1} strokeDasharray="3 3" />
        )}
      </svg>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-400">
        <div className="flex items-center gap-3">
          {seriesCfg.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1">
              <span className="w-2.5 h-0.5 inline-block" style={{ backgroundColor: s.color }} /> {s.label}
            </span>
          ))}
        </div>
        {hover ? (
          <span className="text-zinc-200">
            {fmtShortTs(hover.p.sampledAt)}{' '}
            {seriesCfg.map((s) => (
              <span key={s.key} className="ml-2">
                {s.label}: <strong style={{ color: s.color }}>{hover.p[s.key] ?? '--'}</strong>
              </span>
            ))}
          </span>
        ) : (
          <span>{points.length} amostra(s)</span>
        )}
      </div>
    </div>
  );
};

export const DropActivityBarChart: React.FC<{
  buckets: { bucket: string; count: number }[];
  height?: number;
}> = ({ buckets, height = 100 }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!buckets || buckets.length === 0) {
    return (
      <div className="h-[84px] flex items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-black/40 text-xs text-zinc-500">
        Nenhuma queda registrada neste período.
      </div>
    );
  }
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const W = 720;
  const H = height;
  const padL = 28;
  const padR = 10;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slotW = plotW / buckets.length;
  const barW = Math.max(4, Math.min(28, slotW * 0.65));

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block select-none" onMouseLeave={() => setHoverIdx(null)}>
        <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="#27272a" strokeWidth={1} />
        <text x={padL - 4} y={padT + 8} textAnchor="end" fontSize={9} fill="#71717a" fontFamily="monospace">{max}</text>
        {buckets.map((b, i) => {
          const h = Math.max(2, (b.count / max) * plotH);
          const x = padL + i * slotW + (slotW - barW) / 2;
          const y = padT + plotH - h;
          const active = hoverIdx === i;
          return (
            <g key={b.bucket} onMouseEnter={() => setHoverIdx(i)}>
              <rect x={x} y={y} width={barW} height={h} rx={2} fill={active ? '#fb7185' : '#e11d48'} fillOpacity={active ? 1 : 0.78} />
            </g>
          );
        })}
        <text x={padL} y={H - 4} fontSize={9} fill="#71717a" fontFamily="monospace">
          {buckets[0].bucket.length > 10 ? buckets[0].bucket.slice(11, 16) : buckets[0].bucket.slice(5)}
        </text>
        {buckets.length > 1 && (
          <text x={W - padR} y={H - 4} textAnchor="end" fontSize={9} fill="#71717a" fontFamily="monospace">
            {buckets[buckets.length - 1].bucket.length > 10 ? buckets[buckets.length - 1].bucket.slice(11, 16) : buckets[buckets.length - 1].bucket.slice(5)}
          </text>
        )}
      </svg>
      <div className="text-[10px] font-mono text-zinc-400 text-right mt-0.5">
        {hoverIdx !== null && buckets[hoverIdx] ? (
          <span className="text-rose-300">
            {buckets[hoverIdx].bucket}: <strong>{buckets[hoverIdx].count} queda(s)</strong>
          </span>
        ) : (
          <span>{buckets.reduce((a, b) => a + b.count, 0)} queda(s) em {buckets.length} intervalo(s)</span>
        )}
      </div>
    </div>
  );
};
