import { useEffect } from 'react';
import { api } from '../api';

export function useInteractionGuard(
  key: string,
  active: boolean,
  scope: 'global' | 'olt' = 'global',
  oltId?: string | null
) {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const send = (flag: boolean) => {
      api
        .setInteractionState({
          key,
          active: flag,
          scope,
          oltId: oltId || null
        })
        .catch(() => {});
    };

    send(true);
    const timer = window.setInterval(() => {
      if (!cancelled) send(true);
    }, 12000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      send(false);
    };
  }, [key, active, scope, oltId]);
}
