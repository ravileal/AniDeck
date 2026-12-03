import { columnOf, lineOf } from '../useTvFocus';

/**
 * Where a crossing from a neighbouring section lands.
 *
 * The shelf page has three grids sharing one ring, so ↑/↓ between sections is not a line walk: the
 * index on the way in means the *other* section's grid. This module keeps that arithmetic apart from
 * the walk inside one section (`stops`), which is what keeps each file answering one question.
 */

/** Where a crossing from a neighbour lands. */
export interface CrossingTarget {
  /** How many cards the section being entered holds. */
  count: number;
  /** Its own column count — a neighbour may be measured at a different width than the section left. */
  columns: number;
  /** The card index the viewer stood on, in the section they are leaving. */
  fromIndex: number;
  /** …and that section's column count, which is what its index means. */
  fromColumns: number;
  direction: -1 | 1;
}

/**
 * The index a crossing lands on: the same column, on the first line going down and the last going
 * up, clamped to what the target holds. Never past the end — a two-card section between two ten-card
 * ones must not leave the ring on a card that does not exist.
 */
export function enterIndex(target: CrossingTarget): number {
  const { count, columns, fromIndex, fromColumns, direction } = target;
  if (count <= 0) return 0;
  // A one-column neighbour has no lines to speak of: the position is the index, clamped.
  if (columns <= 1) return Math.min(fromIndex, count - 1);
  const line = direction > 0 ? 0 : lineOf(count - 1, columns);
  const column = Math.min(columnOf(fromIndex, fromColumns), columns - 1);
  return Math.min(line * columns + column, count - 1);
}
