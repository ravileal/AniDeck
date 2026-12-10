/**
 * The line the ring is on: which tiles of a section share the focused card's row.
 *
 * The wall dims the line around the ring instead of dimming whole sections, so the arithmetic is
 * one question — "is this card on the focused card's line?" — answerable without React and without
 * the DOM. The column count comes from `useShelfGrids` (measured off the painted grid), so the same
 * function follows the stylesheet's breakpoints and a resize needs no invalidation.
 */

/** One card of a section, as far as the line cares: its ring stop. */
export interface LineCard {
  id: string;
}

/**
 * The ids of the focused card's **line** siblings — every card on the same row of the grid, except
 * the focused one itself.
 *
 * Returns an empty set when no card is focused, when the focused id is not in this section, and
 * while the grid has not been measured (a TV paints the first frame before `grid-template-columns`
 * resolves). Never throws on a column count of zero or a fraction: a line always holds one card,
 * the same floor the ring applies.
 */
export function dimmedIds(
  cards: readonly LineCard[],
  focusedId: string | null,
  columns: number,
): ReadonlySet<string> {
  if (focusedId === null) return new Set();
  const focusedIndex = cards.findIndex((card) => card.id === focusedId);
  if (focusedIndex < 0) return new Set();

  const width = Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;
  const line = Math.floor(focusedIndex / width);

  const ids = new Set<string>();
  cards.forEach((card, index) => {
    if (index !== focusedIndex && Math.floor(index / width) === line) ids.add(card.id);
  });
  return ids;
}
