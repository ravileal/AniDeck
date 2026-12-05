import { useCallback, useEffect, useRef, useState } from 'react';

/** How long the row's play button may keep turning its border before it goes plain again. */
export const PREPARING_MAX_MS = 20_000;

/**
 * The press window of the play control (T85): from the click until the player's first terminal frame.
 *
 * The row draws "preparing" on the button's border and prints nothing, so the window has to end on
 * its own — a spinner nobody can stop is indistinguishable from a hung screen. Two things close it:
 * the player's own `onReady` (a failed mount counts, it is terminal too) and {@link PREPARING_MAX_MS},
 * which is the ceiling for a modal that never answers either way.
 */
export interface PreparingWindow {
  /** The border turns right now: a press is in flight and no terminal frame has arrived. */
  turning: boolean;
  /** The press started: arm the ceiling before the modal opens. */
  arm: () => void;
  /** The window is over (ready, failed, closed): drop the timer and the mark. */
  reset: () => void;
}

export function usePreparingWindow(): PreparingWindow {
  const [turning, setTurning] = useState(false);
  const ceiling = useRef<number | null>(null);

  const reset = useCallback((): void => {
    if (ceiling.current !== null) {
      window.clearTimeout(ceiling.current);
      ceiling.current = null;
    }
    setTurning(false);
  }, []);

  const arm = useCallback((): void => {
    setTurning(true);
    ceiling.current = window.setTimeout(() => {
      ceiling.current = null;
      setTurning(false);
    }, PREPARING_MAX_MS);
  }, []);

  // A mounted row never keeps a timer past its life.
  useEffect(() => () => reset(), [reset]);

  return { turning, arm, reset };
}
