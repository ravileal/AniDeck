import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { TvAction, TvFocus } from './types';
import { isInRail, isTypingTarget } from './dom';
import { tvActionFor } from './keys';
import { dispatchPress } from './press';

/**
 * The remote's presses: the one listener the screen installs, the presses kept while it has no stop,
 * and the memory of where each column was left.
 *
 * The listener is attached once per shape of the screen (it depends on `walk`, which only changes
 * with the measured column reader) and reads everything else through refs — re-attaching on every
 * render would drop the presses that land between the two. Every key the ring owns is swallowed,
 * including OK on a card that cannot open: the arrows would otherwise scroll the page under the
 * shelf, and Enter would reactivate a button whose default action the ring already decided. What a
 * swallowed press *does* lives in `press`.
 */

export interface RingKeyOptions {
  enabled: boolean;
  /** Card count per row, as the live values the listener reads through its own ref. */
  rows: readonly number[];
  /** The shape of the shelves as a value: a press buffered during a fetch is replayed on it. */
  rowsKey: string;
  focused: TvFocus | null;
  focusedRef: MutableRefObject<TvFocus | null>;
  steered: MutableRefObject<boolean>;
  pending: MutableRefObject<TvAction[]>;
  lastIndex: MutableRefObject<Map<number, number>>;
  walk: (state: TvFocus, action: TvAction) => TvFocus | null;
  moveTo: (next: TvFocus | null) => void;
  onActivate?: (focus: TvFocus) => void;
  onBack?: () => void;
}

export function useRingKeys(options: RingKeyOptions): void {
  const {
    enabled,
    rows,
    rowsKey,
    focused,
    focusedRef,
    steered,
    pending,
    lastIndex,
    walk,
    moveTo,
    onActivate,
    onBack,
  } = options;

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target)) return;
      /*
       * The rail is its own ring (T66 §1). Its items are real buttons with their own listener, and a
       * press made while the browser's focus sits inside the sidebar is the rail's to answer:
       * without this guard the press was answered twice — the rail walked its items *and* the ring
       * walked the wall behind it, and the paint then moved the focus out of the sidebar onto a
       * poster (measured: ↓ on «Biblioteca» landed two lines down the wall, ↑ on it climbed into the
       * tabs). A `→` there is the rail's way back, delivered by the shell's hand-over counters.
       */
      if (isInRail(event.target)) return;
      const action = tvActionFor(event);
      // Not our key: no preventDefault, no state change, the browser keeps it.
      if (action === null) return;

      // Every key that *is* ours is swallowed, including OK on a card that cannot open: the arrow
      // keys would otherwise scroll the page under the shelf, and Enter would reactivate a button
      // whose default action the ring already decided.
      event.preventDefault();
      dispatchPress(action, focusedRef.current, {
        rows: rowsRef.current,
        pending,
        steered,
        walk,
        moveTo,
        onActivate: onActivateRef.current,
        onBack: onBackRef.current,
      });
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, focusedRef, moveTo, pending, steered, walk]);

  /**
   * Replays the presses that arrived before the first stop (T40 §1).
   *
   * The sequence is applied to the stop the ring just took, in order, and the ring lands where the
   * whole gesture would have put it: two ↓ during the fetch is two episodes down, not one. `activate`
   * in the middle of the sequence fires against the stop the sequence had reached, which is what a
   * viewer who pressed ↓ then OK asked for.
   */
  useEffect(() => {
    if (!enabled || focused === null) return;
    const buffered = pending.current;
    if (buffered.length === 0) return;
    pending.current = [];

    let state = focused;
    for (const action of buffered) {
      if (action === 'activate') {
        onActivateRef.current?.(state);
        continue;
      }
      const next = walk(state, action);
      if (next !== null) state = next;
    }
    moveTo(state);
  }, [enabled, focused, moveTo, pending, rowsKey, walk]);

  /** Where each column was left, kept for the column switch (see `moveInColumns`). */
  useEffect(() => {
    if (focused !== null) lastIndex.current.set(focused.row, focused.index);
  }, [focused, lastIndex]);
}
