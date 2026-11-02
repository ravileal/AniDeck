import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_SCORING_WEIGHTS,
  ScoreProfileValidationError,
  mergeScoreProfile,
  mergeScoringWeights,
  validateScoreProfile,
} from '../src/profile.js';
import { DEFAULT_VALUE_SETS, scoringWeightKeys } from '../src/values.js';

describe('DEFAULT_SCORE_PROFILE', () => {
  it('requires and prefers nothing, rejects obvious junk and prefers PT-BR', () => {
    expect(DEFAULT_SCORE_PROFILE.required).toEqual([]);
    expect(DEFAULT_SCORE_PROFILE.preferred).toEqual([]);
    expect(DEFAULT_SCORE_PROFILE.rejected).toContain('camrip');
    expect(DEFAULT_SCORE_PROFILE.rejected).toContain('watermark');
    expect(DEFAULT_SCORE_PROFILE.preferPtbr).toBe(true);
    expect(DEFAULT_SCORE_PROFILE.preferredGroups).toEqual([]);
    expect(DEFAULT_SCORE_PROFILE.aliases).toEqual([]);
    expect(DEFAULT_SCORE_PROFILE.maxSizeGb).toBeUndefined();
  });

  it('carries every weight, with the shipped policy numbers and the complete key list', () => {
    const keys = scoringWeightKeys(DEFAULT_VALUE_SETS);

    expect(DEFAULT_SCORE_PROFILE.weights).toBe(DEFAULT_SCORING_WEIGHTS);
    expect(DEFAULT_SCORING_WEIGHTS.subsPtbr).toBe(30);
    expect(DEFAULT_SCORING_WEIGHTS.res1080p).toBe(10);
    expect(DEFAULT_SCORING_WEIGHTS.subsMulti).toBe(26);
    expect(DEFAULT_SCORING_WEIGHTS.seeders50).toBe(22);
    expect(DEFAULT_SCORING_WEIGHTS.titleMatch).toBe(10);
    expect(DEFAULT_SCORING_WEIGHTS.episodePack).toBe(-6);
    expect(DEFAULT_SCORING_WEIGHTS.seasonMismatch).toBe(-10);
    expect(keys).toHaveLength(31);
    expect([...keys].sort()).toEqual(Object.keys(DEFAULT_SCORING_WEIGHTS).sort());
  });

  it('carries the value sets and the default Nyaa categories', () => {
    expect(DEFAULT_SCORE_PROFILE.values).toBe(DEFAULT_VALUE_SETS);
    expect(DEFAULT_SCORE_PROFILE.categories).toEqual(['1_3', '1_2']);
  });
});

describe('mergeScoreProfile', () => {
  it('overrides only the fields present in the patch', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { preferPtbr: false });

    expect(merged.preferPtbr).toBe(false);
    expect(merged.rejected).toEqual(DEFAULT_SCORE_PROFILE.rejected);
    expect(merged.required).toEqual([]);
  });

  it('replaces arrays instead of appending, then normalises them', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      required: [' Dual Audio ', 'dual audio', '', 'PT-BR'],
      preferredGroups: [' SubsPlease ', 'subsplease'],
    });

    expect(merged.required).toEqual(['Dual Audio', 'PT-BR']);
    expect(merged.preferredGroups).toEqual(['SubsPlease']);
  });

  it('accepts a size ceiling', () => {
    expect(mergeScoreProfile(DEFAULT_SCORE_PROFILE, { maxSizeGb: 8 }).maxSizeGb).toBe(8);
  });

  it('normalises the alias list like the other lists', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      aliases: [' Shingeki no Kyojin ', 'shingeki no kyojin', '', '/[snk]/', 'shingeki*kyojin*'],
    });

    expect(merged.aliases).toEqual(['Shingeki no Kyojin', '/[snk]/', 'shingeki*kyojin*']);
  });

  it('defaults aliases to an empty list', () => {
    expect(mergeScoreProfile(DEFAULT_SCORE_PROFILE).aliases).toEqual([]);
  });

  it('does not mutate the base profile', () => {
    const base = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { rejected: ['camrip'] });
    mergeScoreProfile(base, { rejected: ['watermark'] });

    expect(base.rejected).toEqual(['camrip']);
    expect(DEFAULT_SCORE_PROFILE.rejected).not.toEqual(['watermark']);
  });

  it('defaults both arguments', () => {
    expect(mergeScoreProfile()).toEqual({ ...DEFAULT_SCORE_PROFILE, maxSizeGb: undefined });
  });

  it('merges a partial weights patch key-by-key over the defaults', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      weights: { subsEng: 5, res1080p: 99 },
    });

    expect(merged.weights.subsEng).toBe(5);
    expect(merged.weights.res1080p).toBe(99);
    expect(merged.weights.subsPtbr).toBe(DEFAULT_SCORING_WEIGHTS.subsPtbr);
    expect(merged.weights.seasonMismatch).toBe(DEFAULT_SCORING_WEIGHTS.seasonMismatch);
    expect(DEFAULT_SCORING_WEIGHTS.subsEng).toBe(6);
  });

  it('merges weights over the base profile weights, not only the defaults', () => {
    const base = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { subsEng: 7 } });
    const merged = mergeScoreProfile(base, { weights: { episodeMatch: 4 } });

    expect(merged.weights.subsEng).toBe(7);
    expect(merged.weights.episodeMatch).toBe(4);
  });

  it('leaves weights complete when merging an empty patch', () => {
    expect(mergeScoringWeights(DEFAULT_SCORING_WEIGHTS)).toEqual(DEFAULT_SCORING_WEIGHTS);
    expect(mergeScoringWeights(DEFAULT_SCORING_WEIGHTS, {})).toEqual(DEFAULT_SCORING_WEIGHTS);
  });
});

