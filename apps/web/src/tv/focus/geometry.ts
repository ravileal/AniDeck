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
 * The one exception is `nearestInBand` at the bottom: a *crossing* between two rows is not an
 * index, it is a place on the panel, so it is answered from the boxes the browser painted. The
 * caller hands the numbers in; this file still touches no element.
 */

/** A painted box, in viewport coordinates, rounded the way the browser reports it. */
export interface StopBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

/**
 * ↑/↓ between lines and shelves, using the real column count.
 *
 * Two moves wear the same key, in this order: first the line inside the current shelf (a shelf wider
 * than the screen wraps into several lines at the measured width), then — only at the top/bottom
 * line — the neighbouring shelf. The target stop keeps the column you were on and clamps to the
 * shorter shelf, so a vertical walk never teleports to a different column and never leaves the grid:
 * ↑ on the first line of the first shelf answers `null`, which the caller treats as "swallow the
 * key, stay put".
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

const isHorizontalKey = (key: TvArrowKey): boolean => key === 'ArrowLeft' || key === 'ArrowRight';
const isForwardKey = (key: TvArrowKey): boolean => key === 'ArrowRight' || key === 'ArrowDown';

/**
 * Whether the browser really laid this stop out.
 *
 * A document with no layout — jsdom, a screen measured before its data arrived — reports `0×0` for
 * every box, and a crossing judged on six identical zeroes would be a coin toss. The caller reads
 * that as "no geometry here" and falls back to its arithmetic.
 */
export function isMeasured(box: StopBox | null): box is StopBox {
  return box !== null && (box.width > 0 || box.height > 0);
}

/** One candidate of a crossing: where its box sits, in the same coordinates as the source. */
export interface BandCandidate {
  index: number;
  box: StopBox;
}

/**
 * The stop of another row that an arrow really points at.
 *
 * A crossing is not an index: the tab row starts 690 px right of the wall's first poster and the
 * chips sit above the season's list, so "keep the index, clamp it" lands on whatever happens to
 * share the number — the measured bug. The answer is the member the viewer's eye follows: the one
 * closest to the band the ring leaves, measured on the axis the key does not walk, and — when the
 * whole target row shares that band, as the chips do — the one nearest the edge the ring crosses
 * from.
 *
 * Candidates behind the ring on the walked axis are ignored while any candidate lies ahead, which
 * is the same "the destination starts beyond the box" rule a line walk uses.
 *
 * `null` when nothing can be judged (no candidate with a box).
 */
export function nearestInBand(
  from: StopBox,
  candidates: readonly BandCandidate[],
  key: TvArrowKey,
): number | null {
  if (candidates.length === 0) return null;
  const horizontal = isHorizontalKey(key);
  const forward = isForwardKey(key);

  const start = (box: StopBox): number => (horizontal ? box.x : box.y);
  const end = (box: StopBox): number => (horizontal ? box.x + box.width : box.y + box.height);
  const perpStart = (box: StopBox): number => (horizontal ? box.y : box.x);
  const perpEnd = (box: StopBox): number => (horizontal ? box.y + box.height : box.x + box.width);
  const centre = (box: StopBox): number => (start(box) + end(box)) / 2;
  const perpCentre = (box: StopBox): number => (perpStart(box) + perpEnd(box)) / 2;

  /** How far ahead of the ring a candidate begins: negative means it overlaps. */
  const gap = (box: StopBox): number => (forward ? start(box) - end(from) : start(from) - end(box));
  /** Overlap between the two boxes on the axis the key does not walk. */
  const overlap = (box: StopBox): number =>
    Math.min(perpEnd(from), perpEnd(box)) - Math.max(perpStart(from), perpStart(box));

  const ahead = candidates.filter((candidate) =>
    forward ? centre(candidate.box) >= centre(from) : centre(candidate.box) <= centre(from),
  );
  const pool = ahead.length > 0 ? ahead : [...candidates];
  const overlapping = pool.filter((candidate) => overlap(candidate.box) > 0);
  const finalists = overlapping.length > 0 ? overlapping : pool;

  const winner = [...finalists].sort(
    (a, b) =>
      Math.abs(perpCentre(a.box) - perpCentre(from)) -
        Math.abs(perpCentre(b.box) - perpCentre(from)) ||
      gap(a.box) - gap(b.box) ||
      a.index - b.index,
  )[0];
  return winner === undefined ? null : winner.index;
}
