import { BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SeriesRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import { currentSeason } from '../metadata/index.js';
import type { AnimeMetadata, MediaSeason } from '../metadata/index.js';
import { MetadataController } from './metadata.controller.js';
import type { AniListPort } from './series.providers.js';

/**
 * T42 acceptance for the two metadata routes: the search merges AniList with the local fallback,
 * ranks the result and honours `limit` (default 10, ceiling 20); the seasonal route validates its
 * vocabulary, defaults to the current cour and caps the page at 30.
 */

const media = (overrides: Partial<AnimeMetadata> = {}): AnimeMetadata => ({
  anilistId: 101_573,
  malId: 37_786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
  ...overrides,
});

const storedSeries = (overrides: Partial<Series> = {}): Series =>
  ({
    id: 1,
    anilistId: 42_000,
    malId: null,
    titleRomaji: 'Tokyo Revengers',
    titleEnglish: 'Tokyo Revengers',
    titleNative: null,
    synonyms: ['Tokyo Revengers (Sequel)'],
    format: 'TV',
    year: 2021,
    episodesTotal: 24,
    rootFolder: '/animes/Tokyo Revengers',
    monitored: true,
    autoDownload: true,
    coverImage: null,
    bannerImage: null,
    airings: undefined,
    airingStatus: 'FINISHED',
    nextEpisodeNumber: null,
    nextEpisodeAt: null,
    genres: ['Action'],
    studios: ['Liden Films'],
    averageScore: 72,
    description: null,
    seasonIndex: 1,
    scoreProfile: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }) as Series;

interface Harness {
  controller: MetadataController;
  search: ReturnType<typeof vi.fn>;
  season: ReturnType<typeof vi.fn>;
  seasonPage: ReturnType<typeof vi.fn>;
  searchTitles: ReturnType<typeof vi.fn>;
  /** The fake express response and the headers the route wrote on it. */
  response: Response;
  headers: Record<string, string>;
}

/**
 * A fake express response: only `setHeader` is used by the season route, and the headers are the
 * proof T63 asks for (cache age, TTL, window, "there is more"), so the tests read them by name.
 */
const responseSpy = (): { response: Response; headers: Record<string, string> } => {
  const headers: Record<string, string> = {};
  const response = {
    setHeader: (name: string, value: string): void => {
      headers[name.toLowerCase()] = String(value);
    },
  } as unknown as Response;
  return { response, headers };
};

const harness = (
  options: {
    remote?: AnimeMetadata[];
    seasonal?: AnimeMetadata[];
    hasNextPage?: boolean;
    local?: Series[];
    localError?: Error;
    now?: () => number;
  } = {},
): Harness => {
  const search = vi.fn(async () => options.remote ?? []);
  const entries = options.seasonal ?? [];
  const season = vi.fn(async (_season: MediaSeason, _year: number, _limit?: number) => entries);
  const seasonPage = vi.fn(
    async (
      _season: MediaSeason,
      _year: number,
      request: { page?: number; perPage?: number } = {},
    ) => ({
      entries,
      pageInfo: {
        page: request.page ?? 1,
        perPage: request.perPage ?? 20,
        total: entries.length,
        lastPage: 1,
        hasNextPage: options.hasNextPage ?? false,
      },
    }),
  );
  const searchTitles = vi.fn(async () => {
    if (options.localError !== undefined) throw options.localError;
    return options.local ?? [];
  });

  const aniList: AniListPort = {
    getById: vi.fn(async () => null),
    search,
    season,
    seasonPage,
  };
  const repo = { searchTitles } as unknown as SeriesRepository;
  const { response, headers } = responseSpy();

  return {
    controller: new MetadataController(aniList, repo),
    search,
    season,
    seasonPage,
    searchTitles,
    response,
    headers,
  };
};

describe('GET /api/v1/metadata/search (T42)', () => {
  it('answers an empty list for a blank query without asking AniList or the database', async () => {
    const test = harness();

    expect(await test.controller.search('   ', undefined)).toEqual([]);
    expect(test.search).not.toHaveBeenCalled();
    expect(test.searchTitles).not.toHaveBeenCalled();
  });

  it('defaults the limit to 10 and carries the match score', async () => {
    const test = harness({ remote: [media()] });

    const result = await test.controller.search('yagate', undefined);

    expect(test.search).toHaveBeenCalledWith('yagate', 10);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ anilistId: 101_573, titleRomaji: 'Yagate Kimi ni Naru' });
    expect(result[0]?.matchScore).toBeGreaterThanOrEqual(3);
    expect(result[0]?.matchScore).toBeLessThan(4);
  });

  it('honours limit=3 and clamps a ceiling request to 20', async () => {
    const remote = Array.from({ length: 25 }, (_, index) =>
      media({ anilistId: index + 1, titleRomaji: `Yagate Kimi ni Naru ${index + 1}` }),
    );

    const three = harness({ remote });
    expect(await three.controller.search('yagate kimi ni naru', '3')).toHaveLength(3);
    expect(three.search).toHaveBeenCalledWith('yagate kimi ni naru', 3);

    const ceiling = harness({ remote });
    const clamped = await ceiling.controller.search('yagate kimi ni naru', '100');
    expect(ceiling.search).toHaveBeenCalledWith('yagate kimi ni naru', 20);
    expect(clamped).toHaveLength(20);
  });

  it('falls back to the default limit for a non-numeric or zero value', async () => {
    const test = harness();
    await test.controller.search('yagate', 'nope');
    await test.controller.search('yagate', '0');
    expect(test.search.mock.calls.map((call) => call[1])).toEqual([10, 1]);
  });

  it('adds a stored synonym AniList did not answer, ahead of a weaker remote entry', async () => {
    const test = harness({
      remote: [
        media({
          anilistId: 7,
          titleRomaji: 'Tokyo Revengers Something Else',
          titleEnglish: null,
          titleNative: null,
        }),
      ],
      local: [storedSeries()],
    });

    const result = await test.controller.search('tokyo revengers sequel', undefined);

    expect(result[0]?.anilistId).toBe(42_000);
    expect(result[0]?.matchScore).toBeGreaterThan(result[1]?.matchScore ?? 0);
  });

  it('degrades to the AniList half when the local read fails', async () => {
    const test = harness({
      remote: [media()],
      localError: new Error('database is down'),
    });

    const result = await test.controller.search('yagate', undefined);
    expect(result.map((entry) => entry.anilistId)).toEqual([101_573]);
  });

  it('puts the right show on top for the two queries AniList answers with nothing today', async () => {
    for (const query of [
      'yagate kimi ni naru bloom into you',
      'shingeki no kyojin attack on titan',
    ]) {
      const test = harness({
        remote: [
          media(
            query.startsWith('yagate')
              ? {}
              : {
                  anilistId: 16_477,
                  titleRomaji: 'Shingeki no Kyojin',
                  titleEnglish: 'Attack on Titan',
                  titleNative: '進撃の巨人',
                },
          ),
          media({
            anilistId: 999,
            titleRomaji: 'Unrelated Show',
            titleEnglish: null,
            titleNative: null,
          }),
        ],
      });

      const result = await test.controller.search(query, undefined);
      expect(result[0]?.anilistId).toBe(query.startsWith('yagate') ? 101_573 : 16_477);
    }
  });
});