describe('mergeScoreProfile — value sets as named sets (T12.1)', () => {
  const weightOf = (profile: { weights: unknown }, key: string): number | undefined =>
    (profile.weights as Record<string, number | undefined>)[key];

  it('drops the key of a removed value from the defaults merge', () => {
    const sets = DEFAULT_VALUE_SETS.sets.map((set) =>
      set.id === 'resolution'
        ? { ...set, values: set.values.filter((rule) => rule.id !== '480p') }
        : set,
    );
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { values: { sets } });

    expect(merged.values.sets.map((set) => set.id)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
    ]);
    expect(merged.values.resolutions.map((rule) => rule.id)).toEqual(['2160p', '1080p', '720p']);
    expect(weightOf(merged, 'res480p')).toBeUndefined();
    expect(Object.keys(merged.weights).sort()).toEqual(scoringWeightKeys(merged.values).sort());
  });

  it('replaces the sets array wholesale when the patch carries it', () => {
    const sets = [
      { id: 'subs', label: 'Legendas', keyPrefix: 'subs', values: DEFAULT_VALUE_SETS.subtitles },
      {
        id: 'resolution',
        label: 'Resolução',
        keyPrefix: 'res',
        values: [{ id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 }],
      },
    ];
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { values: { sets } });

    expect(merged.values.sets.map((set) => set.id)).toEqual(['subs', 'resolution']);
    // The aliases follow the array: a criterion the patch dropped is gone everywhere.
    expect(merged.values.codecs).toEqual([]);
    expect(merged.values.sources).toEqual([]);
    expect(weightOf(merged, 'res1440p')).toBe(40);
    expect(weightOf(merged, 'res1080p')).toBeUndefined();
  });

  it('honours a legacy set patch by replacing that set only', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: { codecs: DEFAULT_VALUE_SETS.codecs.filter((rule) => rule.id !== 'h264') },
    });

    expect(merged.values.codecs.map((rule) => rule.id)).toEqual(['av1', 'h265']);
    expect(merged.values.sets.map((set) => set.id)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
    ]);
    expect(weightOf(merged, 'codecH264')).toBeUndefined();
    expect(weightOf(merged, 'codecH265')).toBe(6);
  });

  it('keeps a survivor weight while a set is replaced wholesale', () => {
    const base = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { res1080p: 99 } });
    const merged = mergeScoreProfile(base, {
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'resolution'
            ? { ...set, values: set.values.filter((rule) => rule.id !== '720p') }
            : set,
        ),
      },
    });

    expect(weightOf(merged, 'res1080p')).toBe(99);
    expect(weightOf(merged, 'res720p')).toBeUndefined();
  });

  it('replaces categories wholesale and normalises them', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      categories: [' 1_4 ', '1_4', '1_3'],
    });

    expect(merged.categories).toEqual(['1_4', '1_3']);
    expect(DEFAULT_SCORE_PROFILE.categories).toEqual(['1_3', '1_2']);
  });

  it('keeps the weights in scoringWeightKeys order after a subtitle reorder', () => {
    const subtitles = [...DEFAULT_VALUE_SETS.subtitles].reverse();
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { values: { subtitles } });

    expect(merged.values.subtitles.map((rule) => rule.id)).toEqual([
      'unknown',
      'eng',
      'raw',
      'multi',
      'ptbr',
    ]);
    expect(scoringWeightKeys(merged.values).slice(0, 5)).toEqual([
      'subsUnknown',
      'subsEng',
      'subsRaw',
      'subsMulti',
      'subsPtbr',
    ]);
  });
});

