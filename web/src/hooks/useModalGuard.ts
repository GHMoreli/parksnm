import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

const modalStack: string[] = [];
const dirtyModalIds = new Set<string>();
const dirtyListeners = new Set<() => void>();
let nextModalSeq = 1;

function notifyDirtyListeners() {
  for (const listener of dirtyListeners) {
    try {
      listener();
    } catch {}
  }
}

export interface UseModalGuardOptions {
  open: boolean;
  isDirty?: boolean;
  busy?: boolean;
  canClose?: boolean;
  onClose: () => void;
}

export interface UseModalGuardResult {
  confirmDiscardOpen: boolean;
  requestClose: () => void;
  cancelDiscard: () => void;
  confirmDiscard: () => void;
  backdropProps: {
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
    onClick: (e: React.MouseEvent<HTMLElement>) => void;
  };
  contentProps: {
    onClick: (e: React.MouseEvent<HTMLElement>) => void;
  };
}

export function useModalGuard({
  open,
  isDirty = false,
  busy = false,
  canClose = true,
  onClose
}: UseModalGuardOptions): UseModalGuardResult {
  const modalIdRef = useRef<string>('');
  if (!modalIdRef.current) {
    modalIdRef.current = `pnm-modal-${nextModalSeq++}`;
  }
  const modalId = modalIdRef.current;

  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const backdropMouseDownRef = useRef(false);

  const isDirtyRef = useRef(isDirty);
  const busyRef = useRef(busy);
  const canCloseRef = useRef(canClose);
  const onCloseRef = useRef(onClose);
  const confirmDiscardRef = useRef(confirmDiscardOpen);

  isDirtyRef.current = isDirty;
  busyRef.current = busy;
  canCloseRef.current = canClose;
  onCloseRef.current = onClose;
  confirmDiscardRef.current = confirmDiscardOpen;

  // LIFO stack registration
  useEffect(() => {
    if (!open) {
      setConfirmDiscardOpen(false);
      backdropMouseDownRef.current = false;
      return;
    }
    const existingIdx = modalStack.indexOf(modalId);
    if (existingIdx !== -1) modalStack.splice(existingIdx, 1);
    modalStack.push(modalId);

    return () => {
      const idx = modalStack.indexOf(modalId);
      if (idx !== -1) modalStack.splice(idx, 1);
      if (dirtyModalIds.delete(modalId)) {
        notifyDirtyListeners();
      }
      setConfirmDiscardOpen(false);
      backdropMouseDownRef.current = false;
    };
  }, [open, modalId]);

  // Dirty tracking synchronized with beforeunload guard
  useEffect(() => {
    const activeDirty = Boolean(open && isDirty);
    const had = dirtyModalIds.has(modalId);
    if (activeDirty && !had) {
      dirtyModalIds.add(modalId);
      notifyDirtyListeners();
    } else if (!activeDirty && had) {
      dirtyModalIds.delete(modalId);
      notifyDirtyListeners();
    }
    if (!activeDirty) {
      setConfirmDiscardOpen(false);
    }
  }, [open, isDirty, modalId]);

  const requestClose = useCallback(() => {
    if (!canCloseRef.current || busyRef.current) return;
    if (!isDirtyRef.current) {
      onCloseRef.current();
      return;
    }
    setConfirmDiscardOpen(true);
  }, []);

  const cancelDiscard = useCallback(() => {
    setConfirmDiscardOpen(false);
  }, []);

  const confirmDiscard = useCallback(() => {
    setConfirmDiscardOpen(false);
    onCloseRef.current();
  }, []);

  // Top-most modal Escape key handler (LIFO)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (modalStack[modalStack.length - 1] !== modalId) return;

      e.preventDefault();
      e.stopPropagation();

      if (!canCloseRef.current || busyRef.current) return;
      if (confirmDiscardRef.current) {
        setConfirmDiscardOpen(false);
        return;
      }
      if (!isDirtyRef.current) {
        onCloseRef.current();
      } else {
        setConfirmDiscardOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, modalId]);

  const backdropProps = {
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      backdropMouseDownRef.current = e.target === e.currentTarget;
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const startedOutside = backdropMouseDownRef.current;
      backdropMouseDownRef.current = false;
      if (e.target === e.currentTarget && startedOutside) {
        requestClose();
      }
    }
  };

  const contentProps = {
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation();
    }
  };

  return {
    confirmDiscardOpen,
    requestClose,
    cancelDiscard,
    confirmDiscard,
    backdropProps,
    contentProps
  };
}

export function useBeforeUnloadGuard(extraDirty = false) {
  const [, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    dirtyListeners.add(bump);
    return () => {
      dirtyListeners.delete(bump);
    };
  }, []);

  const hasAnyDirty = Boolean(extraDirty || dirtyModalIds.size > 0);

  useEffect(() => {
    if (!hasAnyDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasAnyDirty]);
}
