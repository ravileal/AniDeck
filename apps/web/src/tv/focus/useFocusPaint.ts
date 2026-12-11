import { useEffect, useRef, useState } from 'react';
import type { TvFocus, TvLayout, TvRowAxis } from './types';
import { TV_SHELF_SELECTOR } from './constants';
import { TV_DIALOG_ATTRIBUTE } from './tvDialog';
import { useTvStage } from '../tvStage';
import { isTypingTarget } from './dom';
import { horizontalPadding, scrollToCard } from './scroll';
import type { FocusableCard } from './useCardRegistry';

/**
 * The ring's effect on the screen: the DOM focus follows the stop, and the shelf follows the card.
 * Two things can disagree otherwise, both measured on a television: the accent border
 * (`data-focused`) pointing at one card while `document.activeElement` sits on another, and a
 * focused card half outside the track after the panel's geometry changed.
 */

/**
 * How long the ring keeps re-asserting that its card has the browser's focus, and how often.
 *
 * A history navigation re-applies the browser's own idea of the focus after the document is up —
 * measured late enough that a couple of frames were not enough. Two seconds of checks at 200 ms,
 * plus a re-assert on `pageshow`/`focus`, covers the restore and costs nothing on a normal move.
 */
const FOCUS_HOLD_MS = 200;
const FOCUS_HOLD_ATTEMPTS = 10;

/** `true` while a dialog owns the focus: the ring must never pull it back to the card (T87). */
const focusInDialog = (): boolean =>
  document.activeElement?.closest(`[${TV_DIALOG_ATTRIBUTE}]`) != null;

/**
 * `true` when the focus is somewhere the ring must not steal it from (a field, a dialog).
 *
 * The navigation is deliberately **not** here: this effect only runs while the grid owns the ring
 * (`ringOwner === 'grid'`), so a bar item holding the focus at that moment is a stale restore (a
 * history navigation, a route change) and the ring must take it back (run anime-tracker-ui-v8,
 * defeito 3). While the bar legitimately owns the ring the effect has already returned.
 *
 * The `ringOwner === 'grid'` guard is therefore what keeps this safe: it is the only thing standing
 * between this and the old "the ring pulls the focus straight back out of the sidebar" dead end
 * (the reason `isInRail` was here before). If that guard ever moves, restore the rail clause with
 * it — never one without the other.
 */
const focusOffLimits = (): boolean => focusInDialog() || isTypingTarget(document.activeElement);

export interface FocusPaintOptions {
  enabled: boolean;
  focused: TvFocus | null;
  /** The shape of the shelves, so a shelf that appeared above the stop re-paints the same card. */
  rowsKey: string;
  layout: TvLayout;
  axes: readonly TvRowAxis[] | undefined;
  /** The painted element at a stop, from the card registry. */
  cardAt: (row: number, index: number) => FocusableCard | undefined;
}
/** `true` when the columns layout must leave the vertical scroll to the screen (T40 §3). */
/** The columns layout must leave the vertical scroll to the screen (T40 §3). */
type ShelfView = { layout: TvLayout; axes: readonly TvRowAxis[]; row: number };
const isVerticalShelf = ({ layout, axes, row }: ShelfView): boolean =>
  layout === 'columns' && (axes[row] ?? 'vertical') === 'vertical';

