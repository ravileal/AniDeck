import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { TvAction, TvFocus, TvLayout, TvRowAxis, TvStopMap } from './types';
import { moveInColumns } from './columns';
import { moveVertically, ringIndex } from './geometry';
import { moveOnStopMap } from './stopMap';
import type { BoxReader } from './stopMap';

/**
 * The ring's state: which stop it is on, and what a press does to it.
 *
 * This is the half of the hook that decides *where focus is*; it moves no DOM node and paints
 * nothing. `useRingKeys` turns presses into calls here, and `useFocusPaint` gives the answer to the
 * browser. The split is the same idea as the pure functions: the state is one value
 * (`focused`), and everything that changes it goes through `moveTo` or one of the two pointer paths.
 */

export interface RingStateOptions {
  /** Card count per row, in the order the rows are rendered. */
  rows: readonly number[];
  /** The measured (or declared) column count of one row. */
  columnsFor: (row: number) => number;
  layout: TvLayout;
  axes: readonly TvRowAxis[] | undefined;
  map: TvStopMap | undefined;
  enabled: boolean;
  initial: TvFocus | null;
  /**
   * The painted box of a stop, when the screen has one (`useCardRegistry`).
   *
   * A crossing between two rows is a place on the panel, not an index (`stopMap`), so the walks read
   * the boxes the browser laid out. A document without layout answers `0×0` and the walk falls back
   * to its arithmetic.
   */
  boxAt?: BoxReader;
}

export interface RingState {
  /** The stop the ring is on; `null` before the first shelf has a card. */
  focused: TvFocus | null;
  /** The same stop for the keydown listener, which is attached once and must not go stale. */
  focusedRef: MutableRefObject<TvFocus | null>;
  /** Whether a remote (or a pointer) has already steered this screen. */
  steered: MutableRefObject<boolean>;
  /** The index each row was last on, so a hop between columns comes back to where it left. */
  lastIndex: MutableRefObject<Map<number, number>>;
  /** Presses that arrived before the ring had a stop to move (replayed by `useRingKeys`). */
  pending: MutableRefObject<TvAction[]>;
  /** The only writer of `focused`, so a stop that did not change never re-renders. */
  moveTo: (next: TvFocus | null) => void;
  claim: () => void;
  focusOn: (row: number, index: number) => void;
  /** One press applied to a stop, without touching React. */
  walk: (state: TvFocus, action: TvAction) => TvFocus | null;
}

