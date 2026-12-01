/**
 * The vertical list of the series screen: how far it has to move so the focused episode sits
 * **centred** in the band the viewer sees (T40 §3).
 *
 * It is one function because it is one rule, and it was two before: `clampScroll` landed flush on
 * the edge and then this corrected "only enough to be whole", so a stop near the border moved the
 * list and a stop in the middle did not, and the focused still never sat where the eye expects it.
 * The list travels with the ring, on every stop.
 */

/** One rectangle, in viewport coordinates — the two fields `getBoundingClientRect` gives us. */
export interface Band {
  top: number;
  bottom: number;
}

/** Breathing room the focused episode keeps from the top and the bottom of its band, in px. */
export const FOCUS_SCROLL_MARGIN = 20;

/** The season list: the one scroller of the series screen (`data-tv-shelf` in the markup). */
export const TV_SERIES_LIST_SELECTOR = '[data-tv-shelf]';

/**
 * The answer is a **delta for `scrollTop`**: negative scrolls the list up (the card was above the
 * centre), positive scrolls it down, and it is applied on every stop.
 *
 * `0` is only the answer when the card's centre *is* the band's centre, or when the list is already
 * at the end that direction needs (a first/last episode: the centre becomes the natural limit of the
 * scroller). The card is measured by its rect, so the ring's `scale(1.04)` is included.
 *
 * `viewportHeight` is the height of the panel (`innerHeight` on the fixed TV screen). It matters
 * because the list can be taller than the window it lives in — the screen is `position: fixed` with
 * `overflow: hidden`, so the part below the panel is clipped, not scrollable — and the centring has
 * to aim at the middle of what is visible, not of the list's own box.
 *
 * `scrollTop`/`maxScroll` keep the answer inside the scroller's own range. `margin` shrinks the band
 * at both ends; it cancels out of the centre and only decides the fallback for a band with no room.
 */
export function focusScrollDelta(
  card: Band,
  list: Band,
  options: {
    margin?: number;
    viewportHeight?: number;
    scrollTop?: number;
    maxScroll?: number;
  } = {},
): number {
  const margin = Math.max(0, options.margin ?? FOCUS_SCROLL_MARGIN);
  if (![card.top, card.bottom, list.top, list.bottom].every(Number.isFinite)) return 0;
  const centre = bandCentre(list, options.viewportHeight, margin);
  const delta = (card.top + card.bottom) / 2 - centre;
  return clampDelta(delta, options);
}

/**
 * The middle of the band the viewer really sees. A list shorter than its own two margins has no
 * band: centring on its box is still better than landing on its top edge.
 */
function bandCentre(list: Band, viewportHeight: number | undefined, margin: number): number {
  const visibleBottom =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight)
      ? Math.min(list.bottom, viewportHeight)
      : list.bottom;
  const topLimit = list.top + margin;
  const bottomLimit = visibleBottom - margin;
  return bottomLimit > topLimit ? (topLimit + bottomLimit) / 2 : (list.top + visibleBottom) / 2;
}

/**
 * Keeps the delta inside the scroller's own range: it cannot scroll past the top (`-scrollTop`) or
 * past the end (`maxScroll - scrollTop`). `0`, never `-0`: the caller compares the answer with
 * `!== 0`, and a negative zero would be a scroll of nothing on every stop.
 */
function clampDelta(delta: number, options: { scrollTop?: number; maxScroll?: number }): number {
  const current = options.scrollTop;
  const ceiling = options.maxScroll;
  let next = delta;
  if (typeof current === 'number' && Number.isFinite(current)) {
    if (next < -current) next = -current;
    if (typeof ceiling === 'number' && Number.isFinite(ceiling) && next > ceiling - current) {
      next = ceiling - current;
    }
  }
  return next === 0 ? 0 : next;
}
