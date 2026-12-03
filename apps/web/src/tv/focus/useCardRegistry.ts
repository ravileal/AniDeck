import { useCallback, useRef } from 'react';
import type { UseTvFocusOptions } from './types';
import type { CardRegistry, FocusableCard } from './cardRegistry';
import { boxOf, columnsForRow } from './cardRegistry';

export type { CardRegistry, FocusableCard } from './cardRegistry';

/**
 * The card registry: the only place the ring touches real elements.
 *
 * Card elements live in a map keyed `row:index` because the ring needs the real element for
 * `focus()`, for the column measurement and for the scroll — a `useState` per card would re-render
 * all N of them on every key. The ref callbacks are cached per stop for the same reason: React calls
 * `null` then the element on every re-render, and a fresh closure each time would empty the registry
 * between the two calls. The two readings over that map (`columnsForRow`, `boxOf`) live in
 * `cardRegistry`, so this file only wires them to callbacks.
 */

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
    (row: number): number => columnsForRow(cards.current, rows, columns, row),
    [columns, rows],
  );

  const cardAt = useCallback(
    (row: number, index: number): FocusableCard | undefined => cards.current.get(`${row}:${index}`),
    [],
  );

  const boxAt = useCallback((row: number, index: number) => {
    const card = cards.current.get(`${row}:${index}`);
    return card === undefined ? null : boxOf(card);
  }, []);

  return { registerCard, columnsFor, cardAt, boxAt };
}
