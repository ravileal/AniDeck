import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The ring of a television dialog (T85): which button owns the focus, and how a press moves it.
 *
 * The screens' grids have `useTvFocus` and the rows have `useRowSubfocus`; a dialog is neither, and
 * borrowing one of them would drag a stop map and a card registry into a box with two buttons. This
 * is the whole mechanism: an index, one ref per button, and a step that wraps.
 */
export interface DialogRing {
  /** The button that owns the ring right now, 0-based. */
  index: number;
  /** The ref a button at `index` registers, so the ring can focus it. */
  register: (index: number) => (element: HTMLButtonElement | null) => void;
  /** Moves the ring by one, wrapping: a dialog has no edge to fall off. */
  move: (delta: number) => void;
  /** Puts the ring on the first button — what opening the dialog does. */
  enter: () => void;
}

export function useDialogRing(count: number): DialogRing {
  const [index, setIndex] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const focusAt = useCallback(
    (next: number): void => {
      const target = refs.current[((next % count) + count) % count] ?? null;
      target?.focus({ preventScroll: true });
    },
    [count],
  );

  const enter = useCallback((): void => {
    setIndex(0);
    focusAt(0);
  }, [focusAt]);

  const move = useCallback(
    (delta: number): void => {
      setIndex((current) => {
        const next = (((current + delta) % count) + count) % count;
        focusAt(next);
        return next;
      });
    },
    [count, focusAt],
  );

  const register = useCallback(
    (at: number) =>
      (element: HTMLButtonElement | null): void => {
        refs.current[at] = element;
      },
    [],
  );

  // A dialog owns the focus from the frame it opens.
  useEffect(() => {
    enter();
  }, [enter]);

  return { index, register, move, enter };
}
