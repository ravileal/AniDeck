import type { TvFocus } from './types';

/**
 * Which stops still exist.
 *
 * The shelves are live — the queue row appears when a download starts and vanishes when it ends, a
 * season shrinks when an episode is removed — so both the stop the caller brought back from the
 * player and the stop the ring is on can point past the end of a row. These two rules keep the ring
 * on something paintbeable: the caller's stop if it exists, and otherwise the nearest live stop below
 * it. They are values, not effects, so the hook only decides *when* to apply them.
 */

/** `initial` as a stop that exists right now, or `null` when it points nowhere (a shelf shrank). */
export function liveInitialOf(rows: readonly number[], initial: TvFocus | null): TvFocus | null {
  if (initial === null) return null;
  const count = rows[initial.row] ?? 0;
  const inside =
    Number.isInteger(initial.index) &&
    initial.row >= 0 &&
    initial.index >= 0 &&
    initial.index < count;
  return inside ? initial : null;
}

/**
 * The focused stop when it is still live, or else the nearest live stop at or above its row.
 *
 * A focus that points past the end of a shelf (or at a shelf that is gone) leaves the ring with no
 * card to paint and the keys with nothing to own, so it is pulled back instead: the same column
 * clamped to what the row that still has cards actually holds.
 */
export function nearestLiveStop(rows: readonly number[], focused: TvFocus): TvFocus | null {
  const count = rows[focused.row] ?? 0;
  if (count > 0 && focused.index < count) return focused;

  const start = Math.min(focused.row, rows.length - 1);
  for (let row = start; row >= 0; row -= 1) {
    const rowCount = rows[row] ?? 0;
    if (rowCount > 0) return { row, index: Math.min(focused.index, rowCount - 1) };
  }
  return null;
}
