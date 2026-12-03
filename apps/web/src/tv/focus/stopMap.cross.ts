import type { TvArrowKey, TvFocus, TvStopMap, TvStopMapRow } from './types';
import type { StopBox } from './band';
import { isMeasured, nearestInBand } from './band';

/**
 * The crossing half of the stop map: which row a press hands over to, and which stop of it the
 * arrow really points at.
 *
 * A crossing is a place on the panel, not an index, so the answer is read from the painted boxes
 * (`BoxReader`) and, when there is no layout, from the arithmetic the caller passes in. Nothing here
 * owns state: the screen's map, the depth memory and the column reader travel together in
 * `StopMapWalk`, which is also what keeps `moveOnStopMap`'s vocabulary down to one argument.
 */

/** The painted box of a stop, when the screen has a layout to read (`useCardRegistry.cardAt`). */
export type BoxReader = (row: number, index: number) => StopBox | null;

/**
 * What a press on the map reads besides the stop itself: the depth memory, the column count and the
 * painted boxes.
 *
 * All three are optional because most screens declare none of them: a map with plain lines walks on
 * its indices alone, and a document without layout answers `0×0`, which `spatialLanding` reads as
 * "no geometry here" and falls back to the arithmetic.
 */
export interface StopMapWalk {
  /** The index each row was last on, so a hop between columns comes back to where it left. */
  remembered?: ReadonlyMap<number, number>;
  /** A number or a per-row reader: a wall measured at 1920 does not hold what it holds at 900. */
  columns?: number | ((row: number) => number);
  /** The painted box of a stop, when the screen has a layout to read. */
  boxAt?: BoxReader;
}

/** What one press on the map reads besides the stop itself: the graph, the memory, the boxes. */
export interface MapContext {
  map: TvStopMap;
  walk: StopMapWalk;
}

/** The row this key hands over to, when the press crosses (or leaves) the current row. */
export function neighbourFor(row: TvStopMapRow, key: TvArrowKey): number | null | undefined {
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

/**
 * One row crossing: where the arrow points, from the painted boxes.
 *
 * Without a layout (jsdom, or a screen measured before its data arrived) the answer is the depth
 * the viewer left the target row (`remembered`) and then the flat index clamped to what the row
 * holds — `fallbackIndex` is the column of a wall, the only index that means anything on the way
 * out of a grid.
 */
export function crossTo(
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
  const kept = context.walk.remembered?.get(targetRow);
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
  const { boxAt } = context.walk;
  if (boxAt === undefined) return null;
  const from = boxAt(state.row, state.index);
  if (!isMeasured(from)) return null;

  const count = context.map[targetRow]?.count ?? 0;
  const candidates: Array<{ index: number; box: StopBox }> = [];
  for (let index = 0; index < count; index += 1) {
    const box = boxAt(targetRow, index);
    if (isMeasured(box)) candidates.push({ index, box });
  }
  return nearestInBand(from, candidates, key);
}
