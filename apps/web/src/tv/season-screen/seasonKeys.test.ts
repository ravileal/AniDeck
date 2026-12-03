import { describe, expect, it } from 'vitest';
import { seasonKeyAction } from './seasonKeys';
import type { SeasonKeyInput } from './seasonKeys';

/**
 * The season screen's capture-phase grammar. The one press it must *not* claim is the one made
 * inside the rail: those items are buttons with their own listener (`railKeys`), and a screen that
 * answered them too measured OK on «Biblioteca» opening the first poster instead of the shelf —
 * the same guard the shelf states with `shelfPressOf`.
 */

const base = (overrides: Partial<SeasonKeyInput> = {}): SeasonKeyInput => ({
  key: 'ArrowLeft',
  addIndex: null,
  focused: { row: 2, index: 0 },
  gridRow: 2,
  tileCount: 6,
  hasRail: true,
  canAdd: () => true,
  columnsOf: () => 3,
  ...overrides,
});

const railItem = (): Element => {
  const rail = document.createElement('aside');
  rail.setAttribute('data-tv-rail', '');
  const item = document.createElement('button');
  item.textContent = 'Biblioteca';
  rail.appendChild(item);
  document.body.appendChild(rail);
  return item;
};

describe('seasonKeyAction and the rail', () => {
  it('leaves every press made inside the rail to the rail', () => {
    const target = railItem();
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape']) {
      expect(seasonKeyAction(base({ key, target }))).toBeNull();
    }
    target.parentElement?.remove();
  });

  it('still hands the wall’s left edge over when the press is the wall’s', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft' }))).toEqual({ kind: 'rail', line: 0 });
  });

  it('ignores a target that is not an element (a synthetic press)', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft', target: null }))).toEqual({
      kind: 'rail',
      line: 0,
    });
  });
});
