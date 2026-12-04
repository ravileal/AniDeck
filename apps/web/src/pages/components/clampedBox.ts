import type { CSSProperties } from 'react';

/**
 * The one text box the gallery clamps with: `lines` lines of the pinned `1.3` line-height, the rest
 * of the string cut with real reticências.
 *
 * It lives here rather than in a card because three surfaces now ask for the same box — the
 * library poster's title, the season card's romaji and its English line — and a rule copied into
 * three files is a rule that drifts the first time one of them is tuned. The caller only decides
 * how many lines it reserves and what size it sets; the geometry is this file's.
 *
 * The `minHeight` reservation is half the fix: a one-line title must occupy the box a two-line one
 * does, or the subtitle and the meta line of its neighbours in the same row start at another y. A
 * clamp alone would still let a short string shrink its own card.
 *
 * Both spellings of the clamp are set on purpose: `@ravileal/ui` ships only the prefixed one, and
 * an engine that reads the standard property must not be left unclamped.
 */
export const clampedBox = (lines: number, extra: CSSProperties = {}): CSSProperties => ({
  display: '-webkit-box',
  overflow: 'hidden',
  minHeight: `${String(lines * 1.3)}em`,
  lineHeight: 1.3,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: lines,
  lineClamp: lines,
  ...extra,
});
