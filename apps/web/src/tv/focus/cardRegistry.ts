import type { UseTvFocusOptions } from './types';
import type { StopBox } from './band';
import { normaliseColumns } from './geometry';
import { measureColumns } from './measure';

/**
 * The registry's two readings, outside the hook.
 *
 * `useCardRegistry` owns the map of live elements; these pure functions turn that map into the two
 * answers the ring asks for — how wide a row really is, and where a stop was painted. Keeping them
 * here is what lets the hook stay a hook: it registers refs and returns callbacks, and the rules
 * about what a card *is* are values that can be read (and tested) without React.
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

/**
 * The column count of one row: the caller's number or reader when it declared one, otherwise what
 * the painted cards say (`measureColumns`, which reads the grid the sheet declared).
 */
export function columnsForRow(
  cards: ReadonlyMap<string, FocusableCard>,
  rows: readonly number[],
  columns: UseTvFocusOptions['columns'],
  row: number,
): number {
  if (typeof columns === 'number') return normaliseColumns(columns);
  if (typeof columns === 'function') return normaliseColumns(columns(row));
  const shelf: Element[] = [];
  const count = rows[row] ?? 0;
  for (let index = 0; index < count; index += 1) {
    const card = cards.get(`${row}:${index}`);
    if (card !== undefined) shelf.push(card as unknown as Element);
  }
  return measureColumns(shelf);
}

/** The box a registered card was painted at; the registry has already checked that it exists. */
export function boxOf(card: FocusableCard): StopBox {
  const rect = card.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}
