import type { ReactElement } from 'react';

/**
 * The rail's glyphs, one per section (T48). They live apart from the rail because they are pure
 * paint: the rail decides which item is current, this file decides what each item looks like while
 * collapsed — the state where the glyph is the *only* thing the rail shows.
 */

const GLYPH_PROPS = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const;

/** The four corners a poster grid is built from. */
const POSTER_CELLS = [
  [3.5, 3.5],
  [13.5, 3.5],
  [3.5, 13.5],
  [13.5, 13.5],
] as const;

/** Biblioteca: the poster grid, four cells. */
export function LibraryIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      {POSTER_CELLS.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="7" height="7" rx="1.4" />
      ))}
    </svg>
  );
}

/** Temporada: a calendar with the current day marked. */
export function SeasonIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3.5V6M16 3.5V6" />
      <circle cx="12" cy="15" r="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Fila: the download tray, the same verb the queue screen owns. */
export function QueueIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M12 3.5v10" />
      <path d="M8 10l4 4 4-4" />
      <path d="M4 16.5v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

/** Regras: three sliders, the scoring weights the rules screen edits. */
export function RulesIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="8" cy="17" r="2.2" />
    </svg>
  );
}

/** The collapse/expand chevron: points right to expand, left to collapse. */
export function ToggleIcon({ expanded }: { expanded: boolean }): ReactElement {
  return (
    <svg
      {...GLYPH_PROPS}
      width="14"
      height="14"
      style={{ transform: expanded ? 'none' : 'rotate(180deg)' }}
    >
      <path d="M14 6l-6 6 6 6" />
    </svg>
  );
}

/** The brand mark that survives the collapse: two letters, no wordmark to clip. */
export function BrandMark(): ReactElement {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 32,
        height: 32,
        flexShrink: 0,
        borderRadius: 9,
        background: 'var(--ui-surface-2)',
        color: 'var(--ui-accent)',
        fontSize: 12,
        fontWeight: 800,
        letterSpacing: 0.4,
      }}
    >
      AT
    </span>
  );
}
