import type { MutableRefObject, RefObject } from 'react';
import { useShelfScroll } from './useShelfCards';
import { useShelfRowScroll } from './useShelfRowScroll';

/**
 * The page's two scroll passes, as one: down the page, and across the row.
 *
 * They are different questions — the vertical one keeps a card inside the page's band, the
 * horizontal one slides the carousel so the card is whole between the row's margins — but they are
 * always driven by the same event (the ring moved) and the page only ever arms both. Wrapping them
 * here keeps the composition root from growing a second pair of props and lets each pass keep its
 * own file.
 */
export interface ShelfScrollPassesOptions {
  focusedId: string | null;
  /** The identity of what is painted: a section that appears above the card moves it down. */
  sectionsKey: string;
  cardElements: MutableRefObject<Map<string, HTMLElement>>;
  /** The page's own scrollport (`.tv-home`). */
  scroller: RefObject<HTMLElement | null>;
}

export function useShelfScrollPasses(options: ShelfScrollPassesOptions): void {
  const { focusedId, sectionsKey, cardElements, scroller } = options;
  useShelfScroll({ focusedId, sectionsKey, cardElements, scroller });
  useShelfRowScroll({ focusedId, cardElements });
}
