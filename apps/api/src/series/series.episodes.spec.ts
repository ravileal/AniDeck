import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, Release } from '../db/types.js';
import { buildEpisodeList } from './series.episodes.js';

/**
 * T9.10 + T9.15 — the episode list of a tracked item is one complete season.
 *
 * The builder is pure, so every rule of the spec (single-season rows, foreign-season releases
 * ignored, expected numbers, synthetic rows, ordering, defensive `parsed`) is asserted here without
 * HTTP or a database. The route acceptance (both readers agree, another season answers empty,
 * coverage scope) lives in `test/series/episodes.spec.ts`, against the real `AppModule`.
 */

const SERIES_ID = 3;
const FETCHED_AT = '2026-10-30T03:00:00.000Z';

const episodeRow = (overrides: Partial<Episode> = {}): Episode => ({
  id: 100,
  seriesId: SERIES_ID,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  file: null,
  ...overrides,
});

const parsedShape = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
  ({
    resolution: '1080p',
    source: null,
    codec: null,
    audio: [],
    group: 'SubsPlease',
    season: 1,
    episodes: [1],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
    ...overrides,
  }) as ParsedReleaseData;

let nextReleaseId = 1;

const releaseRow = (overrides: Partial<Release> = {}): Release => ({
  id: nextReleaseId++,
  seriesId: SERIES_ID,
  indexer: 'nyaa',
  title: 'release',
  guid: `guid:${nextReleaseId}`,
  infoHash: null,
  size: 1_000_000_000,
  seeders: 5,
  category: null,
  parsed: parsedShape(),
  score: 50,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  fetchedAt: FETCHED_AT,
  ...overrides,
});

const namedRelease = (episodes: number[], season: number | null = 1): Release =>
  releaseRow({ parsed: parsedShape({ season, episodes }) });

const context = { seriesId: SERIES_ID, monitored: true, season: 1 };

const persistedRows = (count: number, season = 1): Episode[] =>
  Array.from({ length: count }, (_unused, index) =>
    episodeRow({ id: 100 + index, season, number: index + 1 }),
  );

describe('buildEpisodeList — one complete season', () => {
  it('creates one synthetic row for a null episode total with a release for E1', () => {
    const list = buildEpisodeList([], [namedRelease([1])], null, context);

    expect(list).toEqual([
      {
        id: null,
        seriesId: SERIES_ID,
        season: 1,
        number: 1,
        title: null,
        airDate: null,
        monitored: true,
        hasFile: false,
        file: null,
        synthetic: true,
      },
    ]);
  });

  it('keeps a 13-episode series at 13 when a same-season release names E14', () => {
    const list = buildEpisodeList(persistedRows(13), [namedRelease([14])], 13, context);

    expect(list).toHaveLength(13);
    expect(list.map((episode) => episode.number)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
    expect(list.every((episode) => episode.synthetic === false)).toBe(true);
  });

  it('keeps the persisted title, airDate, monitored and hasFile on a real row', () => {
    const file = {
      id: 7,
      episodeId: 100,
      path: '/library/E01.mkv',
      size: 1_500_000_000,
      quality: '1080p',
      releaseGroup: 'SubsPlease',
      importedAt: FETCHED_AT,
    };
    const row = episodeRow({
      title: 'O primeiro episódio',
      airDate: '2018-10-05',
      monitored: false,
      hasFile: true,
      file,
    });

    const list = buildEpisodeList([row], [], 1, context);

    expect(list).toEqual([
      {
        id: 100,
        seriesId: SERIES_ID,
        season: 1,
        number: 1,
        title: 'O primeiro episódio',
        airDate: '2018-10-05',
        monitored: false,
        hasFile: true,
        file,
        synthetic: false,
      },
    ]);
  });

  it('gives synthetic rows the series monitor flag, not a hardcoded true', () => {
    expect(buildEpisodeList([], [], null, { ...context, monitored: true })).toEqual([]);

    const withTotal = buildEpisodeList([], [], 2, { ...context, monitored: false });
    expect(withTotal.map((episode) => episode.monitored)).toEqual([false, false]);
  });

  it('ignores a persisted row of another season', () => {
    const list = buildEpisodeList(
      [episodeRow({ id: 200, season: 2, number: 5 }), episodeRow({ number: 1 })],
      [],
      null,
      context,
    );

    expect(list.map((episode) => `${episode.season}:${episode.number}`)).toEqual(['1:1']);
  });

  it('ignores a release of another season entirely: no number, no expected episode', () => {
    const list = buildEpisodeList(
      [episodeRow({ number: 2 })],
      [namedRelease([5], 2), namedRelease([1], 1)],
      2,
      context,
    );

    expect(list.map((episode) => `${episode.season}:${episode.number}`)).toEqual(['1:1', '1:2']);
  });

  it('applies episodesTotal to the series season, even when the series is season 2', () => {
    const list = buildEpisodeList(
      [episodeRow({ id: 200, season: 2, number: 1 })],
      [namedRelease([7], 2), namedRelease([12], 1)],
      12,
      { ...context, season: 2 },
    );

    expect(list.map((episode) => `${episode.season}:${episode.number}`)).toEqual(
      Array.from({ length: 12 }, (_unused, index) => `2:${index + 1}`),
    );
    expect(list.map((episode) => episode.synthetic)).toEqual([
      false,
      ...Array.from({ length: 11 }, () => true),
    ]);
  });

  it('treats a release with no parsed season as the series season', () => {
    const seasonOne = buildEpisodeList([], [namedRelease([3], null)], null, context);
    expect(seasonOne.map((episode) => `${episode.season}:${episode.number}`)).toEqual([
      '1:1',
      '1:2',
      '1:3',
    ]);

    const seasonTwo = buildEpisodeList([], [namedRelease([3], null)], null, {
      ...context,
      season: 2,
    });
    expect(seasonTwo.map((episode) => `${episode.season}:${episode.number}`)).toEqual([
      '2:1',
      '2:2',
      '2:3',
    ]);
  });

  it('orders by number ascending regardless of input order', () => {
    const list = buildEpisodeList(
      [episodeRow({ id: 102, number: 3 }), episodeRow({ id: 100, number: 1 })],
      [namedRelease([2])],
      3,
      context,
    );

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3]);
  });
});

