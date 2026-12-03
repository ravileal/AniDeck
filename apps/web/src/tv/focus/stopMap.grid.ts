import type { TvArrowKey, TvFocus, TvStopMapRow } from './types';
import { FALLBACK_COLUMNS } from './constants';
import { columnOf, lineOf, normaliseColumns, stepForKey } from './geometry';
import { crossTo, neighbourFor } from './stopMap.cross';
import type { MapContext } from './stopMap.cross';

/**
 * The wall walk: one `grid` row of the stop map.
 *
 * A wall is not a line: ←/→ must stay on the line they are on (a wrapped wall would jump the ring
 * from the sixth poster of a line to the first of the next, which reads as a teleport), ↑/↓ must
 * change line by the *measured* column count, and only a press at the edge of the wall follows the
 * row's declared neighbour — the tabs above, the pager below.
 *
 * A vertical crossing lands where the arrow points, from the painted boxes (`crossTo`), so ↑ on a
 * poster lands on the tab over it instead of on "the tab that happens to share its number". With no
 * layout to read, `crossTo` keeps the column and then the depth the viewer left the target row, so
 * coming back down from the tabs still returns to the poster they were on.
 */

/** What a wall walk reads besides the stop itself: the row and the map it lives in. */
interface WallContext extends MapContext {
  row: TvStopMapRow;
}

/** The walk over one `grid` row of the map (T51 §3, `/tv/season`). */
export function moveInGridRow(
  state: TvFocus,
  key: TvArrowKey,
  context: WallContext,
): TvFocus | null {
  const { row, walk } = context;
  const declared = walk.columns ?? FALLBACK_COLUMNS;
  const width = normaliseColumns(typeof declared === 'function' ? declared(state.row) : declared);
  // A stop the row no longer holds (the page changed under the ring): re-enter at the top-left.
  if (!isInside(state.index, row.count)) return { row: state.row, index: 0 };
  if (key === 'ArrowLeft' || key === 'ArrowRight') return walkGridLine(state, key, context, width);
  return walkGridColumn(state, key, context, width);
}

/** ←/→ on a wall: stay on the line, and leave the row only from the line's ends. */
function walkGridLine(
  state: TvFocus,
  key: TvArrowKey,
  context: WallContext,
  width: number,
): TvFocus | null {
  const line = lineOf(state.index, width);
  const next = state.index + stepForKey(key);
  const onSameLine = isInside(next, context.row.count) && lineOf(next, width) === line;
  if (onSameLine) return { row: state.row, index: next };
  // Walked off the line: the map may hand that direction over (the row's own action, a
  // neighbouring column). Without one the line clamps.
  return crossWhenDeclared(state, key, context);
}

/** ↑/↓ on a wall: change line by `width`, keeping the column; leave the row at its edges. */
function walkGridColumn(
  state: TvFocus,
  key: TvArrowKey,
  context: WallContext,
  width: number,
): TvFocus | null {
  const line = lineOf(state.index, width);
  const column = columnOf(state.index, width);
  const lastLine = lineOf(context.row.count - 1, width);
  if (key === 'ArrowDown' && line < lastLine) {
    const below = (line + 1) * width + column;
    /*
     * The last line of a wall is as short as the cour is: the columns past its end have no poster
     * under them. Clamping the index onto `count - 1` slid the ring two columns left onto a card
     * the viewer was not pointing at (the measured teleport), so a press with nothing under it is
     * a press with nowhere to go.
     */
    return below < context.row.count ? { row: state.row, index: below } : null;
  }
  if (key === 'ArrowUp' && line > 0) return { row: state.row, index: (line - 1) * width + column };
  return crossWhenDeclared(state, key, context, column);
}

/** Follows the row's declared neighbour, if it declared one for this key. */
function crossWhenDeclared(
  state: TvFocus,
  key: TvArrowKey,
  context: WallContext,
  fallbackIndex?: number,
): TvFocus | null {
  const targetRow = neighbourFor(context.row, key);
  if (targetRow === undefined || targetRow === null) return null;
  return crossTo(targetRow, state, key, context, fallbackIndex);
}

/** Whether a stop really exists in a row of `count` stops. */
function isInside(index: number, count: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < count;
}
