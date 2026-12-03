import type { TvArrowKey, TvFocus, TvStopMap, TvStopMapRow } from './types';
import { FALLBACK_COLUMNS } from './constants';
import { axisForKey } from './keys';
import {
  columnOf,
  isMeasured,
  lineOf,
  nearestInBand,
  normaliseColumns,
  stepForKey,
  stepInRow,
} from './geometry';
import type { StopBox } from './geometry';

/**
 * The walk over an explicit `TvStopMap` (T46 §1), and over one `grid` row of it (T51 §3).
 *
 * Two rules, and both are deliberately small:
 *
 * 1. **Along the row's own axis** the ring walks one stop and clamps. It does not wrap: wrapping a
 *    line of buttons whose last stop is "remove from the library" is exactly how ← used to land on
 *    a destructive verb.
 * 2. **Across the axis** the press lands on the stop of the target row the viewer is looking at —
 *    the member closest to the band the ring leaves (`nearestInBand`). A row the screen did not
 *    connect answers `null`; the caller swallows the key and the screen does not move.
 *
 * A `grid` row walks in two dimensions instead: ←/→ stay on their line and clamp at its ends, ↑/↓
 * change line by `columns`, and only a press that leaves the first/last line follows `up`/`down`.
 * `columns` is a number or a per-row reader, so a wall can be measured at the moment of the press
 * (1920 and 900 do not hold the same number of posters).
 *
 * The map is a value, not a DOM walk: the series screen can keep its removal stop below the chips
 * and its season to the right without any element order deciding what ← or ↑ means. The boxes are
 * the one thing it borrows from the screen (`boxAt`), because between two rows the answer is a
 * place on the panel and not an index — and a document with no layout answers nothing, which is
 * what keeps the arithmetic below as the fallback instead of the rule.
 */
export function moveOnStopMap(
  state: TvFocus,
  key: TvArrowKey,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number> = new Map(),
  columns: number | ((row: number) => number) = FALLBACK_COLUMNS,
  boxAt?: BoxReader,
): TvFocus | null {
  const row = map[state.row];
  if (row === undefined || row.count <= 0) return null;

  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  const context: MapContext = { map, remembered, columns, boxAt };

  if (row.axis === 'grid') return moveInGridRow(state, key, { row, ...context });

  if (keyAxis === row.axis) {
    const walked = stepInRow(state, stepForKey(key), row.count);
    if (walked !== null) return walked;
    // Walked off the line: the map may hand that direction over explicitly (the last chip → the
    // season). Without such a neighbour the line clamps, which is the safe default for a row of
    // destructive verbs.
  }

  const targetRow = neighbourFor(row, key);
  return targetRow === undefined ? null : crossTo(targetRow, state, key, context);
}

/** The painted box of a stop, when the screen has a layout to read (`useCardRegistry.cardAt`). */
export type BoxReader = (row: number, index: number) => StopBox | null;

/** What one press on the map reads besides the stop itself: the graph, the memory, the boxes. */
interface MapContext {
  map: TvStopMap;
  remembered: ReadonlyMap<number, number>;
  columns: number | ((row: number) => number);
  boxAt?: BoxReader;
}

/** The row this key hands over to, when the press crosses (or leaves) the current row. */
function neighbourFor(row: TvStopMapRow, key: TvArrowKey): number | null | undefined {
  switch (key) {
    case 'ArrowUp':
      return row.up;
    case 'ArrowDown':
      return row.down;
    case 'ArrowLeft':
      return row.left;
    case 'ArrowRight':
      return row.right;
  }
}

/** What a wall walk reads besides the stop itself: the row and the map it lives in. */
interface WallContext extends MapContext {
  row: TvStopMapRow;
}

/**
 * The walk over one `grid` row of the map (T51 §3, `/tv/season`).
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
function moveInGridRow(state: TvFocus, key: TvArrowKey, context: WallContext): TvFocus | null {
  const { row, columns } = context;
  const width = normaliseColumns(typeof columns === 'function' ? columns(state.row) : columns);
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

/**
 * One row crossing: where the arrow points, from the painted boxes.
 *
 * Without a layout (jsdom, or a screen measured before its data arrived) the answer is the depth
 * the viewer left the target row (`remembered`) and then the flat index clamped to what the row
 * holds — `fallbackIndex` is the column of a wall, the only index that means anything on the way
 * out of a grid.
 */
function crossTo(
  targetRow: number | null,
  state: TvFocus,
  key: TvArrowKey,
  context: MapContext,
  fallbackIndex: number = state.index,
): TvFocus | null {
  if (targetRow === null) return null;
  const target = context.map[targetRow];
  if (target === undefined || target.count <= 0) return null;

  const landing = spatialLanding(state, targetRow, key, context);
  if (landing !== null) return { row: targetRow, index: landing };

  const clamped = Math.min(Math.max(fallbackIndex, 0), target.count - 1);
  const kept = context.remembered.get(targetRow);
  const index = kept !== undefined && kept >= 0 && kept < target.count ? kept : clamped;
  return { row: targetRow, index };
}

/** The stop of the target row the arrow really points at, or `null` when nothing is measured. */
function spatialLanding(
  state: TvFocus,
  targetRow: number,
  key: TvArrowKey,
  context: MapContext,
): number | null {
  const { boxAt, map } = context;
  if (boxAt === undefined) return null;
  const from = boxAt(state.row, state.index);
  if (!isMeasured(from)) return null;

  const count = map[targetRow]?.count ?? 0;
  const candidates: Array<{ index: number; box: StopBox }> = [];
  for (let index = 0; index < count; index += 1) {
    const box = boxAt(targetRow, index);
    if (isMeasured(box)) candidates.push({ index, box });
  }
  return nearestInBand(from, candidates, key);
}

/** Whether a stop really exists in a row of `count` stops. */
function isInside(index: number, count: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < count;
}
