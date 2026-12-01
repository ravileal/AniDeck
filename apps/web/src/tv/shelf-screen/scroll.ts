/**
 * The scroll pass: which delta puts the focused card inside the band the page offers.
 *
 * Scrolling is the page's own job, because neither the browser nor `scrollIntoView` knows about the
 * page's top padding: an element whose `rect.top` is 0 is "visible" to them and completely hidden
 * under it. So the page measures with `getBoundingClientRect()` — the only frame that means the same
 * thing for the first card of the page and the eighth of a grid — and scrolls by the exact delta.
 * `offsetTop` is never used: it is measured from the `offsetParent`, which is `.tv-tile` inside
 * `.tv-home-grid` — the number would be the card's place inside its own row.
 */

/**
 * The breathing room left between a card and the edge it is scrolled against: the ring is a 4px
 * border drawn *outside* the card's box in spirit, and a card landing exactly on the scrollport
 * edge reads as cut even when the geometry says it is not.
 */
export const CARD_MARGIN = 8;

/** The vertical window a card has to fit into, in viewport pixels (`top < bottom`). */
export interface ScrollBand {
  top: number;
  bottom: number;
}

/**
 * How far the scrollport must move so that `rect` sits *inside* `band`.
 *
 * Scrolling by `d` moves every rect by `-d`, so the answer is a subtraction, not a composition of
 * `offsetTop`s. Three cases, and the order matters:
 * 1. **taller than the band** — the top is the end worth keeping; the card's title is what the
 *    viewer is looking for and its feet can run off the bottom;
 * 2. **above the band** (the reported bug: `rect.top` was >= 0 but negative *inside* the sticky
 *    bar) — scroll up by exactly the overshoot;
 * 3. **below the band** — scroll down by exactly the overshoot.
 * Anything already inside answers `0`, so a card that did not move is not scrolled to.
 */
export function scrollDeltaFor(rect: { top: number; bottom: number }, band: ScrollBand): number {
  const height = rect.bottom - rect.top;
  const available = band.bottom - band.top;
  if (!Number.isFinite(height) || !Number.isFinite(available) || available <= 0) return 0;
  if (height > available) return rect.top - band.top;
  if (rect.top < band.top) return rect.top - band.top;
  if (rect.bottom > band.bottom) return rect.bottom - band.bottom;
  return 0;
}

const px = (value: string): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * The band a scrollport actually offers, in viewport pixels: its own visible height, minus the
 * padding it paints. Since T51 there is no sticky bar above the wall, so the top inset is the page's
 * own padding plus the ring's breathing room.
 */
export function bandOf(scroller: HTMLElement): ScrollBand {
  const rect = scroller.getBoundingClientRect();
  const view = typeof window === 'undefined' ? 0 : window.innerHeight;
  const top = Math.max(rect.top, 0);
  const bottom = view > 0 ? Math.min(rect.bottom, view) : rect.bottom;
  const style = getComputedStyle(scroller);
  const insetTop = top + px(style.paddingTop);
  const insetBottom = bottom - px(style.paddingBottom);

  const low = insetTop + CARD_MARGIN;
  return { top: low, bottom: Math.max(insetBottom - CARD_MARGIN, low + 1) };
}
