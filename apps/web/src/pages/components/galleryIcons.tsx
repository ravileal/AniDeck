import type { ReactElement } from 'react';

/**
 * The two glyphs the gallery screen needs and `@ravileal/ui` does not ship (the kit's `ViewSwitcher`
 * carries its own layout icons, and `Button.leadingIcon` takes a node).
 *
 * They live here instead of inline in the screens so a card and a toolbar button draw the same
 * stroke width and size, and so `SeriesCard` / `LibraryPage` keep their JSX about layout. Both are
 * 16px and inherit `currentColor`, which is what the kit's `.ui-button` and `.ui-item-cover-action`
 * styles expect.
 */

export function PlusIcon(): ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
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
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-3.8-6.5 3.8v-16a1 1 0 0 1 1-1Z" />
    </svg>
  );
}
