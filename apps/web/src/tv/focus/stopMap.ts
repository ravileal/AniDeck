import type { TvArrowKey, TvFocus, TvStopMap, TvStopMapRow } from './types';
import { FALLBACK_COLUMNS } from './constants';
import { axisForKey } from './keys';
import { columnOf, lineOf, normaliseColumns, stepForKey, stepInRow } from './geometry';

/**
 * The walk over an explicit `TvStopMap` (T46 §1), and over one `grid` row of it (T51 §3).
 *
 * Two rules, and both are deliberately small:
 *
 * 1. **Along the row's own axis** the ring walks one stop and clamps. It does not wrap: wrapping a
 *    line of buttons whose last stop is "remove from the library" is exactly how ← used to land on
 *    a destructive verb.
 * 2. **Across the axis** the press follows the row's declared neighbour, at the depth the viewer
 *    left that row (`remembered`). A row the screen did not connect answers `null`; the caller
 *    swallows the key and the screen does not move.
 *
 * A `grid` row walks in two dimensions instead: ←/→ stay on their line and clamp at its ends, ↑/↓
 * change line by `columns`, and only a press that leaves the first/last line follows `up`/`down`.
 * `columns` is a number or a per-row reader, so a wall can be measured at the moment of the press
 * (1920 and 900 do not hold the same number of posters).
 *
 * The map is a value, not a DOM walk: the series screen can keep its removal stop below the chips
 * and its season to the right without any element order deciding what ← or ↑ means.
 */
export function moveOnStopMap(
  state: TvFocus,
  key: TvArrowKey,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number> = new Map(),
  columns: number | ((row: number) => number) = FALLBACK_COLUMNS,
): TvFocus | null {
  const row = map[state.row];
  if (row === undefined || row.count <= 0) return null;

  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  if (row.axis === 'grid') return moveInGridRow(state, key, { row, map, remembered, columns });

  if (keyAxis === row.axis) {
    const walked = stepInRow(state, stepForKey(key), row.count);
    if (walked !== null) return walked;
    // Walked off the line: the map may hand that direction over explicitly (the last chip → the
    // season). Without such a neighbour the line clamps, which is the safe default for a row of
    // destructive verbs.
  }

  const targetRow = neighbourFor(row, key);
  return targetRow === undefined ? null : crossTo(targetRow, state, map, remembered);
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

/** What a wall walk reads besides the stop itself: the row, the graph, the depth memory. */
interface WallContext {
  row: TvStopMapRow;
  map: TvStopMap;
  remembered: ReadonlyMap<number, number>;
  columns: number | ((row: number) => number);
}

/**
 * The walk over one `grid` row of the map (T51 §3, `/tv/season`).
 *
 * A wall is not a line: ←/→ must stay on the line they are on (a wrapped wall would jump the ring
 * from the sixth poster of a line to the first of the next, which reads as a teleport), ↑/↓ must
 * change line by the *measured* column count, and only a press at the edge of the wall follows the
 * row's declared neighbour — the tabs above, the pager below.
 *
 * A vertical crossing keeps the **column** instead of the flat index: pressing ↑ on the fifth poster
 * of the second line lands on the fifth stop of the header (clamped), not on whatever happens to
 * share its depth. `crossTo` still honours the depth the viewer left the target row, so coming back
 * down from the tabs returns to the poster they were on.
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
    return { row: state.row, index: Math.min((line + 1) * width + column, context.row.count - 1) };
  }
  if (key === 'ArrowUp' && line > 0) return { row: state.row, index: (line - 1) * width + column };
  return crossWhenDeclared({ row: state.row, index: column }, key, context);
}

/** Follows the row's declared neighbour, if it declared one for this key. */
function crossWhenDeclared(state: TvFocus, key: TvArrowKey, context: WallContext): TvFocus | null {
  const targetRow = neighbourFor(context.row, key);
  if (targetRow === undefined || targetRow === null) return null;
  return crossTo(targetRow, state, context.map, context.remembered);
}

/** One row crossing, at the depth the viewer left the target row. */
function crossTo(
  targetRow: number | null,
  state: TvFocus,
  map: TvStopMap,
  remembered: ReadonlyMap<number, number>,
): TvFocus | null {
  if (targetRow === null) return null;
  const target = map[targetRow];
  if (target === undefined || target.count <= 0) return null;

  const clamped = Math.min(Math.max(state.index, 0), target.count - 1);
  const kept = remembered.get(targetRow);
  const index = kept !== undefined && kept >= 0 && kept < target.count ? kept : clamped;
  return { row: targetRow, index };
}

/** Whether a stop really exists in a row of `count` stops. */
function isInside(index: number, count: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < count;
}
