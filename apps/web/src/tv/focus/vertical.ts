import type { TvFocus } from './types';
import { columnOf, lineOf, normaliseColumns } from './geometry';

/**
 * The vertical walk: ↑/↓ between lines and shelves.
 *
 * Two moves wear the same key, in this order: first the line inside the current shelf (a shelf wider
 * than the screen wraps into several lines at the measured width), then — only at the top/bottom
 * line — the neighbouring shelf. The target stop keeps the column you were on and clamps to the
 * shorter shelf, so a vertical walk never teleports to a different column and never leaves the grid:
 * ↑ on the first line of the first shelf answers `null`, which the caller treats as "swallow the
 * key, stay put".
 *
 * It lives beside `geometry` rather than inside it because it reads more than one row: the shelf
 * walk needs the whole `rows` shape, while the line arithmetic only ever sees one line.
 */
export function moveVertically(
  state: TvFocus,
  key: 'ArrowUp' | 'ArrowDown',
  rows: readonly number[],
  columns: number,
): TvFocus | null {
  if (rows.length === 0) return null;
  const currentCount = rows[state.row] ?? 0;
  if (currentCount <= 0) return null;

  const width = normaliseColumns(columns);
  const column = columnOf(state.index, width);
  const line = lineOf(state.index, width);
  const direction = key === 'ArrowUp' ? -1 : 1;

  const lastLine = lineOf(currentCount - 1, width);
  if (direction < 0 && line > 0) {
    return { row: state.row, index: (line - 1) * width + column };
  }
  if (direction > 0 && line < lastLine) {
    return { row: state.row, index: Math.min((line + 1) * width + column, currentCount - 1) };
  }

  const targetRow = state.row + direction;
  if (targetRow < 0 || targetRow >= rows.length) return null;

  const targetCount = rows[targetRow] ?? 0;
  if (targetCount <= 0) return null;

  // Same line and column in the neighbouring shelf, clamped to what that shelf actually holds.
  const targetLine = Math.min(line, lineOf(targetCount - 1, width));
  return { row: targetRow, index: Math.min(targetLine * width + column, targetCount - 1) };
}
