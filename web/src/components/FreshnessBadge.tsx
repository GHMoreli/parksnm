import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

// Shared 15s clock across all FreshnessBadge instances (single timer instead of N intervals)
let _sharedClockMs = Date.now();
let _sharedClockTimer: number | null = null;
const _clockListeners = new Set<(ms: number) => void>();

function subscribeSharedClock15s(cb: (ms: number) => void): () => void {
  _clockListeners.add(cb);
  if (_sharedClockTimer === null && typeof window !== 'undefined') {
    _sharedClockTimer = window.setInterval(() => {
      _sharedClockMs = Date.now();
      for (const listener of _clockListeners) {
        listener(_sharedClockMs);
      }
    }, 15000);
  }
  return () => {
    _clockListeners.delete(cb);
    if (_clockListeners.size === 0 && _sharedClockTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(_sharedClockTimer);
      _sharedClockTimer = null;
    }
  };
}

interface FreshnessBadgeProps {
  timestamp?: string | null;
  label?: string;
  staleAfterSec?: number;
  compact?: boolean;
  className?: string;
}

export function formatFreshnessRelative(iso?: string | null, nowMs = Date.now()): { text: string; abs: string; tone: 'fresh' | 'aging' | 'stale' | 'none' } {
  if (!iso) return { text: 'Nunca coletado', abs: '--', tone: 'none' };
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return { text: String(iso), abs: String(iso), tone: 'none' };
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  const d = new Date(ms);
  const abs = `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR')}`;
  let text = 'agora';
  if (diffSec >= 5 && diffSec < 60) text = `há ${diffSec}s`;
  else if (diffSec >= 60 && diffSec < 3600) text = `há ${Math.floor(diffSec / 60)}m`;
  else if (diffSec >= 3600 && diffSec < 86400) text = `há ${Math.floor(diffSec / 3600)}h`;
  else if (diffSec >= 86400) text = `há ${Math.floor(diffSec / 86400)}d`;
  const tone = diffSec <= 120 ? 'fresh' : diffSec <= 600 ? 'aging' : 'stale';
  return { text, abs, tone };
}

export const FreshnessBadge: React.FC<FreshnessBadgeProps> = ({
  timestamp,
  label = 'Atualizado',
  staleAfterSec = 600,
  compact = false,
  className = ''
}) => {
  const [nowMs, setNowMs] = useState(() => _sharedClockMs);

  useEffect(() => subscribeSharedClock15s(setNowMs), []);

  const ms = timestamp ? Date.parse(timestamp) : NaN;
  const info = formatFreshnessRelative(timestamp, nowMs);
  const ageSec = !Number.isNaN(ms) ? Math.max(0, Math.floor((nowMs - ms) / 1000)) : Infinity;
  const dotColor =
    !timestamp || Number.isNaN(ms)
      ? 'var(--pnm-offline)'
      : ageSec <= 120
      ? 'var(--pnm-ok)'
      : ageSec <= staleAfterSec
      ? 'var(--pnm-warn)'
      : 'var(--pnm-critical)';

  return (
    <span
      title={`${label}: ${info.abs}`}
      style={{
        backgroundColor: 'var(--pnm-bg-canvas)',
        borderColor: 'var(--pnm-border-default)',
        color: 'var(--pnm-text-secondary)'
      }}
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] font-mono pnm-num whitespace-nowrap ${className}`}
    >
      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
      <Clock className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--pnm-text-muted)' }} />
      <span>{compact ? info.text : `${label}: ${info.text}`}</span>
      {!compact && timestamp && (
        <span style={{ color: 'var(--pnm-text-muted)' }}>({info.abs.split(' ')[1] || info.abs})</span>
      )}
    </span>
  );
};
