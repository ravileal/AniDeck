import { describe, expect, it } from 'vitest';

import { DEFAULT_SCORING_WEIGHTS } from '../src/profile.js';
import {
  DEFAULT_VALUE_SETS,
  compileValuePattern,
  scoringWeightKeys,
  seederWeightKey,
  signalWeightKey,
} from '../src/values.js';
import { InvalidTitlePatternError } from '../src/title-match.js';

/**
 * Unit coverage for the value sets as data (T11.1). The parser and the scorer are exercised in
 * their own specs; this file pins the key derivation table, the pattern dialect and the exact
 * default numbers.
 */

describe('signalWeightKey', () => {
  it.each([
    ['subs', 'ptbr', 'subsPtbr'],
    ['subs', 'multi', 'subsMulti'],
    ['subs', 'raw', 'subsRaw'],
    ['subs', 'eng', 'subsEng'],
    ['subs', 'unknown', 'subsUnknown'],
    ['resolution', '2160p', 'res2160p'],
    ['resolution', '1080p', 'res1080p'],
    ['resolution', '720p', 'res720p'],
    ['resolution', '480p', 'res480p'],
    ['codec', 'av1', 'codecAv1'],
    ['codec', 'h265', 'codecH265'],
    ['codec', 'h264', 'codecH264'],
    ['source', 'BD', 'sourceBd'],
    ['source', 'WEB', 'sourceWeb'],
    ['source', 'TV', 'sourceTv'],
    ['source', 'DVD', 'sourceDvd'],
  ] as const)('%s/%s → %s', (kind, value, expected) => {
    expect(signalWeightKey(kind, value)).toBe(expected);
  });

  it('keeps a resolution id verbatim', () => {
    expect(signalWeightKey('resolution', '1440p')).toBe('res1440p');
  });
});

describe('seederWeightKey', () => {
  it.each([
    [50, 'seeders50'],
    [10, 'seeders10'],
    [1, 'seeders1'],
    [250, 'seeders250'],
  ])('%s → %s', (minSeeders, expected) => {
    expect(seederWeightKey(minSeeders)).toBe(expected);
  });
});

describe('compileValuePattern', () => {
  it.each([
    ['/\\[raw\\]|\\braw\\b/i', '[Raw] Show - 01', true],
    ['/\\[raw\\]|\\braw\\b/i', 'Show - 01 RAW', true],
    ['/\\b(?:cr|crunchyroll)\\b/i', '[CR] Show - 01', true],
    ['/\\b(?:multi[- ]?subs?|multisubs?|multi)\\b(?!\\s*[- ]?\\s*[aá]udio)/i', 'Multi-Subs', true],
    [
      '/\\b(?:multi[- ]?subs?|multisubs?|multi)\\b(?!\\s*[- ]?\\s*[aá]udio)/i',
      'Multi Audio',
      false,
    ],
    ['/^\\[BD\\]/i', '[BD] Show - 01', true],
    ['/^\\[BD\\]/i', 'Show - 01 [BD]', false],
    ['*multi-subs*', 'Show [Multi-Subs] 1080p', true],
    ['*multi-subs*', 'Show [Multi-Audio] 1080p', false],
    ['1080p', 'Show - 01 [1080p]', true],
    ['1080p', 'Show - 01 [720p]', false],
    ['Português', '[Português] Show - 01', true],
  ])('%s against %s → %s', (term, title, expected) => {
    expect(compileValuePattern(term)(title)).toBe(expected);
  });

  it('adds the case-insensitive flag to a regex that omits it', () => {
    expect(compileValuePattern('/\\[raw\\]/')('[RAW]')).toBe(true);
  });

  it('tests a regex against the raw title, brackets included', () => {
    // The normalised title drops `[CR]`, so a raw-title regex can only work before folding.
    expect(compileValuePattern('/\\[cr\\]/i')('[CR] Show - 01')).toBe(true);
    expect(compileValuePattern('/^CR$/i')('[CR] Show - 01')).toBe(false);
  });

  it('treats an empty term as matching nothing', () => {
    expect(compileValuePattern('')('anything')).toBe(false);
  });

  it('throws InvalidTitlePatternError for an invalid regex literal', () => {
    expect(() => compileValuePattern('/[/')).toThrow(InvalidTitlePatternError);
  });
});

describe('scoringWeightKeys(DEFAULT_VALUE_SETS)', () => {
  const expected: readonly (readonly [string, number])[] = [
    ['subsPtbr', 30],
    ['subsMulti', 15],
    ['subsRaw', 0],
    ['subsEng', -10],
    ['subsUnknown', 0],
    ['res2160p', 12],
    ['res1080p', 10],
    ['res720p', 5],
    ['res480p', -5],
    ['codecAv1', 6],
    ['codecH265', 6],
    ['codecH264', 3],
    ['sourceBd', 8],
    ['sourceWeb', 5],
    ['sourceDvd', 0],
    ['sourceTv', 2],
    ['seeders50', 9],
    ['seeders10', 6],
    ['seeders1', 2],
    ['trusted', 5],
    ['categoryEnglish', 2],
    ['categoryNonEnglish', 3],
    ['preferredGroup', 20],
    ['preferredTerm', 8],
    ['sizeWithinLimit', 5],
    ['sizeOverLimit', -20],
    ['titleMatch', 10],
    ['episodeMatch', 8],
    ['episodePack', -6],
    ['seasonMatch', 3],
    ['seasonMismatch', -10],
  ];

  it('is the historical 31 keys, in set order, followed by the fixed signals', () => {
    expect(scoringWeightKeys(DEFAULT_VALUE_SETS)).toEqual(expected.map(([key]) => key));
  });

  it('carries the historical numbers of the table above', () => {
    expect(DEFAULT_SCORING_WEIGHTS).toMatchObject(Object.fromEntries(expected));
    expect(Object.keys(DEFAULT_SCORING_WEIGHTS)).toHaveLength(31);
  });
});
