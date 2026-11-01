import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScoringRequestError,
  categoriesOf,
  cleanProfile,
  fetchGlobalScoring,
  fetchScoring,
  previewGlobalScoring,
  previewScoring,
  profilePatch,
  resetGlobalScoring,
  resetSeriesScoring,
  saveGlobalScoring,
  saveScoring,
  scoringErrorLabel,
  seriesProfilePatch,
  valueSetsOf,
} from './scoring';
import type { ScoringDTO, ScoringProfile } from './scoring';

/**
 * Scoring web data access (T9.11, T11.3, T11.4): both route families, the "only changed keys"
 * PATCH body (values set whole on the global screen, weights key by key, never values/categories
 * for a series), the DELETE that drops a series override, and the fact that a 400 keeps every
 * validation string (translated to PT-BR) instead of collapsing to one message.
 */

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: {
    subtitles: [
      { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
      { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
    ],
    resolutions: [
      { id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 },
      { id: '720p', label: '720p', patterns: ['/\\b720p\\b/i'], weight: 5 },
    ],
    codecs: [
      { id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 },
      { id: 'h264', label: 'H.264', patterns: ['/\\bh264\\b/i'], weight: 3 },
    ],
    sources: [{ id: 'WEB', label: 'WEB', patterns: ['/\\bweb\\b/i'], weight: 5 }],
    seederTiers: [{ minSeeders: 10, weight: 6 }],
  },
  categories: ['1_3', '1_2'],
  weights: {
    subsPtbr: 30,
    subsMulti: 15,
    subsUnknown: 0,
    subsRaw: 0,
    subsEng: -10,
    res2160p: 12,
    res1080p: 10,
    res720p: 5,
    res480p: -5,
    codecAv1: 6,
    codecH265: 6,
    codecH264: 3,
    sourceBd: 8,
    sourceWeb: 5,
    sourceTv: 2,
    sourceDvd: 0,
    seeders50: 9,
    seeders10: 6,
    seeders1: 2,
    trusted: 5,
    categoryEnglish: 2,
    categoryNonEnglish: 3,
    preferredGroup: 20,
    preferredTerm: 8,
    sizeWithinLimit: 5,
    sizeOverLimit: -20,
    titleMatch: 10,
    episodeMatch: 8,
    episodePack: -6,
    seasonMatch: 3,
    seasonMismatch: -10,
  },
};

const dto: ScoringDTO = {
  seriesId: null,
  source: 'defaults',
  profile,
  defaults: profile,
  stored: false,
  attributes: [],
  releaseCount: 0,
};

const jsonResponse = (status: number, body?: unknown): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

const stubFetch = (status: number, body?: unknown): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(() => Promise.resolve(jsonResponse(status, body)));
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('scoring api', () => {
  it('loads a series profile, defaults and attributes', async () => {
    const fetchMock = stubFetch(200, { ...dto, seriesId: 7 });

    await expect(fetchScoring(7)).resolves.toEqual({ ...dto, seriesId: 7 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/series/7/scoring');
  });

  it('PATCHes exactly the body it was given', async () => {
    const fetchMock = stubFetch(200, dto);

    await saveScoring(7, { weights: { trusted: 5 } });

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/series/7/scoring');
    expect(call[1].method).toBe('PATCH');
    expect(JSON.parse(String(call[1].body))).toEqual({ weights: { trusted: 5 } });
  });

  it('previews a series with the optional season/episode query', async () => {
    const fetchMock = stubFetch(200, {
      releaseCount: 0,
      changedScore: 0,
      changedVerdict: 0,
      rows: [],
    });

    await previewScoring(7, { preferPtbr: false }, { season: 1, episode: 3 });

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/series/7/scoring/preview?season=1&episode=3');
    expect(call[1].method).toBe('POST');
  });

  it('keeps every error of a 400 and translates the known codes', async () => {
    stubFetch(400, {
      error: 'invalid_score_profile',
      message: ['weights:trusted:out_of_range', 'weights:unknown_key:nope'],
      errors: ['weights:trusted:out_of_range', 'weights:unknown_key:nope'],
    });

    const error = await saveScoring(7, { weights: { trusted: 101 } }).catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ScoringRequestError);
    const typed = error as ScoringRequestError;
    expect(typed.status).toBe(400);
    expect(typed.errors).toEqual(['weights:trusted:out_of_range', 'weights:unknown_key:nope']);
    expect(typed.errors.map(scoringErrorLabel)).toEqual([
      'O peso trusted precisa ficar entre -100 e 100.',
      'Peso desconhecido: nope.',
    ]);
  });
});

describe('global scoring api', () => {
  it('GETs the one global profile', async () => {
    const fetchMock = stubFetch(200, dto);

    await expect(fetchGlobalScoring()).resolves.toEqual(dto);
    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/scoring');
    expect(call[1]?.method ?? 'GET').toBe('GET');
  });

  it('PATCHes the global profile with the patch alone', async () => {
    const fetchMock = stubFetch(200, dto);
    const patch = { values: { resolutions: [{ id: '1440p', patterns: [], weight: 40 }] } };

    await saveGlobalScoring(patch);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/scoring');
    expect(call[1].method).toBe('PATCH');
    expect(JSON.parse(String(call[1].body))).toEqual(patch);
  });

  it('resets with DELETE and tolerates the empty 204 answer', async () => {
    const fetchMock = stubFetch(204);

    await expect(resetGlobalScoring()).resolves.toBeUndefined();
    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/scoring');
    expect(call[1].method).toBe('DELETE');
  });

  it('previews a global profile against one series', async () => {
    const fetchMock = stubFetch(200, {
      releaseCount: 2,
      changedScore: 1,
      changedVerdict: 0,
      rows: [],
    });

    await previewGlobalScoring(7, profile);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/scoring/preview');
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(String(call[1].body))).toEqual({ seriesId: 7, profile });
  });
});

describe('profilePatch', () => {
  it('carries only the weight the user changed', () => {
    const changed = { ...profile, weights: { ...profile.weights, trusted: 9 } };

    expect(profilePatch(profile, changed)).toEqual({ weights: { trusted: 9 } });
  });

  it('carries only the list that changed, trimmed', () => {
    const changed = cleanProfile({ ...profile, preferredGroups: [' SubsPlease ', ''] });

    expect(profilePatch(profile, changed)).toEqual({ preferredGroups: ['SubsPlease'] });
  });

  it('sends one changed value set whole and nothing else', () => {
    const changed = cleanProfile({
      ...profile,
      values: {
        ...valueSetsOf(profile),
        resolutions: [
          ...valueSetsOf(profile).resolutions,
          { id: '1440p', label: '1440p', patterns: [], weight: 40 },
        ],
      },
    });

    expect(profilePatch(profile, changed)).toEqual({
      values: {
        resolutions: [
          { id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 },
          { id: '720p', label: '720p', patterns: ['/\\b720p\\b/i'], weight: 5 },
          { id: '1440p', label: '1440p', patterns: [], weight: 40 },
        ],
      },
    });
  });

  it('sends the shortened list when a value is removed', () => {
    const changed = cleanProfile({
      ...profile,
      values: {
        ...valueSetsOf(profile),
        codecs: valueSetsOf(profile).codecs.filter((rule) => rule.id !== 'h264'),
      },
    });

    expect(profilePatch(profile, changed)).toEqual({
      values: { codecs: [{ id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 }] },
    });
  });

  it('carries categories only when they changed', () => {
    expect(profilePatch(profile, { ...profile, categories: ['1_3'] })).toEqual({
      categories: ['1_3'],
    });
  });

  it('is empty when nothing changed', () => {
    expect(profilePatch(profile, cleanProfile(profile))).toEqual({});
  });

  it('carries preferPtbr and maxSizeGb when they change', () => {
    const changed = { ...profile, preferPtbr: false, maxSizeGb: 8 };

    expect(profilePatch(profile, changed)).toEqual({ preferPtbr: false, maxSizeGb: 8 });
  });

  it('reads missing value sets and categories as empty', () => {
    const legacy: ScoringProfile = {
      ...profile,
      values: undefined,
      categories: undefined,
    };

    expect(valueSetsOf(legacy)).toEqual({
      subtitles: [],
      resolutions: [],
      codecs: [],
      sources: [],
      seederTiers: [],
    });
    expect(categoriesOf(legacy)).toEqual([]);
  });
});

describe('seriesProfilePatch', () => {
  it('carries only the weight the user changed', () => {
    const changed = { ...profile, weights: { ...profile.weights, subsEng: 5 } };

    expect(seriesProfilePatch(profile, changed)).toEqual({ weights: { subsEng: 5 } });
  });

  it('carries only the list that changed, trimmed', () => {
    const changed = cleanProfile({ ...profile, preferredGroups: [' SubsPlease ', ''] });

    expect(seriesProfilePatch(profile, changed)).toEqual({ preferredGroups: ['SubsPlease'] });
  });

  it('never sends values or categories, even when they differ', () => {
    const sets = valueSetsOf(profile);
    const changed = cleanProfile({
      ...profile,
      values: {
        ...sets,
        resolutions: [
          ...sets.resolutions,
          { id: '1440p', label: '1440p', patterns: ['/\\b1440p\\b/i'], weight: 40 },
        ],
      },
      categories: ['1_3'],
      weights: { ...profile.weights, res1440p: 40 },
    });

    const patch = seriesProfilePatch(profile, changed);
    expect(patch).toEqual({ weights: { res1440p: 40 } });
    expect(patch).not.toHaveProperty('values');
    expect(patch).not.toHaveProperty('categories');
  });

  it('carries preferPtbr and maxSizeGb when they change', () => {
    const changed = { ...profile, preferPtbr: false, maxSizeGb: 8 };

    expect(seriesProfilePatch(profile, changed)).toEqual({ preferPtbr: false, maxSizeGb: 8 });
  });

  it('is empty when nothing changed', () => {
    expect(seriesProfilePatch(profile, cleanProfile(profile))).toEqual({});
  });
});

describe('resetSeriesScoring', () => {
  it('DELETEs the series override and resolves the empty 204 answer', async () => {
    const fetchMock = stubFetch(204);

    await expect(resetSeriesScoring(7)).resolves.toBeUndefined();

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/series/7/scoring');
    expect(call[1].method).toBe('DELETE');
  });

  it('keeps every error of a failed reset, like save does', async () => {
    stubFetch(400, {
      error: 'invalid_score_profile',
      message: ['weights:trusted:out_of_range'],
      errors: ['weights:trusted:out_of_range'],
    });

    const error = await resetSeriesScoring(7).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ScoringRequestError);
    const typed = error as ScoringRequestError;
    expect(typed.status).toBe(400);
    expect(typed.errors.map(scoringErrorLabel)).toEqual([
      'O peso trusted precisa ficar entre -100 e 100.',
    ]);
  });
});