describe('validateScoreProfile — value sets as named sets (T12.1)', () => {
  const errorsOf = (input: unknown): string[] => {
    try {
      validateScoreProfile(input);
      throw new Error('expected validateScoreProfile to throw');
    } catch (error) {
      if (error instanceof ScoreProfileValidationError) return error.errors;
      throw error;
    }
  };

  it('accepts the default profile itself', () => {
    expect(validateScoreProfile(DEFAULT_SCORE_PROFILE)).toEqual({
      ...DEFAULT_SCORE_PROFILE,
      maxSizeGb: undefined,
    });
  });

  it('converts a legacy body into the four sets with the historical prefixes', () => {
    const profile = validateScoreProfile({
      values: {
        subtitles: DEFAULT_VALUE_SETS.subtitles,
        resolutions: DEFAULT_VALUE_SETS.resolutions,
        codecs: DEFAULT_VALUE_SETS.codecs,
        sources: DEFAULT_VALUE_SETS.sources,
        seederTiers: DEFAULT_VALUE_SETS.seederTiers,
      },
    });

    expect(profile.values.sets.map((set) => [set.id, set.label, set.keyPrefix])).toEqual([
      ['subs', 'Legendas', 'subs'],
      ['resolution', 'Resolução', 'res'],
      ['codec', 'Codec', 'codec'],
      ['source', 'Fonte', 'source'],
    ]);
    expect(scoringWeightKeys(profile.values)).toEqual(scoringWeightKeys(DEFAULT_VALUE_SETS));
    expect(profile.weights).toEqual(DEFAULT_SCORING_WEIGHTS);
  });

  it('seeds the weight of a custom value from its rule', () => {
    const profile = validateScoreProfile({
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'resolution'
            ? {
                ...set,
                values: [{ id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 }],
              }
            : set,
        ),
      },
      categories: ['1_4'],
    });

    expect(profile.values.sets.map((set) => set.id)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
    ]);
    expect(profile.values.resolutions.map((rule) => rule.id)).toEqual(['1440p']);
    expect((profile.weights as Record<string, number>)['res1440p']).toBe(40);
    expect(profile.categories).toEqual(['1_4']);
  });

  it('drops the retired `reject` flag an old body still carries (T13.8)', () => {
    // A profile stored before T13.8: `raw` at 0 with the flag, which used to be the whole gate.
    const profile = validateScoreProfile({
      values: {
        sets: DEFAULT_VALUE_SETS.sets.map((set) =>
          set.id === 'subs'
            ? {
                ...set,
                values: set.values.map((rule) =>
                  rule.id === 'raw' ? { ...rule, weight: 0, reject: true } : rule,
                ),
              }
            : set,
        ),
      },
      weights: { ...DEFAULT_SCORING_WEIGHTS, subsRaw: 0 },
    });

    const raw = profile.values.sets
      .find((set) => set.id === 'subs')
      ?.values.find((rule) => rule.id === 'raw');
    // The flag is gone and the value it named is now priced out of reach: behaviour is preserved.
    expect(raw).not.toHaveProperty('reject');
    expect(profile.weights['subsRaw']).toBe(-100);
    // A junk value in the retired field is not even an error: nothing reads it.
    const tolerant = validateScoreProfile({
      values: {
        sets: [
          {
            id: 'subs',
            label: 'Legendas',
            values: [
              { id: 'raw', patterns: ['raw'], weight: -100, reject: 'yes' },
              { id: 'unknown', patterns: [], weight: 0 },
            ],
          },
        ],
      },
    });
    expect(tolerant.values.sets[0]?.values[0]).not.toHaveProperty('reject');
  });

  it('reports a non-array sets list', () => {
    expect(errorsOf({ values: { sets: 'nope' } })).toEqual(['values:sets:expected_array']);
  });

  it('reports an empty sets list', () => {
    expect(errorsOf({ values: { sets: [] } })).toEqual(['values:sets:empty']);
  });

  it('reports more than twelve criteria', () => {
    const sets = Array.from({ length: 13 }, (_, index) => ({
      id: 's' + index,
      label: 'S' + index,
      values: [{ id: 'x', patterns: ['s' + index], weight: 1 }],
    }));

    expect(errorsOf({ values: { sets } })).toEqual(['values:sets:too_many']);
  });

  it('reports every set code once, all at once', () => {
    const errors = errorsOf({
      values: {
        sets: [
          'nope',
          { id: 'bad id', label: 'Bad', values: [{ id: 'x', patterns: ['x'], weight: 1 }] },
          { id: 'a', label: '', values: [{ id: 'x', patterns: ['a'], weight: 1 }] },
          { id: 'a', label: 'A', values: [{ id: 'x', patterns: ['a'], weight: 1 }] },
          {
            id: 'b',
            label: 'B',
            keyPrefix: 'a',
            values: [{ id: 'x', patterns: ['b'], weight: 1 }],
          },
          { id: 'c', label: 'C' },
          {
            id: 'e',
            label: 'E',
            values: [
              { id: 'x', patterns: ['e'], weight: 1 },
              { id: 'x', patterns: ['e2'], weight: 1 },
            ],
          },
          { id: 'f', label: 'F', values: [{ id: 'x', patterns: ['/[/'], weight: 1 }] },
          { id: 'g', label: 'G', values: [{ id: 'x', patterns: ['g'], weight: 1.5 }] },
          { id: 'h', label: 'H', values: [{ id: 'x', patterns: ['h'], weight: 200 }] },
          {
            id: 'i',
            label: 'I',
            values: [
              { id: 'x', patterns: [], weight: 1 },
              { id: 'y', patterns: ['y'], weight: 1 },
            ],
          },
          {
            id: 'subs',
            label: 'Legendas',
            keyPrefix: 'subs',
            values: [{ id: 'ptbr', patterns: ['/pt/'], weight: 30 }],
          },
        ],
        seederTiers: [{ minSeeders: 10, weight: 1.5 }],
      },
      categories: ['nope'],
      weights: { nope: 1 },
    });

    expect(errors).toEqual([
      'values:sets:invalid_set',
      'values:sets:bad id:invalid_id',
      'values:sets:a:expected_label',
      'values:sets:a:duplicate_id',
      'values:sets:b:duplicate_prefix:a',
      'values:sets:c:empty',
      'values:sets:e:duplicate_value:x',
      'values:sets:f:x:invalid_pattern:/[/',
      'values:sets:g:x:expected_integer',
      'values:sets:h:x:out_of_range',
      'values:sets:i:fallback_must_be_last',
      'values:sets:subs:missing_fallback',
      'values:seederTiers:10:expected_integer',
      'categories:invalid:nope',
      'weights:unknown_key:nope',
    ]);
  });

  it('reports a seeder band whose maximum is below its minimum', () => {
    expect(
      errorsOf({ values: { seederTiers: [{ minSeeders: 50, maxSeeders: 10, weight: 1 }] } }),
    ).toEqual(['values:seederTiers:50:max_below_min']);
    expect(
      errorsOf({ values: { seederTiers: [{ minSeeders: 10, maxSeeders: 49.5, weight: 1 }] } }),
    ).toEqual(['values:seederTiers:10:max_expected_integer']);
  });

  it('reports a set that does not end with an unknown fallback', () => {
    const sets = [
      {
        id: 'subs',
        label: 'Legendas',
        keyPrefix: 'subs',
        values: [{ id: 'ptbr', patterns: ['/pt/'], weight: 30 }],
      },
    ];

    expect(errorsOf({ values: { sets } })).toEqual(['values:sets:subs:missing_fallback']);
  });

  it('accepts a set that ends with its fallback', () => {
    const sets = [
      {
        id: 'subs',
        label: 'Legendas',
        keyPrefix: 'subs',
        values: [
          { id: 'ptbr', patterns: ['/pt/'], weight: 30 },
          { id: 'unknown', patterns: [], weight: 0 },
        ],
      },
    ];

    const profile = validateScoreProfile({ values: { sets } });
    expect(profile.values.subtitles.map((rule) => rule.id)).toEqual(['ptbr', 'unknown']);
  });

  it('reports a fallback that is not the last value', () => {
    const sets = [
      {
        id: 'audio',
        label: 'Áudio',
        values: [
          { id: 'none', patterns: [], weight: 0 },
          { id: 'jpn', patterns: ['/jpn/'], weight: 4 },
        ],
      },
    ];

    expect(errorsOf({ values: { sets } })).toEqual(['values:sets:audio:fallback_must_be_last']);
  });

  it('rejects a weights key that no active value set derives', () => {
    expect(
      errorsOf({
        values: { sets: DEFAULT_VALUE_SETS.sets },
        weights: { res1440p: 5 },
      }),
    ).toEqual(['weights:unknown_key:res1440p']);
  });

  it('reports the seeder tier problems by minSeeders', () => {
    expect(
      errorsOf({
        values: {
          seederTiers: [
            { minSeeders: 50, weight: 9 },
            { minSeeders: 50, weight: 6 },
            { minSeeders: 3.5, weight: 2 },
            { minSeeders: 1, weight: 101 },
          ],
        },
      }),
    ).toEqual([
      'values:seederTiers:duplicate_min:50',
      'values:seederTiers:3.5:expected_integer',
      'values:seederTiers:1:out_of_range',
    ]);
  });
});

