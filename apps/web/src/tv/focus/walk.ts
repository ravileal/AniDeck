import type { TvAction, TvFocus, TvLayout, TvRowAxis, TvStopMap } from './types';
import { moveInColumns } from './columns';
import { ringIndex } from './geometry';
import { moveVertically } from './vertical';
import { moveOnStopMap } from './stopMap';
import type { BoxReader } from './stopMap';

/**
 * One press applied to a stop, without touching React.
 *
 * The keydown handler and the replay of presses buffered during a fetch share it, so a buffered ↓
 * means exactly what a live ↓ means. `null` is "nothing to do" (a clamp at the end of a column, a
 * clamp at the top of a shelf). Everything the press reads is handed in as a value: the hook keeps
 * the live copies in refs and passes them at the moment of the press, which is why this stays a
 * pure function of its arguments.
 */

/** What a press reads: the screen's shape, its declared walks and the state around it. */
export interface WalkInput {
  /** Card count per row, in the order the rows are rendered. */
  rows: readonly number[];
  /** The screen's own stop graph, when it declared one. */
  map: TvStopMap | undefined;
  layout: TvLayout;
  axes: readonly TvRowAxis[];
  /** The index each row was last on, so a hop between columns comes back to where it left. */
  remembered: ReadonlyMap<number, number>;
  /** The measured (or declared) column count of one row. */
  columnsFor: (row: number) => number;
  /** The painted box of a stop, when the screen has one (`useCardRegistry`). */
  boxAt?: BoxReader;
}

export function walkFocus(state: TvFocus, action: TvAction, input: WalkInput): TvFocus | null {
  const { rows, map, layout, axes, remembered, columnsFor, boxAt } = input;
  const count = rows[state.row] ?? 0;
  if (count <= 0) return null;
  if (action === 'activate' || action === 'back') return null;

  if (map !== undefined) {
    // The screen's own stop graph (T46 §1): no DOM order, no adjacency guess. The column count
    // travels with it because a `grid` row is walked in lines (T51 §3), and the boxes because a
    // crossing between rows lands on the stop the arrow points at, not on an index.
    return moveOnStopMap(state, action, map, { remembered, columns: columnsFor, boxAt });
  }

  if (layout === 'columns') {
    // Two columns, each with its own axis: a press walks its column or changes column.
    return moveInColumns(state, action, rows, axes, remembered);
  }

  if (action === 'ArrowLeft' || action === 'ArrowRight') {
    const index = ringIndex(count, state.index, action);
    return index === null ? null : { row: state.row, index };
  }
  if (action === 'ArrowUp' || action === 'ArrowDown') {
    return moveVertically(state, action, rows, columnsFor(state.row));
  }
  return null;
}
