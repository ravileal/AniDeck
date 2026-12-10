import { describe, expect, it } from 'vitest';
import { dimmedIds } from './line';

/**
 * The line arithmetic, alone: which tiles share the focused card's row. The wall's suite proves the
 * screen paints the result; this proves the rule with no React and no DOM.
 */

const cards = (count: number): { id: string }[] =>
  Array.from({ length: count }, (_, index) => ({ id: `series:${String(index + 1)}` }));

describe('dimmedIds', () => {
  it('returns the rest of the focused line and nothing from the other lines', () => {
    // 3 columns, 8 cards: lines are 1..3, 4..6, 7..8.
    expect([...dimmedIds(cards(8), 'series:1', 3)]).toEqual(['series:2', 'series:3']);
    expect([...dimmedIds(cards(8), 'series:2', 3)]).toEqual(['series:1', 'series:3']);
    expect([...dimmedIds(cards(8), 'series:5', 3)]).toEqual(['series:4', 'series:6']);
    // The short last line holds one sibling: the card next to the ring.
    expect([...dimmedIds(cards(8), 'series:8', 3)]).toEqual(['series:7']);
  });

  it('never includes the focused card itself', () => {
    for (const focused of ['series:1', 'series:3', 'series:4', 'series:8']) {
      expect(dimmedIds(cards(8), focused, 3).has(focused)).toBe(false);
    }
  });

  it('dims nobody when there is no focus, or the focus is not in this section', () => {
    expect(dimmedIds(cards(8), null, 3).size).toBe(0);
    expect(dimmedIds(cards(8), 'search:99', 3).size).toBe(0);
  });

  it('floors a missing or fractional column count to a line of one', () => {
    // An unmeasured grid paints every card on its own line: no sibling is dimmed by accident.
    for (const columns of [0, -1, Number.NaN, 1.7]) {
      expect(dimmedIds(cards(4), 'series:1', columns).size, `columns: ${String(columns)}`).toBe(0);
    }
  });
});