export function useRingState(options: RingStateOptions): RingState {
  const { rows, columnsFor, layout, axes, map, enabled, initial, boxAt } = options;
  const [focused, setFocused] = useState<TvFocus | null>(null);

  // Callbacks and the current stop are read from refs: the keydown listener is attached once, and
  // re-attaching it on every render would drop presses that land between the two.
  const focusedRef = useRef<TvFocus | null>(null);
  focusedRef.current = focused;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const axesRef = useRef<readonly TvRowAxis[]>(axes ?? []);
  axesRef.current = axes ?? [];
  const mapRef = useRef<TvStopMap | undefined>(map);
  mapRef.current = map;
  const layoutRef = useRef<TvLayout>(layout);
  layoutRef.current = layout;
  const boxAtRef = useRef<BoxReader | undefined>(boxAt);
  boxAtRef.current = boxAt;
  /** The index each row was last on, so a hop between columns comes back to where it left. */
  const lastIndexRef = useRef<Map<number, number>>(new Map());
  /**
   * Presses that arrived before the ring had a stop to move (T40 §1).
   *
   * The series screen mounts the ring while its season is in flight, so arrows and OK can legitimately
   * arrive with `focused === null`. They are kept here and replayed, in order, on the first render
   * that has a stop — never discarded, which is what the old `if (state === null) return` did.
   */
  const pending = useRef<TvAction[]>([]);
  /** Whether a remote has already steered this screen: from then on the ring only moves on a press. */
  const steered = useRef(false);

  /** `initial` as a stop that exists right now, or `null` when it points nowhere (a shelf shrank). */
  const liveInitial = useCallback((): TvFocus | null => {
    if (initial === null) return null;
    const count = rows[initial.row] ?? 0;
    const inside =
      Number.isInteger(initial.index) &&
      initial.row >= 0 &&
      initial.index >= 0 &&
      initial.index < count;
    return inside ? initial : null;
  }, [initial, rows]);

  // A remote has no pointer: a screen with no focus is a screen with no controls. The first card of
  // the first shelf takes it as soon as there is one — unless the caller brought a remembered stop
  // back from the player, which wins as long as it still exists (it may not: the queue is live).
  useEffect(() => {
    if (!enabled || focused !== null) return;
    const start = liveInitial();
    if (start !== null) {
      setFocused(start);
      return;
    }
    if ((rows[0] ?? 0) > 0) setFocused({ row: 0, index: 0 });
  }, [enabled, focused, liveInitial, rows]);

  /**
   * The caller's stop is not final: a screen's lists arrive separately (the queue stream is live,
   * the library is a fetch), so the "first card that can be opened" of the first paint is usually
   * not the one of a moment later — while the fallback above would already have parked the ring on
   * the top-left card, which on `/tv` is a queue row the api cannot play.
   *
   * Until the first press the ring therefore follows `initial` as it is recomputed, and never
   * afterwards: the moment the viewer steers, the screen belongs to them, and a progress frame that
   * re-renders the shelf must not pull the ring back.
   */
  useEffect(() => {
    if (!enabled || steered.current || focused === null) return;
    const target = liveInitial();
    if (target === null) return;
    if (target.row === focused.row && target.index === focused.index) return;
    setFocused(target);
  }, [enabled, focused, liveInitial]);

  /**
   * The shelves are live — the queue row appears when a download starts and vanishes when it ends —
   * so the stop the ring is on can stop existing under it. A focus that points past the end of a
   * shelf (or at a shelf that is gone) would leave the ring with no card to paint and the keys with
   * nothing to own, so it is pulled back to the nearest live stop instead.
   */
  useEffect(() => {
    if (!enabled || focused === null) return;
    const count = rows[focused.row] ?? 0;
    if (count > 0 && focused.index < count) return;

    const start = Math.min(focused.row, rows.length - 1);
    for (let row = start; row >= 0; row -= 1) {
      const rowCount = rows[row] ?? 0;
      if (rowCount > 0) {
        setFocused({ row, index: Math.min(focused.index, rowCount - 1) });
        return;
      }
    }
  }, [enabled, focused, rows]);

  const moveTo = useCallback((next: TvFocus | null): void => {
    if (next === null) return;
    setFocused((current) =>
      current !== null && current.row === next.row && current.index === next.index ? current : next,
    );
  }, []);

  /**
   * The pointer's way in (T40 §1): the screen picks the stop under the cursor and the ring follows.
   *
   * `steered` is set as if a key had been pressed: once the viewer has pointed at something, the
   * "follow the caller's `initial`" effect must not pull the ring back to the on-deck card.
   */
  const claim = useCallback((): void => {
    steered.current = true;
  }, []);

  const focusOn = useCallback((row: number, index: number): void => {
    steered.current = true;
    setFocused((current) =>
      current !== null && current.row === row && current.index === index ? current : { row, index },
    );
  }, []);

  /**
   * One press applied to a stop, without touching React: the keydown handler and the replay of
   * presses buffered during a fetch share it, so a buffered ↓ means exactly what a live ↓ means.
   * `null` is "nothing to do" (a clamp at the end of a column, a clamp at the top of a shelf).
   */
  const walk = useCallback(
    (state: TvFocus, action: TvAction): TvFocus | null => {
      const count = rowsRef.current[state.row] ?? 0;
      if (count <= 0) return null;
      if (action === 'activate' || action === 'back') return null;

      if (mapRef.current !== undefined) {
        // The screen's own stop graph (T46 §1): no DOM order, no adjacency guess. The column count
        // travels with it because a `grid` row is walked in lines (T51 §3), and the boxes because a
        // crossing between rows lands on the stop the arrow points at, not on an index.
        return moveOnStopMap(
          state,
          action,
          mapRef.current,
          lastIndexRef.current,
          columnsFor,
          boxAtRef.current,
        );
      }

      if (layoutRef.current === 'columns') {
        // Two columns, each with its own axis: a press walks its column or changes column.
        return moveInColumns(state, action, rowsRef.current, axesRef.current, lastIndexRef.current);
      }

      if (action === 'ArrowLeft' || action === 'ArrowRight') {
        const index = ringIndex(count, state.index, action);
        return index === null ? null : { row: state.row, index };
      }
      if (action === 'ArrowUp' || action === 'ArrowDown') {
        return moveVertically(state, action, rowsRef.current, columnsFor(state.row));
      }
      return null;
    },
    [columnsFor],
  );

  return {
    focused,
    focusedRef,
    steered,
    lastIndex: lastIndexRef,
    pending,
    moveTo,
    claim,
    focusOn,
    walk,
  };
}
