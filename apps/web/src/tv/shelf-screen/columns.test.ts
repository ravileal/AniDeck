import { describe, expect, it } from 'vitest';
import { rowColumnsIn, rowColumnsOf } from './columns';

/**
 * The line width of one shelf. A painted carousel is one line, so every card counts; a wall's first
 * line is what ↑/↓ steps by. jsdom has no layout at all, and a row is still one line **by
 * definition** — the answer the ring needs there is «all of them», which is what makes ←/→ walk the
 * row and ↑/↓ cross sections in the suite.
 *
 * The `top` a card is given here is the rect top: since the wall each card lives in its own
 * positioned slot and every `offsetTop` is 0, so the rect is the only measurement that separates
 * the lines.
 */
const card = (painted: boolean, top = 0): HTMLElement => {
  const element = document.createElement('button');
  element.getBoundingClientRect = () =>
    ({
      width: painted ? 210 : 0,
      height: painted ? 315 : 0,
      top: painted ? top : 0,
      left: 0,
      right: painted ? 210 : 0,
      bottom: painted ? top + 315 : 0,
      x: 0,
      y: painted ? top : 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return element;
};

describe('rowColumnsOf', () => {
  it('answers one for an empty row', () => {
    expect(rowColumnsOf([])).toBe(1);
  });

  it('counts every card of an unpainted row — a carousel is one line by definition', () => {
    expect(rowColumnsOf([card(false), card(false), card(false)])).toBe(3);
  });

  it('counts the cards the browser painted on the first line', () => {
    expect(rowColumnsOf([card(true), card(true), card(true)])).toBe(3);
    // A row that wrapped at a narrow width: only the first line is the line.
    expect(rowColumnsOf([card(true, 0), card(true, 0), card(true, 401)])).toBe(2);
    // A wall: seven posters per line, the eighth already one line down.
    const wall = Array.from({ length: 9 }, (_, index) => card(true, index < 7 ? 0 : 401));
    expect(rowColumnsOf(wall)).toBe(7);
  });

  it('forgives the scale the ring paints on the focused card', () => {
    // `transform: scale(1.06)` on a 315px tile moves its top up by ~9px: still the same line.
    expect(rowColumnsOf([card(true, -9), card(true, 0), card(true, 0)])).toBe(3);
    // The line below is far enough to be a different line.
    expect(rowColumnsOf([card(true, -9), card(true, 0), card(true, 401)])).toBe(2);
  });
});

describe('rowColumnsIn', () => {
  it('reads the cards under a registered row, and answers one without a row', () => {
    const row = document.createElement('div');
    const first = card(true);
    first.setAttribute('data-tv-card', 'true');
    const second = card(true);
    second.setAttribute('data-tv-card', 'true');
    row.append(first, second);

    expect(rowColumnsIn(row)).toBe(2);
    expect(rowColumnsIn(null)).toBe(1);
  });
});
