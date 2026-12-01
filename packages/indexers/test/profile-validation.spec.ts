import { describe, expect, it } from 'vitest';

import { validateAttributeValues } from '../src/profile/validation/attribute-values.js';
import { validateSeederTiers } from '../src/profile/validation/values-section.js';
import type { AttributeRule } from '../src/values.js';

/** Unit coverage for the two extracted readers: one criterion's values and the seeder bands. */

const rule = (entry: Record<string, unknown>): Record<string, unknown> => entry;

function errorsOf(input: unknown, source: 'title' | 'description' = 'title'): string[] {
  const errors: string[] = [];
  validateAttributeValues('subs', input, errors, source);
  return errors;
}

describe('validateAttributeValues', () => {
  it('accepts a title criterion and its fallback', () => {
    const errors: string[] = [];
    const rules = validateAttributeValues(
      'subs',
      [rule({ id: 'ptbr', patterns: ['pt-br'], weight: 30 }), rule({ id: 'unknown', weight: 0 })],
      errors,
    );
    expect(errors).toEqual([]);
    expect(rules?.map((r: AttributeRule) => r.id)).toEqual(['ptbr', 'unknown']);
  });

  it('rejects a title pattern in a description criterion', () => {
    expect(errorsOf([rule({ id: 'ptbr', patterns: ['pt'], weight: 30 })], 'description')).toContain(
      'values:sets:subs:ptbr:unexpected_patterns',
    );
  });

  it('rejects a token in a title criterion', () => {
    expect(errorsOf([rule({ id: 'ptbr', tokens: ['ptbr'], weight: 30 })])).toContain(
      'values:sets:subs:ptbr:unexpected_tokens',
    );
  });

  it('accepts a token in a description criterion', () => {
    expect(errorsOf([rule({ id: 'ptbr', tokens: ['ptbr'], weight: 30 })], 'description')).toEqual(
      [],
    );
  });

  it('requires tokens on every description value but the last', () => {
    expect(
      errorsOf(
        [rule({ id: 'ptbr', weight: 30 }), rule({ id: 'multi', tokens: ['multi'], weight: 26 })],
        'description',
      ),
    ).toContain('values:sets:subs:ptbr:expected_tokens');
  });

  it('reports a patternless value that is not the set fallback', () => {
    expect(
      errorsOf([
        rule({ id: 'unknown', weight: 0 }),
        rule({ id: 'ptbr', patterns: ['pt'], weight: 30 }),
      ]),
    ).toContain('values:sets:subs:fallback_must_be_last');
  });

  it('needs the subs set to end on its fallback', () => {
    expect(errorsOf([rule({ id: 'ptbr', patterns: ['pt'], weight: 30 })])).toContain(
      'values:sets:subs:missing_fallback',
    );
  });

  it('reports duplicates, bad patterns and out-of-range weights', () => {
    expect(
      errorsOf([
        rule({ id: 'ptbr', patterns: ['pt'], weight: 30 }),
        rule({ id: 'ptbr', patterns: ['pt'], weight: 30 }),
        rule({ id: 'x', patterns: ['/[/'], weight: 101 }),
        rule({ id: 'unknown', weight: 0 }),
      ]),
    ).toEqual([
      'values:sets:subs:duplicate_value:ptbr',
      'values:sets:subs:x:invalid_pattern:/[/',
      'values:sets:subs:fallback_must_be_last',
      'values:sets:subs:x:out_of_range',
    ]);
  });

  it('guards the list shape', () => {
    expect(errorsOf('nope')).toEqual(['values:sets:subs:expected_array']);
    expect(errorsOf([])).toEqual(['values:sets:subs:empty']);
  });
});

describe('validateSeederTiers', () => {
  it('keeps an open-ended band and a closed one', () => {
    const errors: string[] = [];
    const tiers = validateSeederTiers(
      [
        { minSeeders: 50, weight: 22 },
        { minSeeders: 10, maxSeeders: 49, weight: 12 },
      ],
      errors,
    );
    expect(errors).toEqual([]);
    expect(tiers).toEqual([
      { minSeeders: 50, weight: 22 },
      { minSeeders: 10, maxSeeders: 49, weight: 12 },
    ]);
  });

  it('rejects a duplicate minimum, a band below its minimum and a non-integer minimum', () => {
    const errors: string[] = [];
    validateSeederTiers(
      [
        { minSeeders: 10, weight: 12 },
        { minSeeders: 10, weight: 12 },
        { minSeeders: 50, maxSeeders: 10, weight: 22 },
        { minSeeders: 'x', weight: 4 },
      ],
      errors,
    );
    expect(errors).toEqual([
      'values:seederTiers:duplicate_min:10',
      'values:seederTiers:50:max_below_min',
      'values:seederTiers:x:expected_integer',
    ]);
  });
});
