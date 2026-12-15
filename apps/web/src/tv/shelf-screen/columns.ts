/**
 * The line width of one shelf, read off the element the browser painted.
 *
 * The two layouts one function serves: a **carousel** is one line that scrolls sideways, so the ring
 * counts every card as the line; a **wall** is several lines, so the ring's ↑/↓ walks them by the
 * number of posters the first line holds. `columns` is the number the walk is expressed in
 * (`stops.ts`), and it is measured instead of hard-coded, so the same function follows the
 * stylesheet's breakpoints and needs no invalidation on a resize.
 *
 * The grouping reads `getBoundingClientRect().top`, not `offsetTop`: since the wall every card sits
 * inside its own positioned `.tv-tile-slot`, so **every** `offsetTop` is `0` and the wall would
 * measure as one long line (the television would refuse to descend into it). The rect is the truth;
 * the scale the ring paints on the focused card is the one thing to forgive, hence the tolerance.
 */

/** Half a line is not a line: the ring's own scale shifts a focused card by ~9px, and a real line
 * step is ~400px, so any tolerance under that decomposes the two without guessing a layout. */
const SAME_LINE_TOLERANCE = 24;

/** Every card of the first line while the browser has painted it. */
export function rowColumnsOf(cards: readonly HTMLElement[]): number {
  const first = cards[0];
  if (first === undefined) return 1;
  // No layout at all (jsdom, or a section painted a frame ago): a carousel is one line **by
  // definition**, so the honest answer is «all of them». ↑/↓ then crosses sections and ←/→ walks
  // the row — the same two verbs the painted row answers with.
  const painted = first.getBoundingClientRect().width;
  if (!Number.isFinite(painted) || painted <= 0) return Math.max(cards.length, 1);

  const top = first.getBoundingClientRect().top;
  let columns = 0;
  for (const card of cards) {
    if (Math.abs(card.getBoundingClientRect().top - top) <= SAME_LINE_TOLERANCE) columns += 1;
  }
  return Math.max(columns, 1);
}

/** The line width of the row element a section registered, or one when it is not painted yet. */
export function rowColumnsIn(row: HTMLElement | null): number {
  if (row === null) return 1;
  return rowColumnsOf(Array.from(row.querySelectorAll<HTMLElement>('[data-tv-card]')));
}
