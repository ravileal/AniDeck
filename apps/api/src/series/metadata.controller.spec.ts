import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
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
  searchTitles: ReturnType<typeof vi.fn>;
}

const harness = (
  options: {
    remote?: AnimeMetadata[];
    local?: Series[];
    localError?: Error;
  } = {},
): Harness => {
  const search = vi.fn(async () => options.remote ?? []);
  const season = vi.fn(async (_season: MediaSeason, _year: number, _limit?: number) => []);
  const searchTitles = vi.fn(async () => {
    if (options.localError !== undefined) throw options.localError;
    return options.local ?? [];
  });

  const aniList: AniListPort = {
    getById: vi.fn(async () => null),
    search,
    season,
  };
  const repo = { searchTitles } as unknown as SeriesRepository;

  return { controller: new MetadataController(aniList, repo), search, season, searchTitles };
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

describe('GET /api/v1/metadata/season (T42)', () => {
  it('defaults to the current cour and the 20-entry page', async () => {
    const test = harness();
    const expected = currentSeason();

    const result = await test.controller.season(undefined, undefined, undefined);

    expect(test.season).toHaveBeenCalledWith(expected.season, expected.year, 20);
    expect(result).toEqual([]);
  });

  it('accepts a lower-case season and clamps the page at 30', async () => {
    const test = harness();
    await test.controller.season('winter', '2026', '99');
    expect(test.season).toHaveBeenCalledWith('WINTER', 2026, 30);
  });

  it('rejects an unknown season and a malformed year', async () => {
    const test = harness();

    await expect(test.controller.season('MONSOON', undefined, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(test.controller.season('WINTER', '20x6', undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(test.controller.season('WINTER', '0', undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(test.season).not.toHaveBeenCalled();
  });
});
