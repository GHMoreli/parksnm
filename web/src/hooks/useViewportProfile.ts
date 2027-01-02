import { useEffect, useState } from 'react';

export interface ViewportProfile {
  width: number;
  height: number;
  isCompactHeight: boolean;
  isHalfOrNarrow: boolean;
  isPortraitNarrow: boolean;
}

function measureViewport(): ViewportProfile {
  if (typeof window === 'undefined') {
    return {
      width: 1920,
      height: 1080,
      isCompactHeight: false,
      isHalfOrNarrow: false,
      isPortraitNarrow: false
    };
  }
  const width = window.innerWidth || 1920;
  const height = window.innerHeight || 1080;
  return {
    width,
    height,
    isCompactHeight: height <= 620,
    isHalfOrNarrow: width <= 1120,
    isPortraitNarrow: width <= 720
  };
}

function syncViewportAttrs(profile: ViewportProfile) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-viewport-compact-h', profile.isCompactHeight ? '1' : '0');
  root.setAttribute('data-viewport-half', profile.isHalfOrNarrow ? '1' : '0');
  root.setAttribute('data-viewport-narrow', profile.isPortraitNarrow ? '1' : '0');
}

export function useViewportProfile(): ViewportProfile {
  const [profile, setProfile] = useState<ViewportProfile>(() => {
    const initial = measureViewport();
    syncViewportAttrs(initial);
    return initial;
  });

  useEffect(() => {
    let rafId = 0;
    const handleResize = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const next = measureViewport();
        syncViewportAttrs(next);
        setProfile((prev) => {
          if (
            prev.width === next.width &&
            prev.height === next.height &&
            prev.isCompactHeight === next.isCompactHeight &&
            prev.isHalfOrNarrow === next.isHalfOrNarrow &&
            prev.isPortraitNarrow === next.isPortraitNarrow
          ) {
            return prev;
          }
          return next;
        });
      });
    };
    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  return profile;
}
