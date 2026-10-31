import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SCORE_PROFILE,
  ScoreProfileValidationError,
  mergeScoreProfile,
  validateScoreProfile,
} from '../src/profile.js';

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

  it('ignores unknown keys', () => {
    const profile = validateScoreProfile({ somethingElse: true });
    expect(profile.preferPtbr).toBe(true);
  });
});
