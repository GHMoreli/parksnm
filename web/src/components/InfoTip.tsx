import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';
import { lookupTerm, type GlossaryEntry } from '../glossary';

interface InfoTipProps {
  term: string;
  entry?: GlossaryEntry;
  value?: unknown;
  children?: React.ReactNode;
  className?: string;
  showIcon?: boolean;
}

export const InfoTip: React.FC<InfoTipProps> = ({
  term,
  entry: customEntry,
  value,
  children,
  className = '',
  showIcon = true
}) => {
  const entry = customEntry || lookupTerm(term);
  const dynamicLine = entry.dynamic ? entry.dynamic(value) : null;
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const tipId = useId();

  const updatePos = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 310;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const above = rect.bottom + 210 > window.innerHeight && rect.top > 180;
    const top = above ? rect.top - 6 : rect.bottom + 6;
    setCoords({ top, left, above });
  };

  const handleOpen = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      updatePos();
      setOpen(true);
    }, 150);
  };

  const handleClose = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    setOpen(false);
  };

  useEffect(() => {
    const closeNow = () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      setOpen(false);
    };
    if (open) {
      window.addEventListener('mousedown', closeNow);
      window.addEventListener('scroll', closeNow, true);
      window.addEventListener('resize', closeNow);
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') closeNow();
      };
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('mousedown', closeNow);
        window.removeEventListener('scroll', closeNow, true);
        window.removeEventListener('resize', closeNow);
        window.removeEventListener('keydown', onKey);
      };
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <span
      ref={triggerRef}
      tabIndex={0}
      aria-describedby={open ? tipId : undefined}
      onMouseEnter={handleOpen}
      onMouseLeave={handleClose}
      onFocus={handleOpen}
      onBlur={handleClose}
      className={`inline-flex items-center gap-1 cursor-help focus:outline-none ${className}`}
    >
      {children}
      {showIcon && <HelpCircle className="w-3 h-3 text-zinc-500 hover:text-zinc-300 shrink-0" />}

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id={tipId}
            role="tooltip"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: coords.above ? 'translateY(-100%)' : 'none',
              zIndex: 120
            }}
            className="w-[310px] max-w-[92vw] pointer-events-none bg-[#09090b] border border-zinc-700 rounded-lg shadow-2xl p-2.5 text-left space-y-1.5 text-[11px] leading-snug font-sans"
          >
            <div className="font-semibold text-zinc-100">{entry.label}</div>
            <div className="text-zinc-300">{entry.short}</div>
            {entry.detail && <div className="text-[10px] text-zinc-400">{entry.detail}</div>}
            {dynamicLine && (
              <div className="px-2 py-1 rounded bg-black border border-zinc-800 text-[10px] font-mono text-emerald-300">
                {dynamicLine}
              </div>
            )}
            {(entry.normal || entry.attention) && (
              <div className="pt-1 border-t border-zinc-800/80 space-y-0.5 text-[10px]">
                {entry.normal && (
                  <div>
                    <span className="text-emerald-400 font-semibold">Normal: </span>
                    <span className="text-zinc-300">{entry.normal}</span>
                  </div>
                )}
                {entry.attention && (
                  <div>
                    <span className="text-amber-400 font-semibold">Atenção: </span>
                    <span className="text-zinc-300">{entry.attention}</span>
                  </div>
                )}
                {entry.action && (
                  <div>
                    <span className="text-sky-400 font-semibold">Ação: </span>
                    <span className="text-zinc-400">{entry.action}</span>
                  </div>
                )}
              </div>
            )}
          </div>,
          document.body
        )}
    </span>
  );
};