describe('buildEpisodeList — the AniList total bounds the season', () => {
  it('does not extend 25 with a season-less release naming E84', () => {
    const list = buildEpisodeList([], [namedRelease([84], null)], 25, context);

    expect(list).toHaveLength(25);
    expect(list.at(-1)).toMatchObject({ number: 25, season: 1, synthetic: true });
  });

  it('yields 25 rows for a release mislabelled season 1 that names 1..87', () => {
    const oneToEightySeven = Array.from({ length: 87 }, (_unused, index) => index + 1);
    const list = buildEpisodeList([], [namedRelease(oneToEightySeven, 1)], 25, context);

    expect(list).toHaveLength(25);
    expect(list.map((episode) => episode.number)).toEqual(
      Array.from({ length: 25 }, (_unused, index) => index + 1),
    );
  });

  it('does not extend 25 with a same-season release naming E30', () => {
    const list = buildEpisodeList([], [namedRelease([30], 1)], 25, context);

    expect(list).toHaveLength(25);
    expect(list.some((episode) => episode.number === 30)).toBe(false);
  });

  it('always lists a persisted row, even above the AniList total', () => {
    const list = buildEpisodeList([episodeRow({ id: 130, number: 30 })], [], 25, context);

    expect(list).toHaveLength(26);
    expect(list.at(-1)).toMatchObject({ id: 130, number: 30, synthetic: false });
  });

  it('still extends to 84 when the AniList total is unknown', () => {
    const list = buildEpisodeList([], [namedRelease([84], null)], null, context);

    expect(list).toHaveLength(84);
    expect(list.at(-1)).toMatchObject({ number: 84, synthetic: true });
  });
});

describe('buildEpisodeList — defensive parsed column', () => {
  it('ignores garbage parsed values instead of throwing', () => {
    const list = buildEpisodeList(
      [],
      [
        releaseRow({ parsed: {} }),
        releaseRow({ parsed: 'x' as unknown as ParsedReleaseData }),
        releaseRow({
          parsed: { episodes: ['1', null, 3.5] } as unknown as ParsedReleaseData,
        }),
        releaseRow({ parsed: { episodes: [0, -2] } as unknown as ParsedReleaseData }),
        releaseRow({ parsed: { episodes: [1] } as unknown as ParsedReleaseData }),
      ],
      null,
      context,
    );

    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ number: 1, synthetic: true });
  });

  it('answers an empty list when episodesTotal is 0 and there are no rows or releases', () => {
    expect(buildEpisodeList([], [], 0, context)).toEqual([]);
  });

  it('ignores a negative or fractional episodesTotal', () => {
    expect(buildEpisodeList([], [], -5, context)).toEqual([]);
    expect(buildEpisodeList([], [], 3.5, context)).toEqual([]);
  });
});
