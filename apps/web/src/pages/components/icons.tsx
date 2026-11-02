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
