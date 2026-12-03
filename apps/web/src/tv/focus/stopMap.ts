import type { TvArrowKey, TvFocus, TvStopMap } from './types';
import { axisForKey } from './keys';
import { stepForKey, stepInRow } from './geometry';
import { crossTo, neighbourFor } from './stopMap.cross';
import type { StopMapWalk } from './stopMap.cross';
import { moveInGridRow } from './stopMap.grid';

export type { BoxReader } from './stopMap.cross';

/**
 * The walk over an explicit `TvStopMap` (T46 §1), and the entry to the two walks under it.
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
 * A `grid` row walks in two dimensions instead, and that walk (with the crossing it shares with
 * every other row) lives in `stopMap.grid`: this file keeps the map's entry — which row is current,
 * which axis the key walks, and when the row hands over — and nothing more.
 *
 * The map is a value, not a DOM walk: the series screen can keep its removal stop below the chips
 * and its season to the right without any element order deciding what ← or ↑ means. The boxes are
 * the one thing it borrows from the screen (`StopMapWalk.boxAt`), because between two rows the
 * answer is a place on the panel and not an index — and a document with no layout answers nothing,
 * which is what keeps the arithmetic below as the fallback instead of the rule.
 */
export function moveOnStopMap(
  state: TvFocus,
  key: TvArrowKey,
  map: TvStopMap,
  walk: StopMapWalk = {},
): TvFocus | null {
  const row = map[state.row];
  if (row === undefined || row.count <= 0) return null;

  const keyAxis = axisForKey(key);
  if (keyAxis === null) return null;

  if (row.axis === 'grid') return moveInGridRow(state, key, { row, map, walk });

  if (keyAxis === row.axis) {
    const walked = stepInRow(state, stepForKey(key), row.count);
    if (walked !== null) return walked;
    // Walked off the line: the map may hand that direction over explicitly (the last chip → the
    // season). Without such a neighbour the line clamps, which is the safe default for a row of
    // destructive verbs.
  }

  const targetRow = neighbourFor(row, key);
  return targetRow === undefined ? null : crossTo(targetRow, state, key, { map, walk });
}
