import { describe, expect, it } from 'vitest';
import { clampIndex, cycleIndex } from './pager';

/**
 * The band's pager, as arithmetic. The page's suite pages a four-entry band with real key presses;
 * this states the same rules as numbers, including the two that only happen on a live screen: an
 * index left behind by a list that shrank, and a band with one entry.
 */
describe('clampIndex', () => {
  it('floors into the list and answers 0 for a list that holds nothing', () => {
    expect(clampIndex(0, 4)).toBe(0);
    expect(clampIndex(3, 4)).toBe(3);
    expect(clampIndex(9, 4)).toBe(3);
    expect(clampIndex(-2, 4)).toBe(0);
    expect(clampIndex(1.8, 4)).toBe(1);
    expect(clampIndex(0, 0)).toBe(0);
    expect(clampIndex(0, Number.NaN)).toBe(0);
    expect(clampIndex(Number.NaN, 4)).toBe(0);
  });
});

describe('cycleIndex', () => {
  it('walks the neighbour and wraps at both ends', () => {
    expect(cycleIndex(0, 4, 1)).toBe(1);
    expect(cycleIndex(1, 4, 1)).toBe(2);
    expect(cycleIndex(3, 4, 1)).toBe(0);
    expect(cycleIndex(0, 4, -1)).toBe(3);
    expect(cycleIndex(2, 4, -1)).toBe(1);
  });

  it('clamps a stale index before stepping, so a shrunk list lands on a real entry', () => {
    // The viewer stood on entry 3; the list shrank to 2 while the press was in flight. The stale
    // index is clamped to the last real entry first, and the press steps from there.
    expect(cycleIndex(3, 2, -1)).toBe(0);
    expect(cycleIndex(3, 2, 1)).toBe(0);
    expect(cycleIndex(9, 3, 1)).toBe(0);
    expect(cycleIndex(9, 3, -1)).toBe(1);
  });

  it('does not move a band with one entry, or none', () => {
    expect(cycleIndex(0, 1, 1)).toBe(0);
    expect(cycleIndex(0, 1, -1)).toBe(0);
    expect(cycleIndex(0, 0, 1)).toBe(0);
    expect(cycleIndex(0, 0, -1)).toBe(0);
  });
});
