import { describe, expect, it } from 'vitest';
import type { AttributeSet, ScoringProfile } from '../../api/scoring';
import { toForm } from './form';
import {
  withAddedRule,
  withAddedSet,
  withAppendedTier,
  withProfileFields,
  withRule,
  withRuleLabel,
  withRulePatterns,
  withRuleTokens,
  withRuleWeight,
  withSeederMax,
  withSeederMin,
  withSeederWeight,
  withSet,
  withoutRule,
  withoutSeederTier,
  withoutSet,
} from './profileOps';

const subs: AttributeSet = {
  id: 'subs',
  label: 'Legendas',
  keyPrefix: 'subs',
  values: [
    { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
    { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
  ],
};

const audio: AttributeSet = {
  id: 'audio',
  label: 'Áudio',
  values: [{ id: 'jpn', label: 'Japonês', patterns: ['/\\bjpn\\b/i'], weight: 6 }],
};

const profile: ScoringProfile = {
  required: ['a'],
  preferred: [],
  rejected: [],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: {
    sets: [subs, audio],
    seederTiers: [
      { minSeeders: 10, weight: 6 },
      { minSeeders: 1, weight: 2 },
    ],
  },
  categories: ['1_3'],
  weights: { subsPtbr: 30, audioJpn: 6, seeders10: 6, seeders1: 2 },
};

const form = () => toForm(profile);

describe('withSet', () => {
  it('replaces one criterion by id and leaves the others alone', () => {
    const next = withSet(form(), 'subs', (set) => ({ ...set, label: 'Legendas ' }));
    expect(next.values.sets.map((set) => set.label)).toEqual(['Legendas ', 'Áudio']);
    expect(next.values.sets[1]).toBe(audio);
  });

  it('returns the same profile when the criterion or the update is missing', () => {
    const current = form();
    expect(withSet(current, 'missing', (set) => set)).toBe(current);
    expect(withSet(current, 'subs', () => null)).toBe(current);
  });
});

describe('withRule', () => {
  it('replaces one value by position', () => {
    const next = withRule(form(), 'subs', 1, (rule) => ({ ...rule, label: 'Sem sinal!' }));
    expect(next.values.sets[0]?.values[1]?.label).toBe('Sem sinal!');
  });

  it('ignores a position the criterion does not have', () => {
    const current = form();
    expect(withRule(current, 'subs', 9, (rule) => rule)).toBe(current);
  });
});

describe('withRuleLabel', () => {
  it('keeps the id of a saved value and derives it for a new one', () => {
    const saved = withRuleLabel(form(), 'audio', 0, 'Japonês (dub)', new Set(['jpn']));
    expect(saved.values.sets[1]?.values[0]?.id).toBe('jpn');
    const added = withRuleLabel(form(), 'audio', 0, 'Japonês Dub', new Set());
    expect(added.values.sets[1]?.values[0]?.id).toBe('japones-dub');
  });
});

describe('withRulePatterns and withRuleTokens', () => {
  it('writes title patterns as given', () => {
    const next = withRulePatterns(form(), 'subs', 0, ['/pt/i']);
    expect(next.values.sets[0]?.values[0]?.patterns).toEqual(['/pt/i']);
  });

  it('writes marks and drops them, with the patterns, when the last one is removed', () => {
    const marked = withRuleTokens(form(), 'subs', 0, ['ptbr', 'multi']);
    expect(marked.values.sets[0]?.values[0]?.tokens).toEqual(['ptbr', 'multi']);
    const cleared = withRuleTokens(marked, 'subs', 0, []);
    const rule = cleared.values.sets[0]?.values[0];
    expect(rule?.tokens).toBeUndefined();
    expect(rule?.patterns).toEqual([]);
  });
});

describe('withRuleWeight', () => {
  it('prices a saved value through its weight key', () => {
    const next = withRuleWeight(form(), 'subs', 1, -100, new Set(['ptbr', 'unknown']));
    expect(next.weights['subsUnknown']).toBe(-100);
    expect(next.values.sets[0]?.values[1]?.weight).toBe(0);
  });

  it('writes the weight on a new keyless value', () => {
    const added = withAddedRule(form(), 'audio');
    const index = added.values.sets[1]!.values.length - 1;
    const next = withRuleWeight(added, 'audio', index, 40, new Set(['jpn']));
    expect(next.weights['audioNovo']).toBeUndefined();
    expect(next.values.sets[1]?.values[index]?.weight).toBe(40);
  });

  it('ignores a row that does not exist', () => {
    const current = form();
    expect(withRuleWeight(current, 'subs', 9, 1, new Set())).toBe(current);
  });
});

describe('withoutRule', () => {
  it('removes the row and the weight key it named', () => {
    const next = withoutRule(form(), 'subs', 0);
    expect(next.values.sets[0]?.values.map((rule) => rule.id)).toEqual(['unknown']);
    expect(next.weights['subsPtbr']).toBeUndefined();
  });
});

describe('withAddedRule', () => {
  it('keeps the matcherless fallback last', () => {
    const next = withAddedRule(form(), 'subs');
    expect(next.values.sets[0]?.values.map((rule) => rule.id)).toEqual(['ptbr', 'novo', 'unknown']);
  });

  it('appends when the last value is not a fallback', () => {
    const next = withAddedRule(form(), 'audio');
    expect(next.values.sets[1]?.values.map((rule) => rule.id)).toEqual(['jpn', 'novo']);
  });

  it('starts a description value with one mark', () => {
    const described: AttributeSet = { ...subs, source: 'description' };
    const start = toForm({ ...profile, values: { sets: [described], seederTiers: [] } });
    const next = withAddedRule(start, 'subs');
    expect(next.values.sets[0]?.values[1]?.tokens).toEqual(['ptbr']);
  });
});

describe('withoutSet', () => {
  it('drops the criterion and every weight key of its values', () => {
    const next = withoutSet(form(), 'audio');
    expect(next.values.sets.map((set) => set.id)).toEqual(['subs']);
    expect(next.weights['audioJpn']).toBeUndefined();
    expect(next.weights['subsPtbr']).toBe(30);
  });
});

describe('withAddedSet', () => {
  it('appends a criterion and refuses a duplicate id', () => {
    const next = withAddedSet(form(), 'fonte', 'Fonte', 'title');
    expect(next.values.sets.map((set) => set.id)).toEqual(['subs', 'audio', 'fonte']);
    expect(withAddedSet(next, 'fonte', 'Fonte', 'title')).toBe(next);
  });
});

describe('withProfileFields', () => {
  it('patches the top-level fields without touching the lists', () => {
    const current = form();
    const next = withProfileFields(current, { preferPtbr: false, maxSizeGb: 2 });
    expect(next.preferPtbr).toBe(false);
    expect(next.maxSizeGb).toBe(2);
    expect(next.values).toBe(current.values);
  });
});

describe('seeder operations', () => {
  it('appends a band', () => {
    const next = withAppendedTier(form(), { minSeeders: 100, maxSeeders: 199, weight: 0 });
    expect(next.values.seederTiers.at(-1)).toEqual({ minSeeders: 100, maxSeeders: 199, weight: 0 });
  });

  it('writes the weight on the key of a saved band and on the band of a new one', () => {
    const saved = withSeederWeight(form(), 0, 9, true);
    expect(saved.weights['seeders10']).toBe(9);
    expect(saved.values.seederTiers[0]?.weight).toBe(6);
    const added = withSeederWeight(form(), 0, 9, false);
    expect(added.values.seederTiers[0]?.weight).toBe(9);
    expect(added.weights['seeders10']).toBe(6);
  });

  it('carries the saved weight when a saved band minimum moves', () => {
    const next = withSeederMin(form(), 0, 20, { minSeeders: 10, weight: 6 });
    expect(next.values.seederTiers[0]).toEqual({
      minSeeders: 20,
      maxSeeders: undefined,
      weight: 6,
    });
  });

  it('keeps the band own weight when it has no saved counterpart', () => {
    const next = withSeederMin(form(), 0, 20, undefined);
    expect(next.values.seederTiers[0]?.weight).toBe(6);
  });

  it('clears the ceiling when the maximum is zero', () => {
    const closed = withAppendedTier(form(), { minSeeders: 100, maxSeeders: 199, weight: 0 });
    const next = withSeederMax(closed, 2, 0);
    expect(next.values.seederTiers[2]).toEqual({ minSeeders: 100, weight: 0 });
  });

  it('removes a band and its key', () => {
    const next = withoutSeederTier(form(), 0);
    expect(next.values.seederTiers.map((tier) => tier.minSeeders)).toEqual([1]);
    expect(next.weights['seeders10']).toBeUndefined();
  });
});
