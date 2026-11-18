import type { ReactElement, SVGProps } from 'react';

/**
 * The TV rail's glyphs (T51 §1). A remote has no pointer and a 1080p panel three metres away has no
 * room for a paragraph, so every rail item is a mark plus a word: the mark is what the collapsed
 * rail shows, the word is what the expanded rail adds.
 *
 * Each icon is a 24×24 stroke drawing inherited from `currentColor`, `aria-hidden` and not
 * focusable — the button's accessible name comes from its label, never from the picture.
 */

const GLYPH = {
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const satisfies SVGProps<SVGSVGElement>;

/** Biblioteca: the poster wall, four cells. */
export function LibraryIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.4" />
    </svg>
  );
}

/** Lançamentos: the cour's calendar with the day it is on. */
export function LaunchIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3.5V6M16 3.5V6" />
      <circle cx="12" cy="15" r="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The rail toggle: a chevron that points at the way the rail is about to move. */
export function RailChevronIcon({ expanded }: { expanded: boolean }): ReactElement {
  return (
    <svg
      {...GLYPH}
      width={18}
      height={18}
      style={{ transform: expanded ? 'none' : 'rotate(180deg)' }}
    >
      <path d="M14 6l-6 6 6 6" />
    </svg>
  );
}

/** The search mark, printed in the field's leading slot. */
export function SearchIcon(): ReactElement {
  return (
    <svg {...GLYPH} width={20} height={20}>
      <circle cx="10.5" cy="10.5" r="6.2" />
      <path d="M15.2 15.2l4.3 4.3" />
    </svg>
  );
}
