import { describe, expect, it } from 'vitest';

import { DEFAULT_SCORING_WEIGHTS, mergeScoringWeights } from '../src/profile/rules.js';
import { DEFAULT_VALUE_SETS, createScoringValueSets, type AttributeRule } from '../src/values.js';

/** Unit coverage for the weight table: derivation, patch merge and the shrink of a removed value. */

const rule = (id: string, weight: number, patterns: string[] = [id]): AttributeRule => ({
  id,
  patterns,
  weight,
});

describe('DEFAULT_SCORING_WEIGHTS', () => {
  it('derives the shipped policy from the default value sets', () => {
    expect(DEFAULT_SCORING_WEIGHTS.subsPtbr).toBe(30);
    expect(DEFAULT_SCORING_WEIGHTS.subsRaw).toBe(-100);
    expect(DEFAULT_SCORING_WEIGHTS.seeders50).toBe(22);
    expect(DEFAULT_SCORING_WEIGHTS.preferredGroup).toBe(20);
  });
});

describe('mergeScoringWeights', () => {
  it('keeps every base point the patch does not name', () => {
    const merged = mergeScoringWeights(DEFAULT_SCORING_WEIGHTS, { subsEng: 9 });
    expect(merged.subsEng).toBe(9);
    expect(merged.subsPtbr).toBe(30);
    expect(merged.trusted).toBe(5);
  });

  it('seeds a value added to the set with the weight the rule carries', () => {
    const sets = DEFAULT_VALUE_SETS.sets.map((set) =>
      set.id === 'codec' ? { ...set, values: [...set.values, rule('vvc', 7)] } : set,
    );
    const values = createScoringValueSets(sets, DEFAULT_VALUE_SETS.seederTiers);
    const merged = mergeScoringWeights(DEFAULT_SCORING_WEIGHTS, {}, values) as Record<
      string,
      number | undefined
    >;
    expect(merged['codecVvc']).toBe(7);
  });

  it('drops the key of a value removed from the set', () => {
    const sets = DEFAULT_VALUE_SETS.sets.map((set) =>
      set.id === 'codec' ? { ...set, values: set.values.filter((v) => v.id !== 'av1') } : set,
    );
    const values = createScoringValueSets(sets, DEFAULT_VALUE_SETS.seederTiers);
    const merged = mergeScoringWeights(DEFAULT_SCORING_WEIGHTS, { codecAv1: 99 }, values);
    expect(merged['codecAv1']).toBeUndefined();
  });
});
