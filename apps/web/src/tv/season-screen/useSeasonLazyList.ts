import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';
import type { TvFocus } from '../useTvFocus';

/**
 * The two triggers of the lazy list (T63 §1), kept apart on purpose: the sentinel is installed
 * once the wall has a single entry, and the ring's trigger is a reaction to the ring's own position.
 *
 * Both call the *same* `loadMore`, which is the screen's one guard, so a page costs exactly one
 * request however the viewer asks for it.
 */

/**
 * The mouse/scroll trigger: the sentinel sits after the foot of the list, so "the viewer scrolled to
 * the end" is exactly "the sentinel entered the scrollport".
 *
 * jsdom has no `IntersectionObserver` — the ring's focus trigger and the tests' fake observer cover
 * it there. The observer is installed in an effect of the commit that first paints the wall, so a
 * browser has it long before a viewer can scroll; a *test* that fires its fake synchronously after
 * seeing the tiles must wait for the effect, not assume it (see `scrollToEnd` in the suite).
 */
export function useSeasonSentinel(input: {
  /** `true` once the wall has at least one entry to scroll past. */
  hasEntries: boolean;
  /** The page's scrollport (`.tv-home`): that is what the observer's root is measured in. */
  sectionRef: RefObject<HTMLElement>;
  sentinelRef: RefObject<HTMLDivElement>;
  loadMore: () => void;
}): void {
  const { hasEntries, sectionRef, sentinelRef, loadMore } = input;
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  useEffect(() => {
    if (!hasEntries) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const target = sentinelRef.current;
    if (target === null) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) loadMoreRef.current();
      },
      { root: sectionRef.current, rootMargin: '240px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasEntries, sectionRef, sentinelRef]);
}

/**
 * The remote's trigger: when the ring lands on the last tile, the cour has more to show and the
 * page is already being fetched — one request, because `loadMore` refuses while one is in flight.
 * The viewer never has to "scroll" to the end with a remote: walking there is the gesture.
 */
export function useSeasonRingLoad(input: {
  focused: TvFocus | null;
  /** How many posters the wall holds right now. */
  tileCount: number;
  loadMore: () => void;
}): void {
  const { focused, tileCount, loadMore } = input;
  const gridRow = TV_SEASON_STOP_ROWS.grid;
  const focusedRow = focused?.row ?? -1;
  const focusedIndex = focused?.index ?? -1;

  useEffect(() => {
    if (focusedRow !== gridRow || focusedIndex < 0) return;
    if (focusedIndex < tileCount - 1) return;
    loadMore();
  }, [focusedIndex, focusedRow, gridRow, loadMore, tileCount]);
}
