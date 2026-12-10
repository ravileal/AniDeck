import { describe, expect, it } from 'vitest';
import { rowColumnsIn, rowColumnsOf } from './columns';

/**
 * The line width of a carousel row. A painted row is one line, so every card counts; jsdom has no
 * layout at all, and a row is still one line **by definition** — the answer the ring needs there is
 * «all of them», which is what makes ←/→ walk the row and ↑/↓ cross sections in the suite.
 */
const card = (painted: boolean, offsetTop = 0): HTMLElement => {
  const element = document.createElement('button');
  element.getBoundingClientRect = () =>
    ({
      width: painted ? 210 : 0,
      height: painted ? 315 : 0,
      top: 0,
      left: 0,
      right: painted ? 210 : 0,
      bottom: painted ? 315 : 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  Object.defineProperty(element, 'offsetTop', { value: offsetTop, configurable: true });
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
    expect(rowColumnsOf([card(true, 0), card(true, 0), card(true, 330)])).toBe(2);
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
