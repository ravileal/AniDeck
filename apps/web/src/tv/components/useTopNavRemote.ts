import { useCallback, useEffect } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MutableRefObject } from 'react';

export interface TopNavRemoteOptions {
  /** The bar's items, in painting order; the ring walks them by index. */
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  /** Focus item `index`, clamped to the painted items. */
  focusItem: (index: number) => void;
  /** Open the search field, caret inside, wherever the viewer is. */
  openSearch: () => void;
  /** Hand the ring back to the wall. */
  onBack: () => void;
  /** OK/Enter: activate the item that carries the ring, read from the focused element. */
  onActivate: (id: string) => void;
}

/**
 * The remote of the top bar, extracted from the component so the shape stays readable:
 *
 * - `←/→` walk the bar's items and stop at both ends (a bar is a line, not a ring);
 * - `↓` (and `Escape`) hand the ring back to the wall, through the stage counter the rail used, so
 *   the grid focuses the card it left from;
 * - `s` opens the search from anywhere and puts the caret in the field; it stays out of the way when
 *   the viewer is already typing.
 *
 * The way **in** is not listened for here: the grids hand the ring over with `stage.enterRail`
 * (`↑` on the first line of the library, `←` on the left edge everywhere else) and `TvTopNav`
 * answers `railToken`. One hand-over, one owner — the bar never guesses a key another screen
 * already interprets.
 *
 * The returned handler is the bar's `onKeyDown`.
 */
export function useTopNavRemote({
  itemRefs,
  focusItem,
  openSearch,
  onBack,
  onActivate,
}: TopNavRemoteOptions): (event: ReactKeyboardEvent<HTMLElement>) => void {
  /* `s`: the search from anywhere, the same key the rail answered. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 's' && event.key !== 'S') return;
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target !== null && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  return useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): void => {
      /* The field owns its own keys: whatever it already consumed is not the bar's to read. */
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const typing = target !== null && ['INPUT', 'TEXTAREA'].includes(target.tagName);

      if ((event.key === 'Escape' || event.key === 'ArrowDown') && !typing) {
        event.preventDefault();
        event.stopPropagation();
        onBack();
        return;
      }
      /*
       * OK is the bar's, and only the bar's (run anime-tracker-ui-v6, defect 3).
       *
       * The shelf installs its own `Enter` listener on `window` (the wall behind the bar), so a press
       * made with the ring in the bar used to reach it and open the card the ring had left — «o item
       * anterior» the operator saw activated. The item under the ring is read from the focused
       * element, never from the index of the previous stop, and the press is swallowed before it
       * bubbles out of the bar. The browser's own click (a pointer) still answers `onClick`.
       */
      if (event.key === 'Enter' && !typing) {
        const item = itemRefs.current.find((button) => button === document.activeElement);
        const id = item?.getAttribute('data-item-id') ?? null;
        if (id === null) return;
        event.preventDefault();
        event.stopPropagation();
        onActivate(id);
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const index = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      focusItem(index + (event.key === 'ArrowRight' ? 1 : -1));
    },
    [focusItem, itemRefs, onActivate, onBack],
  );
}
