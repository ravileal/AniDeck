import { useCallback, useEffect, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { bandOf, scrollDeltaFor } from './scroll';
import { isTypingTarget } from './keys';

/**
 * The page's own scrollport pass: put the focused card inside the band, and put the browser's focus
 * on it.
 *
 * `preventScroll` on `focus()` is deliberate — the browser's own "nearest" answers "it is on screen"
 * for a card hidden under the page's top padding, which is the bug this pass exists for. So the
 * measure-then-scroll below is the only scroll of a ring move.
 */

/** The DOM node of every painted card, keyed by its card id. */
export interface ShelfCardRegistry {
  cardElements: MutableRefObject<Map<string, HTMLElement>>;
  /** One ref callback per card id, stable for the life of the screen. */
  registerCard: (id: string) => (element: HTMLElement | null) => void;
}

/**
 * One register per card id, stable for the life of the screen: React calls the ref with `null` and
 * back on every render, and a fresh closure each time would empty the registry between them.
 */
export function useShelfCards(): ShelfCardRegistry {
  const cardElements = useRef(new Map<string, HTMLElement>());
  const registrars = useRef(new Map<string, (element: HTMLElement | null) => void>());

  const registerCard = useCallback((id: string) => {
    const cached = registrars.current.get(id);
    if (cached !== undefined) return cached;
    const assign = (element: HTMLElement | null): void => {
      if (element === null) cardElements.current.delete(id);
      else cardElements.current.set(id, element);
    };
    registrars.current.set(id, assign);
    return assign;
  }, []);

  return { cardElements, registerCard };
}

export interface ShelfScrollOptions {
  focusedId: string | null;
  /** The identity of what is painted: a section that appears above the card moves it down the page. */
  sectionsKey: string;
  /** The card registry's map — a ref, so it is stable and the pass runs on a ring move, not a render. */
  cardElements: MutableRefObject<Map<string, HTMLElement>>;
  scroller: RefObject<HTMLElement | null>;
}

/** Focus the ring's card and scroll the page the exact delta that fits it inside the band. */
export function useShelfScroll(options: ShelfScrollOptions): void {
  const { focusedId, sectionsKey, cardElements, scroller } = options;
  const wasSearching = useRef(false);
  const preSearchScrollTop = useRef<number | null>(null);
  const didInitial = useRef(false);

  /* S54 item 5: leaving the search restores the scroll position it took over — remember it when
   * the search wall appears (`search:` heads the key), put it back when the shelves return. */
  useEffect(() => {
    const searching = sectionsKey.startsWith('search:');
    const page = scroller.current;
    if (searching && !wasSearching.current && page !== null) {
      preSearchScrollTop.current = page.scrollTop;
    }
    if (
      !searching &&
      wasSearching.current &&
      page !== null &&
      preSearchScrollTop.current !== null
    ) {
      page.scrollTop = preSearchScrollTop.current;
    }
    wasSearching.current = searching;
  }, [sectionsKey, scroller]);

  useEffect(() => {
    if (focusedId === null) return;
    if (!didInitial.current) {
      didInitial.current = true;
      const coarse =
        typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches === true;
      if (coarse) return;
    }
    /*
     * A field owns the focus while it has it (T66 §2): the rail's search is a field, and the shelf
     * repaints itself under a query — stealing the caret mid-word would stop the search dead.
     *
     * The bar owns it the same way (operator's v7 defect 6): once the ring is up there, a data change
     * that repaints the wall must not pull the focus back onto a card the viewer already left.
     */
    if (isTypingTarget(document.activeElement)) return;
    if (document.activeElement?.closest('[data-tv-topnav]') != null) return;

    const element = cardElements.current.get(focusedId);
    if (element === undefined) return;
    element.focus({ preventScroll: true });

    const page = scroller.current;
    if (page === null) return;
    const rect = element.getBoundingClientRect();
    // No layout at all (jsdom, or a card that is not painted yet): nothing to measure, nothing to do.
    if (rect.height <= 0) return;
    const delta = scrollDeltaFor(rect, bandOf(page));
    if (delta === 0) return;
    if (typeof page.scrollBy === 'function') page.scrollBy({ top: delta, behavior: 'auto' });
    // `sectionsKey` is a dependency on purpose: a section that appears above the focused card moves
    // it down the page, and the scroll has to follow even though the stop itself did not change.
  }, [focusedId, sectionsKey, cardElements, scroller]);
}
