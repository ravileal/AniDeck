import { describe, expect, it } from 'vitest';
import { rowScrollDeltaFor, rowScrollPlan } from './rowScroll';

/**
 * The carousel's horizontal pass, as arithmetic: the three cases the vertical pass already states,
 * on the other axis, plus the two answers that keep a row from starting an animation that moves
 * nothing (a card already whole) or from sliding at all under reduced motion.
 */
describe('rowScrollDeltaFor', () => {
  const band = { left: 64, right: 1856 };

  it('keeps a card that is already whole between the margins', () => {
    expect(rowScrollDeltaFor({ left: 64, right: 274 }, band)).toBe(0);
    expect(rowScrollDeltaFor({ left: 300, right: 510 }, band)).toBe(0);
    expect(rowScrollDeltaFor({ left: 1646, right: 1856 }, band)).toBe(0);
  });

  it('slides right by the overshoot of a card cut on the left', () => {
    expect(rowScrollDeltaFor({ left: 40, right: 250 }, band)).toBe(-24);
    expect(rowScrollDeltaFor({ left: -120, right: 90 }, band)).toBe(-184);
  });

  it('slides left by the overshoot of a card cut on the right', () => {
    expect(rowScrollDeltaFor({ left: 1700, right: 1910 }, band)).toBe(54);
  });

  it('aligns the leading edge of a card wider than the window', () => {
    expect(rowScrollDeltaFor({ left: 300, right: 2200 }, band)).toBe(236);
  });

  it('answers nothing without a measurable window', () => {
    expect(rowScrollDeltaFor({ left: 0, right: 210 }, { left: 500, right: 500 })).toBe(0);
    expect(rowScrollDeltaFor({ left: 0, right: 210 }, { left: 300, right: 100 })).toBe(0);
  });
});

describe('rowScrollPlan', () => {
  const band = { left: 64, right: 1856 };

  it('does not plan a move when the card is already whole', () => {
    expect(rowScrollPlan({ left: 300, right: 510 }, band, false)).toBeNull();
  });

  it('slides by default and places the card under reduced motion', () => {
    expect(rowScrollPlan({ left: 1700, right: 1910 }, band, false)).toEqual({
      delta: 54,
      behavior: 'smooth',
    });
    expect(rowScrollPlan({ left: 1700, right: 1910 }, band, true)).toEqual({
      delta: 54,
      behavior: 'auto',
    });
  });
});
