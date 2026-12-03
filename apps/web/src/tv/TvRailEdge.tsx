import { useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { isInRail, isTypingTarget } from './focus/dom';
import { useTvStage } from './tvStage';

/**
 * The rail's left edge on a screen that is not a grid: `/tv/series/:id` and `/tv/anilist/:id`.
 *
 * The shelf and the season state the same rule in their own capture-phase grammar (a `←` on the
 * leftmost column is the rail's, and the rail's `→` lands back on that line). Those two screens
 * have a ring row per line; the detail screens are built as *columns* — a column of actions, and a
 * left column of facts beside the season — so the rule is stated by the boxes that hold the left
 * column instead of by a row number: **a `←` pressed inside them is the rail's**.
 *
 * The way back needs no line: the ring never moved, so `→` on a rail item lands on the card the
 * ring still paints — and it focuses it, because the ring's own paint is a no-op when the stop did
 * not change and the browser's focus is still in the sidebar. Without that, reaching the rail would
 * be a one-way trip: the viewer would see the wall's ring and be unable to walk it.
 *
 * Renders nothing: it is a component instead of a hook so the shell states the rule once for both
 * of its screens, without a line of orchestration inside either page.
 */

/**
 * `true` while `pressed` has no card to its left in the same box: the first chip of a row is the
 * rail's, the second one walks back to the first — one chain of presses, no skipped chip.
 */
function atLeftEdge(pressed: Element, box: Element): boolean {
  const at = pressed.getBoundingClientRect();
  return [...box.querySelectorAll('[data-tv-card]')].every((node) => {
    const other = node.getBoundingClientRect();
    const left = other.right <= at.left + 1;
    const sameLine = other.top < at.bottom && other.bottom > at.top;
    return node === pressed || !left || !sameLine;
  });
}

/** The left column of each detail screen, as one selector: those presses are the rail's. */
export const TV_DETAIL_LEFT_COLUMN = [
  '[data-tv-series] .tv-series-back',
  '[data-tv-series] .tv-series-chips',
  '[data-tv-series] [data-tv-removal-surface]',
  '.tv-preview-actions',
].join(', ');

export function TvRailEdge({
  from = TV_DETAIL_LEFT_COLUMN,
}: { from?: string } = {}): ReactElement | null {
  const { enterRail, hasRail, gridIntent, gridToken } = useTvStage();
  /** Read through a ref: a new selector must not re-attach the listener under a live press. */
  const fromRef = useRef(from);
  fromRef.current = from;
  const answered = useRef(0);

  useEffect(() => {
    if (!hasRail) return undefined;
    const listener = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowLeft' || event.defaultPrevented) return;
      if (isTypingTarget(event.target) || isInRail(event.target)) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const column = target.closest(fromRef.current);
      if (column === null || !atLeftEdge(target, column)) return;
      event.preventDefault();
      event.stopPropagation();
      enterRail(0);
    };
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, [enterRail, hasRail]);

  useEffect(() => {
    if (gridToken === answered.current) return;
    answered.current = gridToken;
    if (gridToken === 0 || gridIntent !== 'rail') return;
    document
      .querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
      ?.focus({ preventScroll: true });
  }, [gridIntent, gridToken]);

  return null;
}
