import React from 'react';
import { AlertTriangle } from 'lucide-react';

interface DirtyBadgeProps {
  show: boolean;
  label?: string;
}

export const DirtyBadge: React.FC<DirtyBadgeProps> = ({ show, label = 'Alterações pendentes' }) => {
  if (!show) return null;
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-amber-500/45 bg-amber-950/35 text-[10px] font-medium text-amber-200 shrink-0">
      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
      <span>{label}</span>
    </span>
  );
};

interface ModalDiscardGuardBarProps {
  open: boolean;
  message?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ModalDiscardGuardBar: React.FC<ModalDiscardGuardBarProps> = ({
  open,
  message = 'Há alterações pendentes não salvas. Deseja descartar e fechar?',
  onCancel,
  onConfirm
}) => {
  if (!open) return null;
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      className="px-3 py-2 rounded-lg border border-amber-500/50 bg-amber-950/35 flex flex-wrap items-center justify-between gap-2 text-xs"
    >
      <div className="flex items-center gap-2 text-amber-200 min-w-0">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
        <span>{message}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-medium text-zinc-100 transition"
        >
          Continuar editando
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/45 text-[11px] font-semibold text-rose-200 transition"
        >
          Descartar e fechar
        </button>
      </div>
    </div>
  );
};
