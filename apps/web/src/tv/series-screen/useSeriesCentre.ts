import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import { focusScrollDelta, TV_SERIES_LIST_SELECTOR } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';

/**
 * Pointer origin and the centring pass of `/tv/series/:id` (T40 §3, spec 76).
 *
 * The pointer picks a stop without scrolling the list; only a keyboard/remote stop runs the centre
 * pass. `pointerFocus` names the last stop a pointer picked, and the pass recognises it the moment
 * the ring commits that stop. The ref survives repeated effects for the same stop (StrictMode, a
 * data refresh) and is replaced when another stop takes focus.
 */
export interface SeriesPointerOptions {
  focused: TvFocus | null;
  focusOn: (row: number, index: number) => void;
  subfocusRef: MutableRefObject<RowSubfocus | null>;
  activate: (focus: TvFocus, source?: 'key' | 'pointer') => void;
}

export interface SeriesPointer {
  pointerFocus: MutableRefObject<TvFocus | null>;
  focusByPointer: (focus: TvFocus) => void;
  activateByPointer: (focus: TvFocus) => void;
}

const sameStop = (a: TvFocus | null, b: TvFocus): boolean =>
  a?.row === b.row && a?.index === b.index;

export function useSeriesPointer(options: SeriesPointerOptions): SeriesPointer {
  const { focused, focusOn, subfocusRef, activate } = options;
  const pointerFocus = useRef<TvFocus | null>(null);

  const focusByPointer = useCallback(
    (focus: TvFocus): void => {
      if (!sameStop(focused, focus)) {
        subfocusRef.current?.clear();
        pointerFocus.current = focus;
      }
      focusOn(focus.row, focus.index);
    },
    [focusOn, focused, subfocusRef],
  );

  const activateByPointer = useCallback(
    (focus: TvFocus): void => {
      // A pointer is never "inside" a sub-control: it lands on the row, and on the row it activates
      // the row. The body click also leaves the corners, even when the row was already focused.
      subfocusRef.current?.clear();
      if (!sameStop(focused, focus)) pointerFocus.current = focus;
      focusOn(focus.row, focus.index);
      activate(focus, 'pointer');
    },
    [activate, focusOn, focused, subfocusRef],
  );

  return { pointerFocus, focusByPointer, activateByPointer };
}

/**
 * Keeps the focused episode **centred** in the season's band (T40 §3), but only when the focus
 * changed by keyboard/remote: a pointer focus/click moves the ring without scrolling the list
 * (spec 76).
 *
 * One pass, on every keyboard stop, aiming at the middle of what the viewer sees (`focusScrollDelta`);
 * at the first and last episode the centre becomes the scroller's limit. It measures what is really
 * painted (`getBoundingClientRect`, transform included), and it is synchronous on purpose: a
 * `requestAnimationFrame` never fires on a page the compositor is not driving (measured in headless
 * Chromium), and the ring's own pass is synchronous too.
 */
export function useSeriesCentre(
  pageRef: RefObject<HTMLElement>,
  focused: TvFocus | null,
  rowCount: number,
  pointerFocus: MutableRefObject<TvFocus | null>,
): void {
  const centreFocused = useCallback((): void => {
    const list = pageRef.current?.querySelector<HTMLElement>(TV_SERIES_LIST_SELECTOR);
    // `[data-tv-card]` and not any `data-focused`: the row's actions keep their own visible focus
    // (`data-download-focused`/`data-cancel-focused`), and measuring one would scroll by 40px of
    // nothing.
    const card = list?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    if (list == null || card == null) return;
    const delta = focusScrollDelta(card.getBoundingClientRect(), list.getBoundingClientRect(), {
      viewportHeight: window.innerHeight,
      scrollTop: list.scrollTop,
      maxScroll: list.scrollHeight - list.clientHeight,
    });
    if (delta !== 0) list.scrollTop += delta;
  }, [pageRef]);

  const lastRowCount = useRef<number | null>(null);
  useEffect(() => {
    if (focused === null) return;
    const pointer = pointerFocus.current;
    const fromPointer = pointer !== null && sameStop(pointer, focused);
    if (pointer !== null && !fromPointer) pointerFocus.current = null;
    // A row-count change is a data/layout event, not the pointer committing its stop: it re-centres
    // even while `pointerFocus` still names the focused stop (spec 76 P3.1).
    const rowsChanged = lastRowCount.current !== null && lastRowCount.current !== rowCount;
    lastRowCount.current = rowCount;
    // Synchronous on purpose: the ring's own pass is, and this must land in the same commit.
    // Pointer focus never auto-centres; keyboard/remote, row-count and layout/page-show passes do.
    if (!fromPointer || rowsChanged) centreFocused();
    // Two moments the browser moves the list without the ring asking: the panel being re-laid out,
    // and the document coming back from the player.
    window.addEventListener('resize', centreFocused);
    window.addEventListener('pageshow', centreFocused);
    return () => {
      window.removeEventListener('resize', centreFocused);
      window.removeEventListener('pageshow', centreFocused);
    };
  }, [centreFocused, focused, pointerFocus, rowCount]);
}
