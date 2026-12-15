/**
 * The carousel's horizontal pass: where the row has to sit for the focused card to be whole.
 *
 * The vertical pass (`scroll.ts`) answers the same question on the page's own axis, but the row has
 * its own geometry — the 64px safe margin is the row's padding, and a card is «whole» when it sits
 * between the padding edges. Keeping the two axes in two files keeps each one's rules readable, and
 * both are pure: a rect and a band in, pixels out.
 */

/** The visible window of one carousel row, in viewport pixels. */
export interface RowBand {
  left: number;
  right: number;
}

/** A card's painted box, as far as the row cares about it. */
export interface RowRect {
  left: number;
  right: number;
}

/**
 * How far the row must slide so that `rect` sits *inside* `band`, by the same three cases the
 * vertical pass uses: a card wider than the window aligns its leading edge (the artwork's start is
 * the end worth keeping), a card cut on the left slides right by the overshoot, a card cut on the
 * right slides left by it. Anything already inside answers `0` — so a row that did not need to move
 * is not animated at all.
 *
 * Positive answers scroll the row forward (content moves left), which is the sign `scrollLeft`
 * and `scrollBy()` use.
 */
export function rowScrollDeltaFor(rect: RowRect, band: RowBand): number {
  const width = rect.right - rect.left;
  const available = band.right - band.left;
  if (!Number.isFinite(width) || !Number.isFinite(available) || available <= 0) return 0;
  if (width > available) return rect.left - band.left;
  if (rect.left < band.left) return rect.left - band.left;
  if (rect.right > band.right) return rect.right - band.right;
  return 0;
}

/** What one row move asks the browser for: how far, and whether it may animate there. */
export interface RowScrollPlan {
  delta: number;
  behavior: 'auto' | 'smooth';
}

/**
 * The move to run, or `null` when the card is already whole.
 *
 * `reducedMotion` is the viewer's own preference (`prefers-reduced-motion: reduce`): a television
 * that asked for no motion gets the card *placed*, never slid, while the slide is the row's default
 * (`slide.ts`). Returning `null` rather than a zero-delta plan is what keeps a row from starting an
 * animation that moves nothing.
 */
export function rowScrollPlan(
  rect: RowRect,
  band: RowBand,
  reducedMotion: boolean,
): RowScrollPlan | null {
  const delta = rowScrollDeltaFor(rect, band);
  if (delta === 0) return null;
  return { delta, behavior: reducedMotion ? 'auto' : 'smooth' };
}
