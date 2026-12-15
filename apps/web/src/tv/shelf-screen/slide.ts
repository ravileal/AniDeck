/**
 * The row's slide: a card-per-press carousel has to *show* the card arriving, not teleport to it.
 *
 * `scrollBy({ behavior: 'smooth' })` runs on the browser's own clock (Chromium takes ~450 ms and the
 * duration is not settable), which is neither the 220–260 ms the design asked for nor the same on
 * every panel. The tween is therefore ours: `scrollLeft` is written once per frame over
 * `ROW_SLIDE_MS`, and a viewer with `prefers-reduced-motion: reduce` never enters this file at all
 * (`rowScrollPlan` answers `auto`, so the caller places the row in one assignment).
 */

/** How long one card's slide takes. Inside the 220–260 ms the design pinned. */
export const ROW_SLIDE_MS = 240;

/** Cubic ease-out: most of the distance in the first half, a soft landing at the card's margin. */
export function easeOutCubic(t: number): number {
  const clamped = Math.min(Math.max(t, 0), 1);
  return 1 - (1 - clamped) ** 3;
}

/**
 * Slide `row` sideways by `delta` pixels.
 *
 * One writer per row: a second press while a slide runs reads `scrollLeft` as it currently is, so
 * the new tween starts from the painted position instead of fighting the previous one.
 */
export function slideRow(row: HTMLElement, delta: number): void {
  if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') {
    row.scrollLeft += delta;
    return;
  }

  const from = row.scrollLeft;
  const to = from + delta;
  const start = performance.now();

  const step = (now: number): void => {
    const progress = (now - start) / ROW_SLIDE_MS;
    row.scrollLeft = from + (to - from) * easeOutCubic(progress);
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
