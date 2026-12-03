import { useCallback } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { TvFocus } from './types';

/**
 * The three ways something other than a press writes the ring's stop: the pointer, the caller's
 * claim, and the guarded move.
 *
 * They share the one `setFocused` and the one `steered` flag, and nothing else — which is why they
 * are a hook of their own instead of four more lines inside `useRingState`. Every writer goes
 * through here, so the rule "a stop that did not change never re-renders" is stated once.
 */
export interface RingCommands {
  /** The only writer of `focused` that accepts a move without a pointer: it keeps identity when idle. */
  moveTo: (next: TvFocus | null) => void;
  /** Says the viewer has taken the screen (a press or a click), without moving the ring. */
  claim: () => void;
  /** Moves the ring to a stop the pointer picked. */
  focusOn: (row: number, index: number) => void;
}

export function useRingCommands(
  setFocused: Dispatch<SetStateAction<TvFocus | null>>,
  steered: MutableRefObject<boolean>,
): RingCommands {
  const moveTo = useCallback(
    (next: TvFocus | null): void => {
      if (next === null) return;
      setFocused((current) =>
        current !== null && current.row === next.row && current.index === next.index
          ? current
          : next,
      );
    },
    [setFocused],
  );

  /**
   * The pointer's way in (T40 §1): the screen picks the stop under the cursor and the ring follows.
   *
   * `steered` is set as if a key had been pressed: once the viewer has pointed at something, the
   * "follow the caller's `initial`" effect must not pull the ring back to the on-deck card.
   */
  const claim = useCallback((): void => {
    steered.current = true;
  }, [steered]);

  const focusOn = useCallback(
    (row: number, index: number): void => {
      steered.current = true;
      setFocused((current) =>
        current !== null && current.row === row && current.index === index
          ? current
          : { row, index },
      );
    },
    [setFocused, steered],
  );

  return { moveTo, claim, focusOn };
}
