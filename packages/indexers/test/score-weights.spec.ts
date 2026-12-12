import { describe, expect, it } from 'vitest';

import { DEFAULT_SCORE_PROFILE, DEFAULT_SCORING_WEIGHTS } from '../src/profile.js';
import { halveWeightFor, seederWeight, weightFor } from '../src/score/weights.js';
import { DEFAULT_VALUE_SETS } from '../src/values.js';

/** Unit coverage for the point lookups: one criterion, its halved per-row price, and the bands. */

describe('weightFor', () => {
  it('reads the points of a value from the profile', () => {
    expect(weightFor(DEFAULT_SCORE_PROFILE, 'subs', 'ptbr')).toBe(46);
    expect(weightFor(DEFAULT_SCORE_PROFILE, 'subs', 'multi')).toBe(26);
  });

  it('is zero for a value or a set the profile no longer carries', () => {
    expect(weightFor(DEFAULT_SCORE_PROFILE, 'subs', 'nope')).toBe(0);
    expect(weightFor(DEFAULT_SCORE_PROFILE, 'nope', 'ptbr')).toBe(0);
  });
});

describe('halveWeightFor', () => {
  it('prices one row at half, rounded toward zero', () => {
    expect(halveWeightFor(DEFAULT_SCORE_PROFILE, 'subs', 'multi')).toBe(13);
    expect(halveWeightFor(DEFAULT_SCORE_PROFILE, 'subs', 'ptbr')).toBe(23);
  });
});

describe('seederWeight', () => {
  it.each([
    [50, 22],
    [10, 12],
    [1, 4],
    [0, 0],
  ])('%s seeders → %s points', (seeders, points) => {
    expect(seederWeight(seeders, DEFAULT_VALUE_SETS, DEFAULT_SCORING_WEIGHTS)).toBe(points);
  });

  it('pays nothing when the torrent does not report a count', () => {
    expect(seederWeight(null, DEFAULT_VALUE_SETS, DEFAULT_SCORING_WEIGHTS)).toBe(0);
  });
});
