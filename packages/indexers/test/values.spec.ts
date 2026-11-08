import { describe, expect, it } from 'vitest';

import { DEFAULT_SCORING_WEIGHTS } from '../src/profile.js';
import {
  DEFAULT_SEEDER_TIERS,
  DEFAULT_VALUE_SETS,
  LEGACY_VALUE_SET_IDS,
  attributeSetById,
  attributeWeightKey,
  compileValuePattern,
  createScoringValueSets,
  fallbackValue,
  firstMatchingSeederTier,
  matchAttributeSet,
  scoringWeightKeys,
  seederTierLabel,
  seederTierMatches,
  seederWeightKey,
} from '../src/values.js';
import type { AttributeSet } from '../src/values.js';
import { InvalidTitlePatternError } from '../src/title-match.js';

/**
 * Unit coverage for the value sets as data (T11.1) and for the criteria as named sets (T12.1). The
 * parser and the scorer are exercised in their own specs; this file pins the set table, the key
 * derivation, the pattern dialect and the exact default numbers.
 */

const defaultSet = (id: string): AttributeSet => {
  const set = attributeSetById(DEFAULT_VALUE_SETS, id);
  if (set === undefined) throw new Error(`missing default set ${id}`);
  return set;
};

describe('attributeWeightKey', () => {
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
  ] as const)('%s/%s → %s', (setId, value, expected) => {
    expect(attributeWeightKey(defaultSet(setId), value)).toBe(expected);
  });

  it('keeps a numeric id verbatim under the set prefix', () => {
    expect(attributeWeightKey(defaultSet('resolution'), '1440p')).toBe('res1440p');
  });

  it('derives the key of a fifth criterion from its id', () => {
    const audio: AttributeSet = {
      id: 'audio',
      label: 'Áudio',
      values: [
        { id: 'jpn', label: 'Japonês', patterns: ['/jpn|japanese/'], weight: 4 },
        { id: 'eng', label: 'Inglês', patterns: ['/eng|english/'], weight: 2 },
      ],
    };

    expect(attributeWeightKey(audio, 'jpn')).toBe('audioJpn');
    expect(attributeWeightKey(audio, 'eng')).toBe('audioEng');
  });

  it('uses keyPrefix when the set names one', () => {
    const set: AttributeSet = { id: 'audio', label: 'Áudio', keyPrefix: 'aud', values: [] };
    expect(attributeWeightKey(set, 'jpn')).toBe('audJpn');
  });
});

describe('fallbackValue', () => {
  it('is the last value of the set when it has no patterns', () => {
    expect(fallbackValue(defaultSet('subs'))?.id).toBe('unknown');
  });

  it('is null when the last value is patterned', () => {
    expect(fallbackValue(defaultSet('resolution'))).toBeNull();
  });

  it('ignores a patternless value that is not last', () => {
    const set: AttributeSet = {
      id: 'audio',
      label: 'Áudio',
      values: [
        { id: 'none', patterns: [], weight: 0 },
        { id: 'jpn', patterns: ['/jpn/'], weight: 4 },
      ],
    };
    expect(fallbackValue(set)).toBeNull();
  });
});

