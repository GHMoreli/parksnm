import React, { useEffect, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { copyTextToClipboard } from '../utils/clipboard';
import type { OnuLanPortState } from '../types';

export type ToastTone = 'ok' | 'info' | 'warn' | 'critical';

interface ToastPayload {
  id: string;
  message: string;
  tone: ToastTone;
}

const TOAST_EVENT = 'pnm-micro-toast';

export function notifyToast(message: string, tone: ToastTone = 'ok') {
  if (typeof window === 'undefined' || !message) return;
  window.dispatchEvent(
    new CustomEvent<ToastPayload>(TOAST_EVENT, {
      detail: {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        message,
        tone
      }
    })
  );
}

export function MicroToastHost() {
  const [items, setItems] = useState<ToastPayload[]>([]);

  useEffect(() => {
    const onToast = (ev: Event) => {
      const detail = (ev as CustomEvent<ToastPayload>).detail;
      if (!detail?.message) return;
      setItems((prev) => [...prev.slice(-3), detail]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((item) => item.id !== detail.id));
      }, 2400);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-9 right-3 z-[70] flex flex-col gap-1.5 pointer-events-none max-w-[min(320px,calc(100vw-24px))]"
    >
      {items.map((item) => {
        const dotColor =
          item.tone === 'critical'
            ? 'var(--pnm-critical)'
            : item.tone === 'warn'
            ? 'var(--pnm-warn)'
            : item.tone === 'info'
            ? 'var(--pnm-good)'
            : 'var(--pnm-ok)';
        const borderColor =
          item.tone === 'critical'
            ? 'var(--pnm-critical-border)'
            : item.tone === 'warn'
            ? 'var(--pnm-warn-border)'
            : item.tone === 'info'
            ? 'var(--pnm-good-border)'
            : 'var(--pnm-ok-border)';
        return (
          <div
            key={item.id}
            style={{
              backgroundColor: 'var(--pnm-bg-elevated)',
              borderColor,
              color: 'var(--pnm-text-primary)',
              borderRadius: 'var(--pnm-r-md)'
            }}
            className="pnm-toast-enter pointer-events-auto border px-2.5 py-1.5 shadow-lg flex items-center gap-2 text-[11px] font-mono"
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
            <span className="truncate flex-1">{item.message}</span>
            <button
              type="button"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
              className="opacity-60 hover:opacity-100 shrink-0"
              title="Fechar"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function SegmentedHealthBar({
  active,
  inactive = 0,
  invalid = 0,
  total,
  height = 2,
  className = ''
}: {
  active: number;
  inactive?: number;
  invalid?: number;
  total?: number;
  height?: number;
  className?: string;
}) {
  const denom = Math.max(1, total ?? active + inactive + invalid);
  const actPct = Math.min(100, Math.max(0, (active / denom) * 100));
  const warnVal = Math.max(0, inactive);
  const critVal = Math.max(0, invalid > 0 ? invalid : Math.max(0, denom - active - warnVal));
  const warnPct = Math.min(100 - actPct, (warnVal / denom) * 100);
  const critPct = Math.min(100 - actPct - warnPct, (critVal / denom) * 100);

  return (
    <div
      className={`w-full overflow-hidden rounded-full flex ${className}`}
      style={{ height, backgroundColor: 'var(--pnm-border-subtle)' }}
    >
      {actPct > 0 && <div style={{ width: `${actPct}%`, backgroundColor: 'var(--pnm-ok)' }} />}
      {warnPct > 0 && <div style={{ width: `${warnPct}%`, backgroundColor: 'var(--pnm-warn)' }} />}
      {critPct > 0 && <div style={{ width: `${critPct}%`, backgroundColor: 'var(--pnm-critical)' }} />}
    </div>
  );
}

export function getOpticalTone(dbm: number | null | undefined): {
  color: string;
  pct: number;
  label: string;
} {
  if (dbm == null || Number.isNaN(dbm)) {
    return { color: 'var(--pnm-text-muted)', pct: 0, label: 'Sem sinal' };
  }
  const clamped = Math.max(-32, Math.min(-14, dbm));
  const pct = Math.round(((clamped + 32) / 18) * 100);
  if (dbm < -28) return { color: 'var(--pnm-critical)', pct: Math.max(10, pct), label: 'Crítico' };
  if (dbm < -25.5) return { color: 'var(--pnm-warn)', pct, label: 'Atenção' };
  if (dbm < -24) return { color: 'var(--pnm-good)', pct, label: 'Bom' };
  return { color: 'var(--pnm-ok)', pct, label: 'Excelente' };
}

export function OpticalSignalMeter({
  dbm,
  showValue = true,
  compact = false
}: {
  dbm: number | null | undefined;
  showValue?: boolean;
  compact?: boolean;
}) {
  if (dbm == null || Number.isNaN(dbm)) {
    return (
      <span
        className="font-mono pnm-num text-[10px] tracking-tight"
        style={{ color: 'var(--pnm-text-muted)' }}
      >
        NO SIGNAL
      </span>
    );
  }
  const tone = getOpticalTone(dbm);
  return (
    <span className="inline-flex items-center gap-1.5 font-mono pnm-num" title={`${tone.label}: ${dbm.toFixed(2)} dBm`}>
      {showValue && (
        <span className="text-[11px] font-medium whitespace-nowrap" style={{ color: tone.color }}>
          {dbm.toFixed(2)} dBm
        </span>
      )}
      <span
        className={`${compact ? 'w-7' : 'w-10'} h-[3px] rounded-full overflow-hidden shrink-0 inline-block`}
        style={{ backgroundColor: 'var(--pnm-border-default)' }}
      >
        <span
          className="block h-full rounded-full transition-all duration-150"
          style={{ width: `${tone.pct}%`, backgroundColor: tone.color }}
        />
      </span>
    </span>
  );
}

export function EthernetPortBadges({
  ethernetProfiles,
  lanPorts,
  maxPorts = 4
}: {
  ethernetProfiles?: Record<string, string>;
  lanPorts?: OnuLanPortState[];
  maxPorts?: number;
}) {
  const ports = Array.from({ length: maxPorts }, (_, i) => i + 1);
  return (
    <span className="inline-flex items-center gap-1">
      {ports.map((portNum) => {
        const lan = lanPorts?.find((l) => Number(l.port) === portNum);
        const prof = ethernetProfiles?.[String(portNum)] || ethernetProfiles?.[`eth${portNum}`];
        const isUp = lan
          ? /up|link|enable/i.test(String(lan.linkState || lan.adminState || ''))
          : Boolean(prof && !/down|disable|none/i.test(prof));
        const isShut = lan ? /down|disable|shut/i.test(String(lan.adminState || '')) : false;
        const border = isUp
          ? 'var(--pnm-ok-border)'
          : isShut
          ? 'var(--pnm-critical-border)'
          : 'var(--pnm-border-default)';
        const bg = isUp
          ? 'var(--pnm-ok-soft)'
          : isShut
          ? 'var(--pnm-critical-soft)'
          : 'transparent';
        const color = isUp
          ? 'var(--pnm-ok)'
          : isShut
          ? 'var(--pnm-critical)'
          : 'var(--pnm-text-muted)';
        const titleParts = [`ETH ${portNum}`];
        if (lan?.linkState) titleParts.push(`Link: ${lan.linkState}`);
        if (lan?.speedMbps != null) titleParts.push(`${lan.speedMbps} Mbps`);
        if (prof) titleParts.push(`Perfil: ${prof}`);
        return (
          <span
            key={portNum}
            title={titleParts.join(' • ')}
            style={{
              backgroundColor: bg,
              borderColor: border,
              color,
              borderRadius: 'var(--pnm-r-sm)'
            }}
            className="w-[17px] h-[17px] border inline-flex items-center justify-center text-[10px] font-mono pnm-num leading-none select-none"
          >
            {portNum}
          </span>
        );
      })}
    </span>
  );
}

export function CopyableMono({
  value,
  label,
  className = '',
  toastLabel,
  onCopied
}: {
  value: string;
  label?: string;
  className?: string;
  toastLabel?: string;
  onCopied?: (val: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!value) return;
    void copyTextToClipboard(value).then((ok) => {
      if (!ok) {
        notifyToast('Não foi possível copiar para a área de transferência', 'warn');
        return;
      }
      setCopied(true);
      notifyToast(toastLabel ? `${toastLabel}: ${value}` : `Copiado: ${value}`, 'ok');
      onCopied?.(value);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  if (!value) {
    return <span className="font-mono text-[var(--pnm-text-muted)]">--</span>;
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={`Copiar ${value}`}
      className={`group inline-flex items-center gap-1 font-mono pnm-num text-left hover:text-[var(--pnm-text-primary)] transition-colors ${className}`}
    >
      <span className="truncate">{label ?? value}</span>
      {copied ? (
        <Check className="w-3 h-3 shrink-0" style={{ color: 'var(--pnm-ok)' }} />
      ) : (
        <Copy className="w-3 h-3 shrink-0 opacity-0 group-hover:opacity-75 transition-opacity" />
      )}
    </button>
  );
}

export function MiniSparkline({
  values,
  color = 'var(--pnm-ok)',
  width = 58,
  height = 18
}: {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  const safe = values.length >= 2 ? values : [0, ...values, 0];
  const min = Math.min(...safe);
  const max = Math.max(...safe, min + 1);
  const pad = 2;
  const stepX = (width - pad * 2) / Math.max(1, safe.length - 1);
  const pts = safe.map((v, idx) => {
    const x = pad + idx * stepX;
    const y = height - pad - ((v - min) / (max - min)) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const polyline = pts.join(' ');
  const area = `${pad},${height - pad} ${polyline} ${(width - pad).toFixed(1)},${height - pad}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0 overflow-visible">
      <polygon points={area} fill={color} fillOpacity={0.14} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={polyline}
      />
    </svg>
  );
}

export function SkeletonRows({ rows = 6, cols = 7 }: { rows?: number; cols?: number }) {
  return (
    <div className="p-3 space-y-2">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((__, c) => (
            <div key={c} className="h-5 rounded pnm-skeleton opacity-70" />
          ))}
        </div>
      ))}
    </div>
  );
}
