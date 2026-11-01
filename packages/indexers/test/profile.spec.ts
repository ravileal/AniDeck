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

  it('carries every weight, with the historical numbers and the complete key list', () => {
    const keys = scoringWeightKeys(DEFAULT_VALUE_SETS);

    expect(DEFAULT_SCORE_PROFILE.weights).toBe(DEFAULT_SCORING_WEIGHTS);
    expect(DEFAULT_SCORING_WEIGHTS.subsPtbr).toBe(30);
    expect(DEFAULT_SCORING_WEIGHTS.res1080p).toBe(10);
    expect(DEFAULT_SCORING_WEIGHTS.seeders50).toBe(9);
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
    expect(DEFAULT_SCORING_WEIGHTS.subsEng).toBe(-10);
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

describe('mergeScoreProfile — value sets (T11.1)', () => {
  const weightOf = (profile: { weights: unknown }, key: string): number | undefined =>
    (profile.weights as Record<string, number | undefined>)[key];

  it('drops the key of a removed value from the defaults merge', () => {
    const resolutions = DEFAULT_VALUE_SETS.resolutions.filter((rule) => rule.id !== '480p');
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: { resolutions },
    });

    expect(merged.values.resolutions.map((rule) => rule.id)).toEqual(['2160p', '1080p', '720p']);
    expect(weightOf(merged, 'res480p')).toBeUndefined();
    expect(Object.keys(merged.weights).sort()).toEqual(scoringWeightKeys(merged.values).sort());
  });

  it('replaces a value set wholesale when the patch carries it', () => {
    const merged = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
      values: {
        resolutions: [{ id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 }],
      },
    });

    expect(merged.values.resolutions).toHaveLength(1);
    expect(merged.values.resolutions[0]?.id).toBe('1440p');
    expect(merged.values.codecs).toBe(DEFAULT_VALUE_SETS.codecs);
    expect(merged.values.subtitles).toBe(DEFAULT_VALUE_SETS.subtitles);
    expect(weightOf(merged, 'res1440p')).toBe(40);
    expect(weightOf(merged, 'res1080p')).toBeUndefined();
  });

  it('keeps a survivor weight while a set is replaced wholesale', () => {
    const base = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { weights: { res1080p: 99 } });
    const merged = mergeScoreProfile(base, {
      values: {
        resolutions: DEFAULT_VALUE_SETS.resolutions.filter((rule) => rule.id !== '720p'),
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

describe('validateScoreProfile — value sets (T11.1)', () => {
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

  it('accepts a custom value and seeds its weight from the rule', () => {
    const profile = validateScoreProfile({
      values: {
        resolutions: [{ id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 }],
      },
      categories: ['1_4'],
    });

    expect(profile.values.resolutions.map((rule) => rule.id)).toEqual(['1440p']);
    expect(profile.values.codecs).toEqual(DEFAULT_VALUE_SETS.codecs);
    expect((profile.weights as Record<string, number>)['res1440p']).toBe(40);
    expect(profile.categories).toEqual(['1_4']);
  });

  it('reports every values, seeder and category problem at once', () => {
    const categories = Array.from({ length: 10 }, (_, index) => `1_${index}`).concat('nope');
    const errors = errorsOf({
      values: {
        subtitles: [
          { id: 'ptbr', patterns: [], weight: 30 },
          { id: 'ptbr', patterns: [], weight: 15 },
        ],
        resolutions: [],
        codecs: [
          { id: 'bad id', patterns: [], weight: 0 },
          { id: 'h264', patterns: ['/[/'], weight: 0 },
          { id: 'h265', patterns: [], weight: 1.5 },
          { id: 'av1', patterns: [], weight: 200 },
        ],
        sources: [],
        seederTiers: [
          { minSeeders: 50, weight: 9 },
          { minSeeders: 50, weight: 6 },
          { minSeeders: 2.5, weight: 1 },
          { minSeeders: 0, weight: 1 },
          { minSeeders: 10, weight: 1.5 },
          { minSeeders: 20, weight: 200 },
        ],
      },
      categories,
      weights: { nope: 1, codecH264: 1.5, codecH265: 101 },
    });

    expect(errors).toEqual(
      expect.arrayContaining([
        'values:subtitles:duplicate_id:ptbr',
        'values:subtitles:unknown_required',
        'values:resolutions:empty',
        'values:codecs:invalid_id:bad id',
        'values:codecs:h264:invalid_pattern:/[/',
        'values:codecs:h265:expected_integer',
        'values:codecs:av1:out_of_range',
        'values:sources:empty',
        'values:seederTiers:duplicate_min:50',
        'values:seederTiers:2.5:expected_integer',
        'values:seederTiers:0:out_of_range',
        'values:seederTiers:10:expected_integer',
        'values:seederTiers:20:out_of_range',
        'categories:invalid:nope',
        'categories:too_many',
        'weights:unknown_key:nope',
        'weights:codecH264:expected_integer',
        'weights:codecH265:out_of_range',
      ]),
    );
  });

  it('reports an empty set', () => {
    expect(errorsOf({ values: { codecs: [] } })).toEqual(['values:codecs:empty']);
  });

  it('reports a duplicate value id', () => {
    expect(
      errorsOf({
        values: {
          resolutions: [
            { id: '1080p', patterns: [], weight: 10 },
            { id: '1080p', patterns: [], weight: 5 },
            { id: '720p', patterns: [], weight: 5 },
          ],
        },
      }),
    ).toEqual(['values:resolutions:duplicate_id:1080p']);
  });

  it('reports an invalid value id', () => {
    expect(
      errorsOf({ values: { resolutions: [{ id: '1080 p', patterns: [], weight: 10 }] } }),
    ).toEqual(['values:resolutions:invalid_id:1080 p']);
  });

  it('reports an invalid value pattern', () => {
    expect(
      errorsOf({
        values: { resolutions: [{ id: '1080p', patterns: ['/[/'], weight: 10 }] },
      }),
    ).toEqual(['values:resolutions:1080p:invalid_pattern:/[/']);
  });

  it('reports a non-integer and an out-of-range value weight', () => {
    expect(
      errorsOf({
        values: {
          resolutions: [
            { id: '1080p', patterns: [], weight: 1.5 },
            { id: '720p', patterns: [], weight: 101 },
          ],
        },
      }),
    ).toEqual([
      'values:resolutions:1080p:expected_integer',
      'values:resolutions:720p:out_of_range',
    ]);
  });

  it('requires the reserved unknown subtitle rule last', () => {
    expect(errorsOf({ values: { subtitles: [{ id: 'ptbr', patterns: [], weight: 30 }] } })).toEqual(
      ['values:subtitles:unknown_required'],
    );

    const valid = validateScoreProfile({
      values: { subtitles: DEFAULT_VALUE_SETS.subtitles },
    });
    expect(valid.values.subtitles.at(-1)?.id).toBe('unknown');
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

  it('rejects an invalid category and more than ten of them', () => {
    expect(errorsOf({ categories: ['1_3', 'nope'] })).toEqual(['categories:invalid:nope']);

    const eleven = Array.from({ length: 11 }, (_, index) => `1_${index}`);
    expect(errorsOf({ categories: eleven })).toEqual(['categories:too_many']);
  });

  it('rejects a weights key that no active value set derives', () => {
    expect(
      errorsOf({
        values: { codecs: DEFAULT_VALUE_SETS.codecs },
        weights: { res1440p: 5 },
      }),
    ).toEqual(['weights:unknown_key:res1440p']);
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
