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

export type TvNavVariant = 'home' | 'detail' | 'logs' | 'default';

export interface TvLayoutConfig {
  layout: TvLayout;
  navVariant: TvNavVariant;
  showBottomPill: boolean;
  showSearchField: boolean;
  showNavBack: boolean;
}

export function getTvLayoutConfig(pathname: string, layout: TvLayout): TvLayoutConfig {
  const isLogs = pathname === '/logs';
  const isDetail = pathname.startsWith('/series/') || pathname.startsWith('/anilist/');
  const isHome = pathname === '/' || pathname === '/tv' || pathname === '/season';
  const navVariant: TvNavVariant = isLogs
    ? 'logs'
    : isDetail
      ? 'detail'
      : isHome
        ? 'home'
        : 'default';
  const mobile = layout === TV_LAYOUTS.mobile;

  return {
    layout,
    navVariant,
    showBottomPill: mobile && (isHome || isDetail || isLogs),
    showSearchField: !(mobile && isLogs),
    showNavBack: isLogs,
  };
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

export function isAppRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

export const TvLayoutProvider = TvLayoutContext.Provider;
