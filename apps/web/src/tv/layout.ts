import { createContext, useContext, useEffect, useState } from 'react';

/** Layout modes for TV/web screens. */
export const TV_LAYOUTS = {
  /** Desktop/TV base layout (default). */
  desktop: 'desktop',
  /** Phone layout (single column, bottom pill, safe-area). */
  mobile: 'mobile',
} as const;

export type TvLayout = (typeof TV_LAYOUTS)[keyof typeof TV_LAYOUTS];

/** Breakpoints (px). Keep in sync with tv CSS @media rules. */
export const TV_BREAKPOINTS = {
  /** Mobile layout: <= 640px. */
  mobileMax: 640,
  /** Compact desktop/tablet adjustments already used by legacy screens. */
  compactMax: 900,
  /** Wide desktop adjustments already used by legacy screens. */
  wideMax: 1280,
} as const;

export function resolveTvLayout(width: number): TvLayout {
  return width <= TV_BREAKPOINTS.mobileMax ? TV_LAYOUTS.mobile : TV_LAYOUTS.desktop;
}

export function isMobileLayout(width: number): boolean {
  return resolveTvLayout(width) === TV_LAYOUTS.mobile;
}

const TvLayoutContext = createContext<TvLayout>(TV_LAYOUTS.desktop);

export function useTvLayout(): TvLayout {
  return useContext(TvLayoutContext);
}

export function useTvLayoutValue(): TvLayout {
  const [layout, setLayout] = useState<TvLayout>(() => {
    if (typeof window === 'undefined') return TV_LAYOUTS.desktop;
    return resolveTvLayout(window.innerWidth);
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChange = () => setLayout(resolveTvLayout(window.innerWidth));
    onChange();
    window.addEventListener('resize', onChange);
    return () => window.removeEventListener('resize', onChange);
  }, []);

  return layout;
}

export const TvLayoutProvider = TvLayoutContext.Provider;