describe('DEFAULT_VALUE_SETS', () => {
  it('is the four criteria in reason order, with their PT-BR labels and prefixes', () => {
    expect(DEFAULT_VALUE_SETS.sets.map((set) => set.id)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
    ]);
    expect(DEFAULT_VALUE_SETS.sets.map((set) => set.label)).toEqual([
      'Legendas',
      'Resolução',
      'Codec',
      'Fonte',
    ]);
    expect(DEFAULT_VALUE_SETS.sets.map((set) => set.keyPrefix)).toEqual([
      'subs',
      'res',
      'codec',
      'source',
    ]);
  });

  it('keeps the shipped policy values, patterns and weights in order', () => {
    expect(DEFAULT_VALUE_SETS.sets.map((set) => set.values.map((rule) => rule.id))).toEqual([
      ['ptbr', 'multi', 'raw', 'eng', 'unknown'],
      ['2160p', '1080p', '720p', '480p'],
      ['av1', 'h265', 'h264'],
      ['BD', 'WEB', 'DVD', 'TV'],
    ]);
    expect(DEFAULT_VALUE_SETS.sets.map((set) => set.values.map((rule) => rule.weight))).toEqual([
      [30, 26, -100, 6, 0],
      [12, 10, 5, -5],
      [6, 6, 3],
      [8, 5, 0, 2],
    ]);
    // `raw` is the only negative value: no subtitle track, nothing to translate, priced out of
    // every bonus by the total instead of carrying a flag of its own (T13.8).
    expect(defaultSet('subs').values[2]?.weight).toBe(-100);
    expect(DEFAULT_VALUE_SETS.seederTiers).toEqual([
      { minSeeders: 50, weight: 22 },
      { minSeeders: 10, maxSeeders: 49, weight: 12 },
      { minSeeders: 1, maxSeeders: 9, weight: 4 },
    ]);
  });

  it('mirrors the four pre-T12.1 arrays from the same set arrays', () => {
    expect(DEFAULT_VALUE_SETS.subtitles).toBe(defaultSet('subs').values);
    expect(DEFAULT_VALUE_SETS.resolutions).toBe(defaultSet('resolution').values);
    expect(DEFAULT_VALUE_SETS.codecs).toBe(defaultSet('codec').values);
    expect(DEFAULT_VALUE_SETS.sources).toBe(defaultSet('source').values);
    expect(LEGACY_VALUE_SET_IDS).toEqual({
      subtitles: 'subs',
      resolutions: 'resolution',
      codecs: 'codec',
      sources: 'source',
    });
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

describe('seeder bands', () => {
  it('contains both bounds, and an absent maximum means "and above"', () => {
    expect(seederTierMatches({ minSeeders: 10, maxSeeders: 49, weight: 12 }, 9)).toBe(false);
    expect(seederTierMatches({ minSeeders: 10, maxSeeders: 49, weight: 12 }, 10)).toBe(true);
    expect(seederTierMatches({ minSeeders: 10, maxSeeders: 49, weight: 12 }, 49)).toBe(true);
    expect(seederTierMatches({ minSeeders: 10, maxSeeders: 49, weight: 12 }, 50)).toBe(false);
    expect(seederTierMatches({ minSeeders: 50, weight: 22 }, 50_000)).toBe(true);
    expect(seederTierMatches({ minSeeders: 50, weight: 22 }, 49)).toBe(false);
  });

  it('picks the first band that contains the count, in list order', () => {
    expect(firstMatchingSeederTier(DEFAULT_SEEDER_TIERS, 200)?.minSeeders).toBe(50);
    expect(firstMatchingSeederTier(DEFAULT_SEEDER_TIERS, 50)?.minSeeders).toBe(50);
    expect(firstMatchingSeederTier(DEFAULT_SEEDER_TIERS, 49)?.minSeeders).toBe(10);
    expect(firstMatchingSeederTier(DEFAULT_SEEDER_TIERS, 9)?.minSeeders).toBe(1);
    expect(firstMatchingSeederTier(DEFAULT_SEEDER_TIERS, 0)).toBeNull();
    // A stored pre-band tier (`10 or more`) keeps meaning exactly that.
    expect(firstMatchingSeederTier([{ minSeeders: 10, weight: 12 }], 4_000)?.minSeeders).toBe(10);
  });

  it('labels an open band with a plus and a closed one with its range', () => {
    expect(seederTierLabel({ minSeeders: 50, weight: 22 })).toBe('50+');
    expect(seederTierLabel({ minSeeders: 10, maxSeeders: 49, weight: 12 })).toBe('10–49');
  });
});

describe('compileValuePattern', () => {
  it.each([
    ['/\\[raw\\]|\\braw\\b/i', '[Raw] Show - 01', true],
    ['/\\[raw\\]|\\braw\\b/i', 'Show - 01 RAW', true],
    ['/\\b(?:cr|crunchyroll)\\b/i', '[CR] Show - 01', true],
    [
      '/\\b(?:multi[- ]?subs?|multisubs?|multi[- ]?subtitle[sd]?|multi[- ]?legendas?)\\b/i',
      'Multi-Subs',
      true,
    ],
    [
      '/\\b(?:multi[- ]?subs?|multisubs?|multi[- ]?subtitle[sd]?|multi[- ]?legendas?)\\b/i',
      'Multi Audio',
      false,
    ],
    [
      '/\\b(?:multi[- ]?subs?|multisubs?|multi[- ]?subtitle[sd]?|multi[- ]?legendas?)\\b/i',
      'MULTi',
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
    ['subsMulti', 26],
    ['subsRaw', -100],
    ['subsEng', 6],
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
    ['seeders50', 22],
    ['seeders10', 12],
    ['seeders1', 4],
    ['trusted', 5],
    ['categoryEnglish', 2],
    ['categoryNonEnglish', 3],
    ['preferredGroup', 20],
    ['preferredTerm', 8],
    ['sizeWithinLimit', 5],
    ['sizeOverLimit', -20],
    ['titleMatch', 10],
    ['episodeMatch', 8],
    ['seasonMatch', 3],
    ['seasonMismatch', -10],
  ];

  it('is the historical 30 keys, in set order, followed by the fixed signals', () => {
    expect(scoringWeightKeys(DEFAULT_VALUE_SETS)).toEqual(expected.map(([key]) => key));
  });

  it('carries the historical numbers of the table above', () => {
    expect(DEFAULT_SCORING_WEIGHTS).toMatchObject(Object.fromEntries(expected));
    expect(Object.keys(DEFAULT_SCORING_WEIGHTS)).toHaveLength(30);
  });

  it('appends the keys of a fifth set before the seeder tiers', () => {
    const audio: AttributeSet = {
      id: 'audio',
      label: 'Áudio',
      values: [
        { id: 'jpn', patterns: ['/jpn/'], weight: 4 },
        { id: 'eng', patterns: ['/eng/'], weight: 2 },
      ],
    };
    const values = createScoringValueSets(
      [...DEFAULT_VALUE_SETS.sets, audio],
      DEFAULT_VALUE_SETS.seederTiers,
    );

    const keys = scoringWeightKeys(values);
    expect(keys.slice(16, 25)).toEqual([
      'audioJpn',
      'audioEng',
      'seeders50',
      'seeders10',
      'seeders1',
      'trusted',
      'categoryEnglish',
      'categoryNonEnglish',
      'preferredGroup',
    ]);
    expect(keys).toHaveLength(32);
  });
});

describe('glued technical tags (T35.2)', () => {
  const valueOf = (setId: string, title: string): string | null =>
    matchAttributeSet(defaultSet(setId), title)?.id ?? null;

  it.each([
    [
      '[DB] Sakura-sou no Pet na Kanojo | The Pet Girl of Sakurasou [Dual Audio 10bit BD1080p][HEVC-x265]',
      '1080p',
      'BD',
    ],
    [
      '[smol] The Pet Girl of Sakurasou (Season 1) (BD 1080p HEVC Opus) [Dual Audio] | Sakurasou no Pet na Kanojo',
      '1080p',
      'BD',
    ],
    ['[DB] Nana [Dual Audio 10bit BD1080p][HEVC-x265]', '1080p', 'BD'],
    ['[Cleo] InuYasha [Dual Audio 10bit DVD480p][HEVC-x265]', '480p', 'DVD'],
    ['[IFA1] Inuyasha [m480p] [Triple Audio] [Animax Dub]', '480p', null],
  ])('%s reads resolution %s and source %s', (title, resolution, source) => {
    expect(valueOf('resolution', title)).toBe(resolution);
    expect(valueOf('source', title)).toBe(source);
  });

  it('keeps a digit in front of the number blocking the resolution', () => {
    expect(valueOf('resolution', '11080p')).toBeNull();
    expect(valueOf('resolution', '10bit1080p')).toBe('1080p');
  });

  it('keeps a letter in front of the source blocking it', () => {
    expect(valueOf('source', 'subdvd')).toBeNull();
    expect(valueOf('source', 'subdvd 1080p')).toBeNull();
  });

  it('keeps the longer alternatives answering first', () => {
    expect(valueOf('source', 'BDRip 1080p')).toBe('BD');
    expect(valueOf('source', 'HDTV 1080p')).toBe('TV');
  });
});
