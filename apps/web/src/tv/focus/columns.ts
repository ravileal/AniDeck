import type { TvArrowKey, TvFocus, TvRowAxis } from './types';
import { axisForKey } from './keys';
import { stepForKey, stepInRow } from './geometry';

/**
 * The two-column walk (T37/F5, `/tv/series/:id`).
 *
 * Every row is a column with its own axis. A press along the column's own axis walks it; a press
 * *across* it changes column. That is the whole remote grammar of the screen:
 *
 * - on the episode list (vertical): ↑/↓ walk the season, ← jumps to the chips, → has nowhere to go;
 * - on the chips (horizontal): ←/→ walk the three situations and the subtitle toggle, → leaves to
 *   the episode list;
 * - the columns are clamped, never wrapped: a wrapped column switch would jump from the chip on the
 *   left to nothing on the right and lose the episode the viewer was on.
 *
 * A vertical column *clamps* at its ends instead of wrapping (unlike a horizontal ring): the last
 * episode is the end of the list, and pressing ↓ there must not teleport to the top of a season the
 * viewer is halfway through. `null` means "our key, nothing to do": the caller swallows it and the
 * screen stays exactly as it was.
 */
export function moveInColumns(
  state: TvFocus,
  key: TvArrowKey,
  rows: readonly number[],
  axes: readonly TvRowAxis[] = [],
  remembered: ReadonlyMap<number, number> = new Map(),
): TvFocus | null {
  const count = rows[state.row] ?? 0;
  if (count <= 0) return null;

  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  const axis = axes[state.row] ?? 'vertical';
  const step = stepForKey(key);
  if (keyAxis !== axis) return switchColumn(state, step, rows, remembered);

  const walked = stepInRow(state, step, count);
  if (walked !== null) return walked;
  /*
   * Walked off the end of the column. Only a horizontal column hands over to its neighbour: the
   * chips row sits to the left of the episodes, so → from the last chip *is* how the viewer gets
   * back to the list. A vertical list clamps instead — the last episode is the end of the season,
   * and ↓ there must not teleport anywhere.
   */
  return axis === 'horizontal' ? switchColumn(state, step, rows, remembered) : null;
}

/** The neighbouring column, at the depth the viewer left it.
 *
 * `remembered` is the index each column was last on (`useTvFocus` keeps it): a trip from E03 to a
 * chip and back returns to E03, not to whatever happened to share its depth. A column never visited
 * falls back to the same depth, clamped to what it holds; `null` when there is no column in that
 * direction, which the caller treats as "swallow the key, stay put".
 */
function switchColumn(
  state: TvFocus,
  direction: -1 | 1,
  rows: readonly number[],
  remembered: ReadonlyMap<number, number>,
): TvFocus | null {
  const targetRow = state.row + direction;
  if (targetRow < 0 || targetRow >= rows.length) return null;
  const targetCount = rows[targetRow] ?? 0;
  if (targetCount <= 0) return null;

  const clamped = Math.min(Math.max(state.index, 0), targetCount - 1);
  const kept = remembered.get(targetRow);
  const index = kept !== undefined && kept >= 0 && kept < targetCount ? kept : clamped;
  return { row: targetRow, index };
}
