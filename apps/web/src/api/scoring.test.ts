import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScoringRequestError,
  attributeWeightKey,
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
  seederWeightKey,
  seriesProfilePatch,
  valueSetsOf,
} from './scoring';
import type { AttributeSet, LegacyValueSets, ScoringDTO, ScoringProfile } from './scoring';

/**
 * Scoring web data access (T9.11, T11.3, T11.4, T12.3): both route families, the "only changed
 * keys" PATCH body (the criteria list sent whole, weights key by key, never values/categories for
 * a series), the legacy-payload normaliser the screen renders through, the weight key the api
 * derives per value, the DELETE that drops a series override, and the fact that a 400 keeps every
 * validation string (translated to PT-BR) instead of collapsing to one message.
 */

const legacyValues: LegacyValueSets = {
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
};

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: legacyValues,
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
    seasonMatch: 3,
    seasonMismatch: -10,
  },
};

/** The same criteria in the post-T12.1 shape the api answers today. */
const sets: AttributeSet[] = [
  {
    id: 'subs',
    label: 'Legendas',
    keyPrefix: 'subs',
    values: legacyValues.subtitles ?? [],
  },
  {
    id: 'resolution',
    label: 'Resolução',
    keyPrefix: 'res',
    values: legacyValues.resolutions ?? [],
  },
  { id: 'codec', label: 'Codec', keyPrefix: 'codec', values: legacyValues.codecs ?? [] },
  { id: 'source', label: 'Fonte', keyPrefix: 'source', values: legacyValues.sources ?? [] },
];

const setsProfile: ScoringProfile = {
  ...profile,
  values: { sets, seederTiers: legacyValues.seederTiers ?? [] },
};

const setOf = (id: string): AttributeSet => {
  const set = valueSetsOf(profile).sets.find((entry) => entry.id === id);
  if (set === undefined) throw new Error(`missing set ${id}`);
  return set;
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
      approvedCount: 0,
      episode: 3,
      rows: [],
      describedRows: 0,
      descriptionFetches: 0,
      descriptionCacheHits: 0,
      descriptionFailures: 0,
      descriptionElapsedMs: 0,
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
    expect(typed.errors.map((entry) => scoringErrorLabel(entry))).toEqual([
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
    const patch = { values: { sets: [{ id: 'audio', label: 'Áudio', values: [] }] } };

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
      approvedCount: 1,
      episode: 1,
      rows: [
        {
          id: 9,
          title: '[SubsPlease] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]',
          score: 45,
          seeders: 12,
          url: 'https://nyaa.si/view/2104695',
          isPack: true,
          file: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR].mkv',
          reasons: ['subs:ptbr'],
        },
      ],
      describedRows: 0,
      descriptionFetches: 0,
      descriptionCacheHits: 0,
      descriptionFailures: 0,
      descriptionElapsedMs: 0,
    });

    await previewGlobalScoring(7, profile);

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/scoring/preview');
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(String(call[1].body))).toEqual({ seriesId: 7, profile });
  });

  it('names the episode to simulate only when one was chosen (T14.2)', async () => {
    const fetchMock = stubFetch(200, {
      releaseCount: 2,
      approvedCount: 1,
      episode: 4,
      rows: [
        {
          id: 9,
          title: '[SubsPlease] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]',
          score: 45,
          seeders: 12,
          url: 'https://nyaa.si/view/2104695',
          isPack: true,
          file: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR].mkv',
          reasons: ['subs:ptbr'],
        },
      ],
      describedRows: 0,
      descriptionFetches: 0,
      descriptionCacheHits: 0,
      descriptionFailures: 0,
      descriptionElapsedMs: 0,
    });

    await previewGlobalScoring(7, profile, { episode: 4 });

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toEqual({ seriesId: 7, profile, episode: 4 });
    // The episode is body data, never a query string or a request option.
    expect(call[1]).not.toHaveProperty('episode');
  });
});

