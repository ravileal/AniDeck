import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScoringRequestError,
  cleanProfile,
  fetchScoring,
  previewScoring,
  profilePatch,
  saveScoring,
  scoringErrorLabel,
} from './scoring';
import type { ScoringDTO, ScoringProfile } from './scoring';

/**
 * T9.11 web data access: the three routes, the "only changed keys" PATCH body, and the fact that a
 * 400 keeps every validation string (translated to PT-BR) instead of collapsing to one message.
 */

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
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
  seriesId: 7,
  profile,
  defaults: profile,
  stored: false,
  attributes: [],
  releaseCount: 0,
};

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubFetch = (status: number, body: unknown): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(() => Promise.resolve(jsonResponse(status, body)));
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('scoring api', () => {
  it('loads the effective profile, defaults and attributes', async () => {
    const fetchMock = stubFetch(200, dto);

    await expect(fetchScoring(7)).resolves.toEqual(dto);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/series/7/scoring');
  });

  it('PATCHes exactly the body it was given', async () => {
    const fetchMock = stubFetch(200, dto);

    await saveScoring(7, { weights: { subsEng: 5 } });

    const call = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe('/api/v1/series/7/scoring');
    expect(call[1].method).toBe('PATCH');
    expect(JSON.parse(String(call[1].body))).toEqual({ weights: { subsEng: 5 } });
  });

  it('previews with the optional season/episode query', async () => {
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
      message: ['weights:subsEng:out_of_range', 'weights:unknown_key:nope'],
      errors: ['weights:subsEng:out_of_range', 'weights:unknown_key:nope'],
    });

    const error = await saveScoring(7, { weights: { subsEng: 101 } }).catch(
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(ScoringRequestError);
    const typed = error as ScoringRequestError;
    expect(typed.status).toBe(400);
    expect(typed.errors).toEqual(['weights:subsEng:out_of_range', 'weights:unknown_key:nope']);
    expect(typed.errors.map(scoringErrorLabel)).toEqual([
      'O peso subsEng precisa ficar entre -100 e 100.',
      'Peso desconhecido: nope.',
    ]);
  });
});

describe('profilePatch', () => {
  it('carries only the weight the user changed', () => {
    const changed = { ...profile, weights: { ...profile.weights, subsEng: 5 } };

    expect(profilePatch(profile, changed)).toEqual({ weights: { subsEng: 5 } });
  });

  it('carries only the list that changed, trimmed', () => {
    const changed = cleanProfile({ ...profile, preferredGroups: [' SubsPlease ', ''] });

    expect(profilePatch(profile, changed)).toEqual({ preferredGroups: ['SubsPlease'] });
  });

  it('is empty when nothing changed', () => {
    expect(profilePatch(profile, cleanProfile(profile))).toEqual({});
  });

  it('carries preferPtbr and maxSizeGb when they change', () => {
    const changed = { ...profile, preferPtbr: false, maxSizeGb: 8 };

    expect(profilePatch(profile, changed)).toEqual({ preferPtbr: false, maxSizeGb: 8 });
  });
});

describe('scoringErrorLabel', () => {
  it('translates the validation codes and passes unknown codes through', () => {
    expect(scoringErrorLabel('weights:subsEng:expected_integer')).toContain('inteiro');
    expect(scoringErrorLabel('weights:expected_object')).toContain('objeto');
    expect(scoringErrorLabel('preferPtbr:expected_boolean')).toContain('verdadeiro ou falso');
    expect(scoringErrorLabel('maxSizeGb:expected_positive_number')).toContain('positivo');
    expect(scoringErrorLabel('required:expected_array')).toContain('lista required');
    expect(scoringErrorLabel('aliases:invalid_pattern:/[/')).toContain('inválido');
    expect(scoringErrorLabel('something:new')).toBe('something:new');
  });
});
