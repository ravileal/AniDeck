import { useCallback, useRef } from 'react';
import type { UseTvFocusOptions } from './types';
import { normaliseColumns } from './geometry';
import type { StopBox } from './geometry';
import { measureColumns } from './measure';

/**
 * The card registry: the only place the ring touches real elements.
 *
 * Card elements live in a map keyed `row:index` because the ring needs the real element for
 * `focus()`, for the column measurement and for the scroll — a `useState` per card would re-render
 * all N of them on every key. The ref callbacks are cached per stop for the same reason: React calls
 * `null` then the element on every re-render, and a fresh closure each time would empty the registry
 * between the two calls.
 */

/** The bits of an element the ring needs; a narrow type so jsdom's partial layout is not fought. */
export interface FocusableCard {
  focus: (options?: { preventScroll?: boolean }) => void;
  closest: (selector: string) => Element | null;
  offsetLeft: number;
  offsetWidth: number;
  /** The painted box, which is what a crossing between two rows is judged by (0×0 without layout). */
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
}

export interface CardRegistry {
  /** Ref callback for a card: it is how the ring finds the element to focus and measure. */
  registerCard: (row: number, index: number) => (element: HTMLElement | null) => void;
  /**
   * The column count of one row: the caller's number or reader when it declared one, otherwise what
   * the painted cards say.
   */
  columnsFor: (row: number) => number;
  /** The painted element at a stop, when it exists. */
  cardAt: (row: number, index: number) => FocusableCard | undefined;
  /**
   * The box the browser painted for a stop, in viewport coordinates; `null` when the stop is not
   * registered. This is what a crossing between two rows is judged by (`stopMap`): which tab sits
   * over this poster, which episode sits beside this button.
   */
  boxAt: (row: number, index: number) => StopBox | null;
}

export function useCardRegistry(
  rows: readonly number[],
  columns: UseTvFocusOptions['columns'],
): CardRegistry {
  const cards = useRef(new Map<string, FocusableCard>());
  const refCache = useRef(new Map<string, (element: HTMLElement | null) => void>());

  const registerCard = useCallback((row: number, index: number) => {
    const key = `${row}:${index}`;
    const cached = refCache.current.get(key);
    if (cached !== undefined) return cached;
    // A stable ref per stop: React calls `null` then the element on every re-render, and a fresh
    // closure each time would empty the registry between the two calls.
    const assign = (element: HTMLElement | null): void => {
      if (element === null) cards.current.delete(key);
      else cards.current.set(key, element);
    };
    refCache.current.set(key, assign);
    return assign;
  }, []);

  const columnsFor = useCallback(
    (row: number): number => {
      if (typeof columns === 'number') return normaliseColumns(columns);
      if (typeof columns === 'function') return normaliseColumns(columns(row));
      const shelf: Element[] = [];
      const count = rows[row] ?? 0;
      for (let index = 0; index < count; index += 1) {
        const card = cards.current.get(`${row}:${index}`);
        if (card !== undefined) shelf.push(card as unknown as Element);
      }
      return measureColumns(shelf);
    },
    [columns, rows],
  );

  const cardAt = useCallback(
    (row: number, index: number): FocusableCard | undefined => cards.current.get(`${row}:${index}`),
    [],
  );

  const boxAt = useCallback((row: number, index: number): StopBox | null => {
    const card = cards.current.get(`${row}:${index}`);
    if (card === undefined) return null;
    const rect = card.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  }, []);

  return { registerCard, columnsFor, cardAt, boxAt };
}
