import { useEffect, useRef } from 'react';

/**
 * The shelf backdrop art: the current card's wide art (else its cover), persisting while the
 * ring sits on the top bar or the search field owns the wall. The season screen keeps the same
 * decision in `usePosterBackdrop`; here the search replaces the view, so the ring's stop
 * (`focusedId`, a shelf card) is not in the painted view at all and a plain lookup would clear
 * the art — leaving the transparent bar over plain dark background (operator, item 1). The
 * last painted art stays as the blurred background until a card paints again.
 */
export function useShelfBackdrop(currentArt: string | null): string | null {
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (currentArt !== null) last.current = currentArt;
  }, [currentArt]);

  return currentArt ?? last.current;
}