describe('valueSetsOf', () => {
  it('normalises the legacy four arrays into the ordered sets', () => {
    expect(valueSetsOf(profile)).toEqual({
      sets,
      seederTiers: [{ minSeeders: 10, weight: 6 }],
    });
  });

  it('passes a sets payload through unchanged', () => {
    const normalised = valueSetsOf(setsProfile);

    expect(normalised.sets).toBe(sets);
    expect(normalised.seederTiers).toEqual([{ minSeeders: 10, weight: 6 }]);
  });

  it('normalises a stored payload with no arrays to the four empty sets', () => {
    // The api always answers `values` (T11.2); a row written before T12.1 carries `{}`, which still
    // has to render the four sets the screen edits.
    const empty: ScoringProfile = { ...profile, values: {}, categories: [] };

    expect(valueSetsOf(empty).sets.map((set) => set.values)).toEqual([[], [], [], []]);
    expect(categoriesOf(empty)).toEqual([]);
  });
});

describe('attributeWeightKey', () => {
  it('matches the key the api derives for every historical criterion', () => {
    expect(attributeWeightKey(setOf('subs'), 'ptbr')).toBe('subsPtbr');
    expect(attributeWeightKey(setOf('resolution'), '1080p')).toBe('res1080p');
    expect(attributeWeightKey(setOf('codec'), 'h265')).toBe('codecH265');
    expect(attributeWeightKey(setOf('source'), 'BD')).toBe('sourceBd');
  });

  it('derives the prefix of a criterion added at runtime', () => {
    const audio: AttributeSet = { id: 'audio', label: 'Áudio', values: [] };

    expect(attributeWeightKey(audio, 'jpn')).toBe('audioJpn');
    expect(attributeWeightKey({ ...audio, keyPrefix: 'aud' }, 'jpn')).toBe('audJpn');
    // Same derivation as the api: only the first character is upper-cased, so a hyphenated id
    // keeps its hyphen (`audioJpn-dub`) instead of being camel-cased into a key nobody reads.
    expect(attributeWeightKey(audio, 'jpn-dub')).toBe('audioJpn-dub');
  });

  it('keeps the seeder key derivation', () => {
    expect(seederWeightKey(50)).toBe('seeders50');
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

  it('sends the whole criteria list when one criterion changed', () => {
    const before = valueSetsOf(profile);
    const after = before.sets.map((set) =>
      set.id === 'resolution'
        ? {
            ...set,
            values: [...set.values, { id: '1440p', label: '1440p', patterns: [], weight: 40 }],
          }
        : set,
    );
    const changed = cleanProfile({
      ...profile,
      values: { sets: after, seederTiers: before.seederTiers },
    });

    expect(profilePatch(profile, changed)).toEqual({ values: { sets: after } });
  });

  it('sends the shortened list when a value is removed', () => {
    const before = valueSetsOf(profile);
    const after = before.sets.map((set) =>
      set.id === 'codec'
        ? { ...set, values: set.values.filter((rule) => rule.id !== 'h264') }
        : set,
    );
    const changed = cleanProfile({
      ...profile,
      values: { sets: after, seederTiers: before.seederTiers },
    });

    expect(profilePatch(profile, changed)).toEqual({ values: { sets: after } });
    expect(after.find((set) => set.id === 'codec')?.values).toEqual([
      { id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 },
    ]);
  });

  it('sends the whole list when a criterion is added or removed', () => {
    const before = valueSetsOf(profile);
    const added = [
      ...before.sets,
      { id: 'audio', label: 'Áudio', values: [{ id: 'jpn', patterns: [], weight: 6 }] },
    ];
    const withAudio = cleanProfile({
      ...profile,
      values: { sets: added, seederTiers: before.seederTiers },
    });

    expect(profilePatch(profile, withAudio)).toEqual({ values: { sets: added } });

    const withoutSubs = before.sets.filter((set) => set.id !== 'subs');
    const removed = cleanProfile({
      ...profile,
      values: { sets: withoutSubs, seederTiers: before.seederTiers },
    });
    expect(profilePatch(profile, removed)).toEqual({ values: { sets: withoutSubs } });
  });

  it('carries categories only when they changed', () => {
    expect(profilePatch(profile, { ...profile, categories: ['1_3'] })).toEqual({
      categories: ['1_3'],
    });
  });

  it('is empty when nothing changed', () => {
    expect(profilePatch(profile, cleanProfile(profile))).toEqual({});
    expect(profilePatch(setsProfile, cleanProfile(setsProfile))).toEqual({});
  });

  it('carries preferPtbr and maxSizeGb when they change', () => {
    const changed = { ...profile, preferPtbr: false, maxSizeGb: 8 };

    expect(profilePatch(profile, changed)).toEqual({ preferPtbr: false, maxSizeGb: 8 });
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
    const before = valueSetsOf(profile);
    const changed = cleanProfile({
      ...profile,
      values: {
        sets: [
          ...before.sets,
          {
            id: 'audio',
            label: 'Áudio',
            values: [{ id: 'jpn', label: 'Japonês', patterns: ['/\\bjpn\\b/i'], weight: 6 }],
          },
        ],
        seederTiers: before.seederTiers,
      },
      categories: ['1_3'],
      weights: { ...profile.weights, audioJpn: 6 },
    });

    const patch = seriesProfilePatch(profile, changed);
    expect(patch).toEqual({ weights: { audioJpn: 6 } });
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
    expect(typed.errors.map((entry) => scoringErrorLabel(entry))).toEqual([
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

  it('translates the legacy value-set codes with the PT-BR set names', () => {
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

  it('translates the criterion codes, naming the criterion on screen', () => {
    const labels = { audio: 'Áudio' };

    expect(scoringErrorLabel('values:sets:expected_array')).toContain('lista');
    expect(scoringErrorLabel('values:sets:empty')).toContain('pelo menos um critério');
    expect(scoringErrorLabel('values:sets:too_many')).toContain('12 critérios');
    expect(scoringErrorLabel('values:sets:invalid_set')).toContain('inválido');
    expect(scoringErrorLabel('values:sets:audio:duplicate_id', labels)).toContain(
      'Já existe um critério `audio`',
    );
    expect(scoringErrorLabel('values:sets:audio:expected_label', labels)).toBe(
      'O critério Áudio precisa de um rótulo.',
    );
    expect(scoringErrorLabel('values:sets:audio:empty', labels)).toContain(
      'O critério Áudio precisa de pelo menos um valor',
    );
    expect(scoringErrorLabel('values:sets:audio:duplicate_value:jpn', labels)).toBe(
      'O critério Áudio já tem o valor jpn.',
    );
    expect(scoringErrorLabel('values:sets:audio:jpn:expected_integer', labels)).toContain(
      'inteiro',
    );
    expect(scoringErrorLabel('values:sets:audio:jpn:out_of_range', labels)).toContain(
      'entre -100 e 100',
    );
    expect(scoringErrorLabel('values:sets:audio:jpn:invalid_pattern:/[/', labels)).toContain(
      'inválido',
    );
    expect(scoringErrorLabel('values:sets:subs:missing_fallback')).toContain('`unknown`');
    expect(scoringErrorLabel('values:sets:subs:fallback_must_be_last')).toContain('reserva');
    // An unknown tail is shown verbatim instead of being swallowed.
    expect(scoringErrorLabel('values:sets:audio:jpn:new_code', labels)).toBe(
      'values:sets:audio:jpn:new_code',
    );
  });

  it('translates the category codes', () => {
    expect(scoringErrorLabel('categories:invalid:13')).toContain('formato 1_3');
    expect(scoringErrorLabel('categories:too_many')).toContain('10 categorias');
    expect(scoringErrorLabel('categories:expected_array')).toContain('lista');
  });
});
