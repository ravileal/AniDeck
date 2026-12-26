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

export function isMobileLayout(width: number): boolean {
  return width <= TV_BREAKPOINTS.mobileMax;
}
