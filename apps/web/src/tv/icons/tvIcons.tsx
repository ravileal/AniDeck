import type { ReactElement } from 'react';

/** TV-specific glyphs (subset of the original pages/components/icons.tsx) */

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

/** History: clock with arrow turning back - used by TvRailSearch */
export function HistoryIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
      <path d="M3 4v4h4" />
      <path d="M12 8v4.5l3 1.8" />
    </svg>
  );
}

/** Download: arrow into a tray - used by previewParts */
export function DownloadIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M12 3v12" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4 18.5h16" />
    </svg>
  );
}

/** Eye: play badge - used by previewParts */
export function EyeIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** BookmarkPlus: shelf with plus - used by previewParts */
export function BookmarkPlusIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M6.5 3.5h11v17l-5.5-3.6-5.5 3.6Z" />
      <path d="M12 8v4M10 10h4" />
    </svg>
  );
}