describe('scoringErrorLabel', () => {
  it('translates the validation codes and passes unknown codes through', () => {
    expect(scoringErrorLabel('weights:trusted:expected_integer')).toContain('inteiro');
    expect(scoringErrorLabel('weights:expected_object')).toContain('objeto');
    expect(scoringErrorLabel('preferPtbr:expected_boolean')).toContain('verdadeiro ou falso');
    expect(scoringErrorLabel('maxSizeGb:expected_positive_number')).toContain('positivo');
    expect(scoringErrorLabel('required:expected_array')).toContain('lista required');
    expect(scoringErrorLabel('aliases:invalid_pattern:/[/')).toContain('inválido');
    expect(scoringErrorLabel('something:new')).toBe('something:new');
  });

  it('translates the value-set codes with the PT-BR set names', () => {
    expect(scoringErrorLabel('values:subtitles:duplicate_id:ptbr')).toBe(
      'Já existe um valor `ptbr` em Legendas.',
    );
    expect(scoringErrorLabel('values:resolutions:1440p:out_of_range')).toContain(
      'entre -100 e 100',
    );
    expect(scoringErrorLabel('values:codecs:h264:invalid_pattern:/[/')).toContain('inválido');
    expect(scoringErrorLabel('values:resolutions:empty')).toContain('pelo menos um valor');
    expect(scoringErrorLabel('values:subtitles:unknown_required')).toContain('`unknown`');
    expect(scoringErrorLabel('values:expected_object')).toContain('objeto');
    expect(scoringErrorLabel('values:seederTiers:duplicate_min:50')).toContain('50 seeders');
    expect(scoringErrorLabel('values:seederTiers:20:expected_integer')).toContain('inteiro');
  });

  it('translates the category codes', () => {
    expect(scoringErrorLabel('categories:invalid:13')).toContain('formato 1_3');
    expect(scoringErrorLabel('categories:too_many')).toContain('10 categorias');
    expect(scoringErrorLabel('categories:expected_array')).toContain('lista');
  });
});