describe('GET /api/v1/metadata/season (T42/T63)', () => {
  /**
   * The route's own cache lives on disk. A spec file that let it write into `./data` would leak
   * entries between runs (and into the developer's checkout), so the whole file answers from
   * memory: the persistence itself is proved in `season-cache.spec.ts` / `season-listing.spec.ts`.
   */
  const previousCachePath = process.env['SEASON_CACHE_PATH'];
  beforeAll(() => {
    process.env['SEASON_CACHE_PATH'] = ':memory:';
  });
  afterAll(() => {
    if (previousCachePath === undefined) delete process.env['SEASON_CACHE_PATH'];
    else process.env['SEASON_CACHE_PATH'] = previousCachePath;
  });

  it('defaults to the current cour, the 20-entry page and page 1', async () => {
    const test = harness();
    const expected = currentSeason();

    const result = await test.controller.season(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      test.response,
    );

    expect(test.seasonPage).toHaveBeenCalledWith(expected.season, expected.year, {
      page: 1,
      perPage: 20,
    });
    expect(result).toEqual([]);
    expect(test.headers['x-season-page']).toBe('1');
    expect(test.headers['x-season-has-next']).toBe('false');
    expect(test.headers['x-season-cache']).toBe('miss');
  });

  it('accepts a lower-case season, clamps the page size at AniList ceiling and pages the cour', async () => {
    const test = harness({ seasonal: [media({ anilistId: 7 })], hasNextPage: true });

    const result = await test.controller.season(
      'winter',
      '2026',
      '99',
      '2',
      undefined,
      test.response,
    );

    // T63: the ceiling is 50 (AniList's `perPage`), not the old 30 — a cour holds 117 entries.
    expect(test.seasonPage).toHaveBeenCalledWith('WINTER', 2026, { page: 2, perPage: 50 });
    expect(result.map((entry) => entry.anilistId)).toEqual([7]);
    expect(test.headers['x-season-page']).toBe('2');
    expect(test.headers['x-season-has-next']).toBe('true');
    // WINTER 2026 seen from the FALL 2026 calendar cour is a *past* window, not the current one.
    expect(test.headers['x-season-window']).toBe('past');
  });

  it('reports the window, the TTL and the age of the page it serves', async () => {
    const test = harness({ seasonal: [media()] });
    const expected = currentSeason();

    await test.controller.season(
      expected.season,
      String(expected.year),
      undefined,
      undefined,
      undefined,
      test.response,
    );
    const first = { ...test.headers };

    // Second read: the api's own cache answers, and the headers say so with its age.
    await test.controller.season(
      expected.season,
      String(expected.year),
      undefined,
      undefined,
      undefined,
      test.response,
    );

    expect(first['x-season-cache']).toBe('miss');
    expect(first['x-season-cache-ttl-ms']).toBe(String(24 * 60 * 60 * 1000));
    expect(test.headers['x-season-cache']).toBe('hit');
    expect(Number(test.headers['x-season-cache-age-ms'])).toBeGreaterThanOrEqual(0);
    // One AniList call for the two reads, which is the whole point of the cache.
    expect(test.seasonPage).toHaveBeenCalledTimes(1);
  });

  it('reads past the cache on refresh=1 and replaces the stored page', async () => {
    const test = harness({ seasonal: [media()] });

    await test.controller.season('FALL', '2026', undefined, undefined, undefined, test.response);
    expect(test.headers['x-season-cache']).toBe('miss');

    await test.controller.season('FALL', '2026', undefined, undefined, undefined, test.response);
    expect(test.headers['x-season-cache']).toBe('hit');

    await test.controller.season('FALL', '2026', undefined, undefined, '1', test.response);
    expect(test.headers['x-season-cache']).toBe('miss');
    expect(test.seasonPage).toHaveBeenCalledTimes(2);
  });

  it('rejects an unknown season and a malformed year', async () => {
    const test = harness();

    await expect(
      test.controller.season('MONSOON', undefined, undefined, undefined, undefined, test.response),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      test.controller.season('WINTER', '20x6', undefined, undefined, undefined, test.response),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      test.controller.season('WINTER', '0', undefined, undefined, undefined, test.response),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(test.seasonPage).not.toHaveBeenCalled();
  });

  it('answers a source without seasonPage from season(), so an old double still works', async () => {
    const entries = Array.from({ length: 50 }, (_, index) => media({ anilistId: 11 + index }));
    const aniList = {
      getById: vi.fn(async () => null),
      search: vi.fn(async () => []),
      season: vi.fn(async () => entries),
    } as unknown as AniListPort;
    const controller = new MetadataController(aniList, {
      searchTitles: vi.fn(async () => []),
    } as unknown as SeriesRepository);
    const { response, headers } = responseSpy();

    const result = await controller.season('FALL', '2024', '50', undefined, undefined, response);

    expect(result).toHaveLength(50);
    expect(result[0]?.anilistId).toBe(11);
    expect(aniList.season).toHaveBeenCalledWith('FALL', 2024, 50);
    // Without `pageInfo` the only evidence of more is "the page came back full".
    expect(headers['x-season-has-next']).toBe('true');
  });

  it('writes every header of the SEASON_HEADERS table and nothing else', async () => {
    const test = harness({ seasonal: [media({ anilistId: 7 })], hasNextPage: true });

    await test.controller.season('winter', '2026', '50', '3', '1', test.response);

    expect(Object.keys(test.headers).sort()).toEqual([
      'x-season-cache',
      'x-season-cache-age-ms',
      'x-season-cache-ttl-ms',
      'x-season-has-next',
      'x-season-page',
      'x-season-per-page',
      'x-season-total',
      'x-season-window',
    ]);
    expect(test.headers['x-season-page']).toBe('3');
    expect(test.headers['x-season-per-page']).toBe('50');
    expect(test.headers['x-season-has-next']).toBe('true');
    expect(test.headers['x-season-total']).toBe('1');
    // WINTER 2026 opened in January, so the route reads it as a past cour.
    expect(test.headers['x-season-window']).toBe('past');
    // `refresh=1` reads past the cache, so this answer is a miss by construction.
    expect(test.headers['x-season-cache']).toBe('miss');
  });
});
