import { describe, expect, it } from 'vitest';
import { ROW_SLIDE_MS, easeOutCubic } from './slide';

/**
 * The slide's timing, as values. jsdom has no frames to count, so the curve is what is measured
 * here: it must start at 0, end exactly at 1 (a tween that stops short leaves the card cut) and
 * never overshoot; the page's suite proves the reduced-motion path takes the one-assignment branch.
 */
describe('easeOutCubic', () => {
  it('starts at 0, ends at 1 and clamps both sides', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(-3)).toBe(0);
    expect(easeOutCubic(4)).toBe(1);
  });

  it('is most of the way there in the first half, and never runs backwards', () => {
    const samples = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map(easeOutCubic);
    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index] as number).toBeGreaterThanOrEqual(samples[index - 1] as number);
    }
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
  });

  it('stays inside the 220–260 ms the design pinned', () => {
    expect(ROW_SLIDE_MS).toBeGreaterThanOrEqual(220);
    expect(ROW_SLIDE_MS).toBeLessThanOrEqual(260);
  });
});
