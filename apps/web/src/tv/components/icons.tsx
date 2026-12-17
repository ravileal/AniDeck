import type { ReactElement } from 'react';

/**
 * The glyphs the TV screens need.
 *
 * They live here instead of inline in the screens so a card, a toolbar button and a row action draw
 * the same stroke width and size, and so the TV components keep their JSX about layout. All are
 * stroked with `currentColor`, which is what the kit's styles expect.
 */

const GLYPH_PROPS = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const;

/**
 * History: a clock with an arrow turning back on itself, the row's "torrents consultados". It only
 * appears when the chain actually swapped something, so it never invites a click into an empty past.
 */
export function HistoryIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
      <path d="M3 4v4h4" />
      <path d="M12 8v4.5l3 1.8" />
    </svg>
  );
}
