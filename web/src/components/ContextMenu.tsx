import React, { useEffect } from 'react';

export interface ContextMenuItem {
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  divider?: boolean;
  onClick: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x, window.innerWidth - 236));
  const top = Math.max(8, Math.min(y, window.innerHeight - items.length * 36 - 16));

  return (
    <div
      style={{
        left,
        top,
        backgroundColor: 'var(--pnm-bg-surface)',
        borderColor: 'var(--pnm-border-strong)'
      }}
      onClick={(e) => e.stopPropagation()}
      className="pnm-toast-enter fixed z-50 w-56 max-h-[calc(100vh-16px)] overflow-y-auto border rounded-lg shadow-2xl py-1 text-xs"
    >
      {items.map((item, idx) => (
        <React.Fragment key={idx}>
          {item.divider && <div className="my-1 border-t" style={{ borderColor: 'var(--pnm-border-default)' }} />}
          <button
            type="button"
            onClick={() => {
              item.onClick();
              onClose();
            }}
            style={item.danger ? { color: 'var(--pnm-critical)' } : { color: 'var(--pnm-text-primary)' }}
            className={`pnm-row-interactive w-full px-3 py-1.5 text-left flex items-center gap-2 transition ${
              item.danger ? 'hover:bg-[var(--pnm-critical-soft)]' : ''
            }`}
          >
            {item.icon && <span className="shrink-0" style={{ color: 'var(--pnm-text-secondary)' }}>{item.icon}</span>}
            <span className="truncate">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
