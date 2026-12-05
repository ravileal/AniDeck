import type { ReactElement } from 'react';

/**
 * The glyphs the screens need and `@ravileal/ui` does not ship (the kit's `ViewSwitcher` carries its
 * own layout icons, and `Button.leadingIcon` takes a node).
 *
 * They live here instead of inline in the screens so a card, a toolbar button and a row action draw
 * the same stroke width and size, and so `SeriesCard` / `LibraryPage` / `RowIconActions` keep their
 * JSX about layout. All are stroked with `currentColor`, which is what the kit's `.ui-button` and
 * `.ui-item-cover-action` styles expect.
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

export function PlusIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS} width="16" height="16" viewBox="0 0 16 16">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

/**
 * The monitored marker: the same bookmark the card has always drawn, filled while the series is
 * monitored and outlined while it is not. It is an icon for a control, so the accessible state comes
 * from the button's `aria-pressed`, never from the fill.
 */
export function BookmarkIcon({ filled = false }: { filled?: boolean }): ReactElement {
  return (
    <svg
      {...GLYPH_PROPS}
      width="14"
      height="14"
      fill={filled ? 'currentColor' : 'none'}
      strokeWidth={1.7}
    >
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-3.8-6.5 3.8v-16a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

/** Edit: pencil, the row action that focuses the field the row carries. */
export function PencilIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M14.5 4.6a2.1 2.1 0 0 1 3 3L8 17.1l-4 1 1-4L14.5 4.6Z" />
      <path d="M12.6 6.5l3 3" />
    </svg>
  );
}

/** Remove: the trash can, in the danger colour of whatever button holds it. */
export function TrashIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M4 6.5h16" />
      <path d="M9.5 6.5V4h5v2.5" />
      <path d="M6.5 6.5l.8 13h9.4l.8-13" />
      <path d="M10 10.5v6M14 10.5v6" />
    </svg>
  );
}

/** Confirm: the second click of the inline delete. */
export function CheckIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M4.5 12.5l5 5L20 6.5" />
    </svg>
  );
}

/** Cancel: backs out of the inline delete confirmation. */
export function CloseIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** Download: the arrow into a tray. Row action for "baixar este episódio". */
export function DownloadIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M12 3v12" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4 18.5h16" />
    </svg>
  );
}

/** Jump the queue: an upward arrow over a bar — move this download to the front of the queue. */
export function QueueJumpIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M12 18V5" />
      <path d="M7 10l5-5 5 5" />
      <path d="M5 20.5h14" />
    </svg>
  );
}

/** Remove from the queue: a list with an × — drop this download from the client's queue. */
export function RemoveQueueIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M4 6h9M4 12h9M4 18h5" />
      <path d="M16 14.5l5 5M21 14.5l-5 5" />
    </svg>
  );
}

/** Follow / watchlist: the play badge the "baixar e acompanhar" option carries. */
export function EyeIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** "Apenas adicionar": a plus inside a shelf, the option that downloads and follows nothing. */
export function BookmarkPlusIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M6.5 3.5h11v17l-5.5-3.6-5.5 3.6Z" />
      <path d="M12 8v4M10 10h4" />
    </svg>
  );
}

/** Retry: the circular arrow, the row's "tentar novamente". */
export function RefreshIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M20 12a8 8 0 1 1-2.6-5.9" />
      <path d="M20 4v5h-5" />
    </svg>
  );
}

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

/** Cancel: the slashed circle, quieter than a trash can for a download that never finished. */
export function StopIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.2 8.2l7.6 7.6" />
    </svg>
  );
}

/** Clock: the airing countdown and the "lançamento futuro" tag. */
export function ClockIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

/** External page: the torrent's tracker page, opened in a new tab. */
export function LinkIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1-1" />
    </svg>
  );
}

/** Details: the "i" that opens the download/file modal from a status tag. */
export function InfoIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5" />
      <path d="M12 7.8v.4" />
    </svg>
  );
}

/**
 * The accordion chevron: points right while the group is closed and turns down when it opens, so
 * the icon states the same thing `aria-expanded` does.
 */
export function ChevronIcon({ open = false }: { open?: boolean }): ReactElement {
  return (
    <svg
      {...GLYPH_PROPS}
      width="12"
      height="12"
      style={{
        flex: '0 0 auto',
        transform: open ? 'rotate(90deg)' : 'none',
        transition: 'transform 0.15s ease',
      }}
    >
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}