describe('validateScoreProfile', () => {
  it('merges a valid partial over the defaults', () => {
    const profile = validateScoreProfile({
      required: ['1080p'],
      preferPtbr: false,
      maxSizeGb: 12.5,
    });

    expect(profile.required).toEqual(['1080p']);
    expect(profile.preferPtbr).toBe(false);
    expect(profile.maxSizeGb).toBe(12.5);
    expect(profile.rejected).toEqual(DEFAULT_SCORE_PROFILE.rejected);
  });

  it('accepts an empty object', () => {
    expect(validateScoreProfile({})).toEqual({ ...DEFAULT_SCORE_PROFILE, maxSizeGb: undefined });
  });

  it.each([[null], [[]], ['profile'], [42]])('rejects a non-object input: %s', (input) => {
    expect(() => validateScoreProfile(input)).toThrow(ScoreProfileValidationError);
    try {
      validateScoreProfile(input);
    } catch (error) {
      expect((error as ScoreProfileValidationError).errors).toEqual(['profile:expected_object']);
    }
  });

  it('rejects a non-array list', () => {
    expect(() => validateScoreProfile({ rejected: 'camrip' })).toThrow(/rejected:expected_array/);
  });

  it('rejects empty and non-string list entries', () => {
    let caught: ScoreProfileValidationError | null = null;
    try {
      validateScoreProfile({ required: ['ok', ''], preferred: [3] });
    } catch (error) {
      caught = error as ScoreProfileValidationError;
    }

    expect(caught).toBeInstanceOf(ScoreProfileValidationError);
    expect(caught?.errors).toEqual(['required:invalid_entry', 'preferred:invalid_entry']);
    expect(caught?.message).toContain('invalid score profile');
    expect(caught?.name).toBe('ScoreProfileValidationError');
  });

  it('rejects a non-boolean preferPtbr', () => {
    expect(() => validateScoreProfile({ preferPtbr: 'yes' })).toThrow(
      /preferPtbr:expected_boolean/,
    );
  });

  it.each([[0], [-1], [Number.NaN], [Number.POSITIVE_INFINITY], ['8']])(
    'rejects an invalid maxSizeGb: %s',
    (maxSizeGb) => {
      expect(() => validateScoreProfile({ maxSizeGb })).toThrow(
        /maxSizeGb:expected_positive_number/,
      );
    },
  );

  it('accepts an alias list and keeps literal, glob and regex terms', () => {
    const profile = validateScoreProfile({
      aliases: ['Shingeki no Kyojin', 'shingeki*kyojin*', '/(aot|snk)/i'],
    });

    expect(profile.aliases).toEqual(['Shingeki no Kyojin', 'shingeki*kyojin*', '/(aot|snk)/i']);
  });

  it('rejects an alias whose regex does not compile', () => {
    let caught: ScoreProfileValidationError | null = null;
    try {
      validateScoreProfile({ aliases: ['SnK', '/[/'] });
    } catch (error) {
      caught = error as ScoreProfileValidationError;
    }

    expect(caught).toBeInstanceOf(ScoreProfileValidationError);
    expect(caught?.errors).toEqual(['aliases:invalid_pattern:/[/']);
    expect(() => validateScoreProfile({ aliases: ['/[/'] })).toThrow(/aliases:invalid_pattern/);
  });

  it('validates the alias list shape like the other lists', () => {
    expect(() => validateScoreProfile({ aliases: 'SnK' })).toThrow(/aliases:expected_array/);
    expect(() => validateScoreProfile({ aliases: ['', 3] })).toThrow(/aliases:invalid_entry/);
  });

  it('reports every problem at once', () => {
    try {
      validateScoreProfile({ required: 'nope', preferPtbr: 1, maxSizeGb: -2 });
      throw new Error('expected validateScoreProfile to throw');
    } catch (error) {
      expect((error as ScoreProfileValidationError).errors).toHaveLength(3);
    }
  });

  it('accepts a complete or partial weights object and keeps missing keys at the default', () => {
    const profile = validateScoreProfile({ weights: { subsEng: 5 } });

    expect(profile.weights.subsEng).toBe(5);
    expect(profile.weights.subsPtbr).toBe(DEFAULT_SCORING_WEIGHTS.subsPtbr);
    expect(validateScoreProfile({ weights: {} }).weights).toEqual(DEFAULT_SCORING_WEIGHTS);
  });

  it('rejects unknown weight keys', () => {
    expect(() => validateScoreProfile({ weights: { nope: 1 } })).toThrow(
      /weights:unknown_key:nope/,
    );
  });

  it('rejects non-integer weights', () => {
    expect(() => validateScoreProfile({ weights: { subsEng: 1.5 } })).toThrow(
      /weights:subsEng:expected_integer/,
    );
    expect(() => validateScoreProfile({ weights: { subsEng: '5' } })).toThrow(
      /weights:subsEng:expected_integer/,
    );
  });

  it('rejects weights outside -100..100', () => {
    expect(() => validateScoreProfile({ weights: { subsEng: 101 } })).toThrow(
      /weights:subsEng:out_of_range/,
    );
    expect(() => validateScoreProfile({ weights: { seasonMismatch: -101 } })).toThrow(
      /weights:seasonMismatch:out_of_range/,
    );
    expect(validateScoreProfile({ weights: { subsEng: -100 } }).weights.subsEng).toBe(-100);
    expect(validateScoreProfile({ weights: { subsEng: 100 } }).weights.subsEng).toBe(100);
  });

  it('reports every invalid weight at once', () => {
    let caught: ScoreProfileValidationError | null = null;
    try {
      validateScoreProfile({
        weights: { nope: 1, subsEng: 1.5, res1080p: 101 },
        preferPtbr: 'yes',
      });
    } catch (error) {
      caught = error as ScoreProfileValidationError;
    }

    expect(caught?.errors).toEqual([
      'preferPtbr:expected_boolean',
      'weights:unknown_key:nope',
      'weights:subsEng:expected_integer',
      'weights:res1080p:out_of_range',
    ]);
  });

  it('rejects a weights value that is not an object', () => {
    expect(() => validateScoreProfile({ weights: 'nope' })).toThrow(/weights:expected_object/);
    expect(() => validateScoreProfile({ weights: [1] })).toThrow(/weights:expected_object/);
  });

  it('ignores unknown keys', () => {
    const profile = validateScoreProfile({ somethingElse: true });
    expect(profile.preferPtbr).toBe(true);
  });
});
