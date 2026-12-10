/**
 * The line width of one carousel row, read off the row the browser painted.
 *
 * Since the 10-foot carousel the shelf is **one line per section** that scrolls sideways, so the
 * ring's ↑/↓ has to leave the section and ←/→ has to walk the whole row. `columns` is still the
 * number the walk is expressed in (`stops.ts`), and it is still measured instead of hard-coded: a
 * row that wrapped at a narrow width counts only its first line, the same rule a wall follows.
 *
 * `offsetTop` and not `getBoundingClientRect().top`: the ring scales the focused card, and a rect
 * includes its transform. Layout offsets ignore it, so the count stays truthful under the ring.
 */

/** Every card of the row shares the first card's line while the browser has painted it. */
export function rowColumnsOf(cards: readonly HTMLElement[]): number {
  const first = cards[0];
  if (first === undefined) return 1;
  // No layout at all (jsdom, or a section painted a frame ago): a carousel is one line **by
  // definition**, so the honest answer is «all of them». ↑/↓ then crosses sections and ←/→ walks
  // the row — the same two verbs the painted row answers with.
  const painted = first.getBoundingClientRect().width;
  if (!Number.isFinite(painted) || painted <= 0) return Math.max(cards.length, 1);

  const top = first.offsetTop;
  let columns = 0;
  for (const card of cards) if (card.offsetTop === top) columns += 1;
  return Math.max(columns, 1);
}

/** The line width of the row element a section registered, or one when it is not painted yet. */
export function rowColumnsIn(row: HTMLElement | null): number {
  if (row === null) return 1;
  return rowColumnsOf(Array.from(row.querySelectorAll<HTMLElement>('[data-tv-card]')));
}