export function useFocusPaint(options: FocusPaintOptions): void {
  const { enabled, focused, rowsKey, layout, axes, cardAt } = options;
  /**
   * The ring owns the browser's focus only while it is the **grid's**: with the top bar (or the
   * search field) owning it, the screen paints nothing and must not pull the focus out of the
   * navigation. This is what makes a history return deterministic: the browser restores the bar
   * item's focus, the bar's claim moves `ringOwner` to `grid`, and this effect — re-run by that
   * change — gives the focus back to the card the ring kept (run anime-tracker-ui-v8, defeito 3).
   */
  const { ringOwner } = useTvStage();
  /**
   * A viewport change re-runs the paint/scroll pass. The panel of a TV never resizes, but the same
   * screen is opened in a browser window and on a rotated phone, and the shelf's geometry (48px of
   * safe margin, how many cards fit) changes with it: without a re-clamp the card that was focused
   * stays half outside the new track — measured at 390px wide, the ring had a card clipped by 24px
   * because the old offset was still applied after the margin shrank.
   */
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const onResize = (): void => setLayoutTick((value) => value + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [enabled]);
  // Read through refs for the same reason `useRingState` does: the effect's identity must not change
  // with an inline `axes` array, or every render would re-focus and re-scroll the shelf.
  const layoutRef = useRef<TvLayout>(layout);
  layoutRef.current = layout;
  const axesRef = useRef<readonly TvRowAxis[]>(axes ?? []);
  axesRef.current = axes ?? [];

  /**
   * Paint and scroll. `rowsKey` is a dependency on purpose: a shelf that appears above the current
   * one shifts every card down a row, and re-running the effect whenever the shelves change keeps
   * `document.activeElement` and the accent border on the same card.
   */
  useEffect(() => {
    if (!enabled || focused === null || focusInDialog()) return;
    if (ringOwner !== 'grid') return;
    const card = cardAt(focused.row, focused.index);
    if (card === undefined) return;

    card.focus({ preventScroll: true });

    /**
     * Hold the focus, for a moment. A history navigation (the TV coming back from the player, or
     * the browser's own back) restores *its* idea of the focus after the document is up, and that
     * idea is the old one — the ring then paints `data-focused` on a card while `activeElement` is
     * `body`. Measured exactly that way: the card said `4:1` and the document said `BODY`, so the
     * ring's state was right and the visible focus was nowhere. Re-asserting it for a couple of
     * seconds, and again whenever the page is shown or the window takes focus back, keeps the accent
     * border and the browser's focus on the same card — which is what `:focus-visible` and any
     * assistive device read.
     */
    let attempt = 0;
    let timer = 0;
    const hold = (): void => {
      if (document.activeElement !== (card as unknown as Element)) {
        if (focusOffLimits()) return;
        card.focus({ preventScroll: true });
      }
      attempt += 1;
      if (attempt < FOCUS_HOLD_ATTEMPTS) timer = window.setTimeout(hold, FOCUS_HOLD_MS);
    };
    hold();

    // The two moments the browser restores its own focus: the page coming back from a history
    // navigation (`pageshow`) and the window regaining focus.
    window.addEventListener('pageshow', hold);
    window.addEventListener('focus', hold);

    const shelf = card.closest(TV_SHELF_SELECTOR) as
      | (Element & {
          scrollLeft: number;
          scrollTop: number;
          clientWidth: number;
          clientHeight: number;
          scrollWidth: number;
          scrollHeight: number;
        })
      | null;
    const cleanup = (): void => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', hold);
      window.removeEventListener('focus', hold);
    };
    if (shelf === null) return cleanup;

    /**
     * Which scroll this card needs. The columns layout stacks the episodes, and its vertical list is
     * scrolled by the *screen* (`focusScrollDelta`, which centres the stop); the ring deliberately
     * does not clamp it too (T40 §3) — two passes fought, and the loser was the centring.
     */
    const vertical = isVerticalShelf({
      layout: layoutRef.current,
      axes: axesRef.current,
      row: focused.row,
    });
    if (vertical) return cleanup;
    const box = card as unknown as { offsetLeft?: number; offsetWidth?: number };
    const next = scrollToCard({
      current: shelf.scrollLeft,
      itemStart: typeof box.offsetLeft === 'number' ? box.offsetLeft : card.offsetLeft,
      itemSize: typeof box.offsetWidth === 'number' ? box.offsetWidth : card.offsetWidth,
      viewport: shelf.clientWidth,
      maxScroll: shelf.scrollWidth - shelf.clientWidth,
      inset: horizontalPadding(shelf),
    });
    if (next !== shelf.scrollLeft) shelf.scrollLeft = next;
    return cleanup;
  }, [enabled, focused, rowsKey, layoutTick, cardAt, ringOwner]);
}
