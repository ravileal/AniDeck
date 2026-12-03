import type { TvArrowKey } from './types';

/**
 * The crossing geometry: where a stop is painted, and which stop of the next row an arrow points at.
 *
 * This is the one part of the ring that is a *place on the panel* instead of an index. `geometry`
 * answers "which stop is next on this line"; this module answers "which card is under the edge the
 * viewer is crossing from", using the boxes the browser painted. Both are pure functions of numbers:
 * a `StopBox` is a value the caller reads, never an element this file touches.
 */

/** A painted box, in viewport coordinates, rounded the way the browser reports it. */
export interface StopBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

const isHorizontalKey = (key: TvArrowKey): boolean => key === 'ArrowLeft' || key === 'ArrowRight';
const isForwardKey = (key: TvArrowKey): boolean => key === 'ArrowRight' || key === 'ArrowDown';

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
