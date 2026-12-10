/**
 * The band's pager: which half-watched show the wide card is showing.
 *
 * The viewer has five keys, and the band holds one entry at a time. ←/→ are the pager's own
 * question — «the next entry, wrapping» — while ↑/↓ leave the card (`useShelfMoves`). Keeping the
 * arithmetic here, as a value in and a value out, is what makes a four-entry band a unit test
 * instead of a television.
 */

/** The index the viewer stands on, floored into the list; `0` for a list that holds nothing. */
export function clampIndex(index: number, count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const last = Math.floor(count) - 1;
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.floor(index), 0), last);
}

/**
 * One press of the pager: the neighbour entry, wrapping at both ends.
 *
 * The index is clamped first because a show can finish while the viewer stands on it — the list
 * shrinks, the stored index does not, and pressing `>` must land on a real entry instead of
 * nowhere. A band with nothing in it (or a single entry) stays on `0`: wrapping one item is the
 * same item, and the screen must not tear the focus off the card to prove it.
 */
export function cycleIndex(index: number, count: number, direction: -1 | 1): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  const size = Math.floor(count);
  if (size <= 1) return 0;
  const from = clampIndex(index, size);
  return (from + direction + size) % size;
}
