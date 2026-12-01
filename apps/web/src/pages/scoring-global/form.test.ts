import { describe, expect, it } from 'vitest';
import type { AttributeSet, ScoringPreviewDTO, ScoringProfile } from '../../api/scoring';
import type { SeriesDTO } from '../../api/types';
import { DESCRIPTION_PRESET } from './constants';
import {
  canRemoveValue,
  isDirty,
  isIdTaken,
  newRuleOf,
  newSetOf,
  newTierOf,
  nextSeederMin,
  savedIdsOf,
  seederRowsOf,
  seederWeightOf,
  seriesOptionsOf,
  showEpisodeSelectorOf,
  slugify,
  toForm,
  valueRowsOf,
  weightOfRule,
} from './form';
import type { FormProfile } from './types';

const subs: AttributeSet = {
  id: 'subs',
  label: 'Legendas',
  keyPrefix: 'subs',
  values: [
    { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
    { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
  ],
};

const resolution: AttributeSet = {
  id: 'resolution',
  label: 'Resolução',
  values: [{ id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 }],
};

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: [],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: { sets: [subs, resolution], seederTiers: [{ minSeeders: 10, weight: 6 }] },
  categories: ['1_3'],
  weights: { subsPtbr: 30, res1080p: 10, seeders10: 6 },
};

const form = (overrides: Partial<ScoringProfile> = {}): FormProfile =>
  toForm({ ...profile, ...overrides });

const seriesRow = (overrides: Partial<SeriesDTO> = {}): SeriesDTO => ({
  id: 7,
  anilistId: 1,
  malId: 2,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: false,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('toForm', () => {
  it('normalises the stored lists and defaults a missing category list', () => {
    expect(form().values.sets).toHaveLength(2);
    expect(form().values.seederTiers).toEqual([{ minSeeders: 10, weight: 6 }]);
    expect(form().categories).toEqual(['1_3']);
    expect(form({ categories: undefined }).categories).toEqual([]);
  });
});

describe('isDirty', () => {
  it('is false for the same profile and true after any weight edit', () => {
    expect(isDirty(profile, form())).toBe(false);
    const edited = form({ weights: { ...profile.weights, subsPtbr: 31 } });
    expect(isDirty(profile, edited)).toBe(true);
  });
});

describe('slugify', () => {
  it('derives a rule id from the label', () => {
    expect(slugify('1440P')).toBe('1440p');
    expect(slugify('H.265')).toBe('h.265');
    expect(slugify('Áudio')).toBe('audio');
    expect(slugify('Multi Áudio')).toBe('multi-audio');
    expect(slugify('  ')).toBe('');
  });
});

describe('nextSeederMin', () => {
  it('returns the first positive threshold no band uses', () => {
    expect(nextSeederMin([])).toBe(1);
    expect(nextSeederMin([{ minSeeders: 1 }, { minSeeders: 3 }])).toBe(2);
  });
});

describe('isIdTaken', () => {
  it('compares the slug of the new label against the criteria', () => {
    expect(isIdTaken(profile, 'Áudio')).toBe(false);
    expect(isIdTaken(profile, 'Resolution')).toBe(true);
    expect(isIdTaken(profile, '')).toBe(false);
  });
});

describe('weightOfRule', () => {
  it('reads the weight key, falling back to the value own weight', () => {
    const rule = subs.values[0]!;
    expect(weightOfRule(form(), profile, subs, rule)).toBe(30);
    const keyless = { id: 'novo', patterns: [], weight: 0 };
    expect(weightOfRule(form(), profile, resolution, keyless)).toBe(0);
  });

  it('prices a value the saved answer knows even when the profile has no key yet', () => {
    const saved: ScoringProfile = { ...profile, weights: { subsPtbr: 42 } };
    const current = form({ weights: { ...profile.weights, subsPtbr: 55 } });
    expect(weightOfRule(current, saved, subs, subs.values[0]!)).toBe(55);
  });
});

describe('savedIdsOf', () => {
  it('names the values the last save knows, and nothing without a saved profile', () => {
    expect([...savedIdsOf(profile, 'subs')]).toEqual(['ptbr', 'unknown']);
    expect(savedIdsOf(null, 'subs').size).toBe(0);
    expect(savedIdsOf(profile, 'missing').size).toBe(0);
  });
});

describe('seederWeightOf', () => {
  it('follows the saved key of the band, or the band own weight', () => {
    const tier = { minSeeders: 10, weight: 6 };
    expect(seederWeightOf(form(), profile, tier)).toBe(6);
    expect(seederWeightOf(form(), null, tier)).toBe(6);
    const repriced = form({ weights: { ...profile.weights, seeders10: -3 } });
    expect(seederWeightOf(repriced, profile, tier)).toBe(-3);
  });
});

describe('canRemoveValue', () => {
  it('keeps the last value of a set and the reserved subtitle fallback', () => {
    expect(canRemoveValue(subs, subs.values[0]!)).toBe(true);
    expect(canRemoveValue(subs, subs.values[1]!)).toBe(false);
    const single: AttributeSet = { id: 'source', label: 'Fonte', values: [resolution.values[0]!] };
    expect(canRemoveValue(single, single.values[0]!)).toBe(false);
  });
});

describe('valueRowsOf', () => {
  it('resolves every row weight and remove permission', () => {
    const rows = valueRowsOf(form(), profile, subs);
    expect(rows.map((row) => row.index)).toEqual([0, 1]);
    expect(rows.map((row) => row.weight)).toEqual([30, 0]);
    expect(rows.map((row) => row.removable)).toEqual([true, false]);
  });
});

describe('seederRowsOf', () => {
  it('resolves the band weights from the profile', () => {
    const rows = seederRowsOf(form(), profile);
    expect(rows).toEqual([{ minSeeders: 10, maxSeeders: undefined, weight: 6 }]);
  });
});

describe('seriesOptionsOf', () => {
  it('prefers the romaji title, then english, then the id', () => {
    const rows = [
      seriesRow(),
      seriesRow({ id: 8, titleRomaji: '', titleEnglish: 'Bloom' }),
      seriesRow({ id: 9, titleRomaji: '', titleEnglish: null }),
    ];
    expect(seriesOptionsOf(rows)).toEqual([
      { value: 7, label: 'Yagate Kimi ni Naru' },
      { value: 8, label: 'Bloom' },
      { value: 9, label: 'Série 9' },
    ]);
  });
});

describe('showEpisodeSelectorOf', () => {
  const preview = {
    releaseCount: 1,
    approvedCount: 1,
    episode: 1 as number | null,
    rows: [],
  } as unknown as ScoringPreviewDTO;

  it('needs an episodic entry and an episodic answer', () => {
    const rows = [seriesRow()];
    expect(showEpisodeSelectorOf(rows, 7, null)).toBe(true);
    expect(showEpisodeSelectorOf(rows, 7, preview)).toBe(true);
    expect(showEpisodeSelectorOf([seriesRow({ format: 'MOVIE' })], 7, preview)).toBe(false);
    expect(showEpisodeSelectorOf(rows, 99, preview)).toBe(false);
    expect(showEpisodeSelectorOf(rows, 7, { ...preview, episode: null })).toBe(false);
  });
});

describe('newRuleOf', () => {
  it('starts a description value with one mark and a title value with no matcher', () => {
    expect(newRuleOf('description')).toEqual({
      id: 'novo',
      patterns: [],
      tokens: ['ptbr'],
      weight: 0,
    });
    expect(newRuleOf('title')).toEqual({ id: 'novo', patterns: [], weight: 0 });
  });
});

describe('newSetOf', () => {
  it('copies the description preset instead of sharing it', () => {
    const set = newSetOf('audio', 'Áudio', 'description');
    expect(set).toMatchObject({ id: 'audio', label: 'Áudio', source: 'description' });
    expect(set.values).toEqual(DESCRIPTION_PRESET);
    expect(set.values[0]).not.toBe(DESCRIPTION_PRESET[0]);
  });

  it('starts a title criterion with one empty value', () => {
    expect(newSetOf('audio', 'Áudio', 'title')).toEqual({
      id: 'audio',
      label: 'Áudio',
      values: [{ id: 'novo', patterns: [], weight: 0 }],
    });
  });
});

describe('newTierOf', () => {
  it('closes the band only when the maximum reaches the minimum', () => {
    expect(newTierOf(100, 199)).toEqual({ minSeeders: 100, maxSeeders: 199, weight: 0 });
    expect(newTierOf(100, 0)).toEqual({ minSeeders: 100, weight: 0 });
    expect(newTierOf(100, 100)).toEqual({ minSeeders: 100, maxSeeders: 100, weight: 0 });
  });
});
