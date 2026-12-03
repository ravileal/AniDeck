import type { TvArrowKey, TvFocus } from './types';
import { FALLBACK_COLUMNS } from './constants';

/**
 * The arithmetic of the ring: where a stop sits on a line, and where a press takes it.
 *
 * Every one of these is a pure function of numbers and a `TvFocus`, which is how the acceptance
 * (`N+1` keys, a full turn of the ring, per width) is a unit test instead of a television in a
 * living room. Nothing here knows about React, the DOM or the screen's stop map — `columns` and
 * `stopMap` build the larger walks on top of this vocabulary.
 *
 * Everything here reads one line: the walk that needs the whole shelf (`moveVertically`) lives in
 * `vertical`, and a *crossing* judged on the panel rather than on an index lives in `band`. This
 * file never sees a painted box and never reads a second row.
 */

/** A sane floor for a measured count: a line always holds at least one card. */
export function normaliseColumns(columns: number): number {
  return Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : FALLBACK_COLUMNS;
}
/**
 * The ring itself, over an index space of `length` stops: → from the last stop is the first, ← from
 * the first is the last. `null` only for an empty line, which is the one case with no stop at all.
 * A `current` outside the range (a row that shrank under the focus) re-enters at the near end
 * instead of throwing.
 */
export function ringIndex(
  length: number,
  current: number,
  key: 'ArrowLeft' | 'ArrowRight',
): number | null {
  if (!Number.isInteger(length) || length <= 0) return null;
  const inside = Number.isInteger(current) && current >= 0 && current < length;
  if (!inside) return key === 'ArrowRight' ? 0 : length - 1;
  return key === 'ArrowRight' ? (current + 1) % length : (current - 1 + length) % length;
}
/**
 * `nextInRing(items, current, key)` — the same walk stated over the cards themselves, which is how
 * the tests read it. The item values never matter: the ring is a position, not a payload.
 */
export function nextInRing<T>(
  items: readonly T[],
  current: number,
  key: 'ArrowLeft' | 'ArrowRight',
): number | null {
  return ringIndex(items.length, current, key);
}
/** Where a flat index sits horizontally, in a line that holds `columns` cards. */
export function columnOf(index: number, columns: number): number {
  const width = normaliseColumns(columns);
  if (!Number.isInteger(index) || index < 0) return 0;
  return index % width;
}
/** Which visual line a flat index sits on. The inverse of `columnOf` for a whole stop. */
export function lineOf(index: number, columns: number): number {
  const width = normaliseColumns(columns);
  if (!Number.isInteger(index) || index < 0) return 0;
  return Math.floor(index / width);
}
/** Which way a press steps: ← and ↑ go back one stop, → and ↓ forward one. */
export function stepForKey(key: TvArrowKey): -1 | 1 {
  return key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
}
/**
 * One press along a row's own axis.
 *
 * The answer is the stop one step away, `null` when the press walks off the end of the row — or,
 * for a stop the row no longer holds (a list that shrank under the focus), the re-entry at the near
 * end instead of a crash. `null` on the edge is what lets the caller decide: a shelf line clamps, a
 * chips row hands over to the episode list.
 */
export function stepInRow(state: TvFocus, step: -1 | 1, count: number): TvFocus | null {
  const inside = Number.isInteger(state.index) && state.index >= 0 && state.index < count;
  const base = inside ? state.index : step > 0 ? -1 : count;
  const index = base + step;
  if (index < 0 || index >= count) return null;
  return index === state.index ? null : { row: state.row, index };
}
