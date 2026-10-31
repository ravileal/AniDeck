import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, Release } from '../db/types.js';
import { buildEpisodeList } from './series.episodes.js';

/**
 * T9.10 — the episode list of a series is complete by construction.
 *
 * The builder is pure, so every rule of the spec (union, expected numbers, synthetic rows, season
 * isolation, ordering, defensive `parsed`) is asserted here without HTTP or a database. The route
 * acceptance (both readers agree, coverage lists a synthetic episode, coverage never searches) lives
 * in `test/series/episodes.spec.ts`, against the real `AppModule`.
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

const context = { seriesId: SERIES_ID, monitored: true };

const persistedRows = (count: number, season = 1): Episode[] =>
  Array.from({ length: count }, (_unused, index) =>
    episodeRow({ id: 100 + index, season, number: index + 1 }),
  );

describe('buildEpisodeList — union of persisted rows and expected numbers', () => {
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

  it('extends a 13-episode series to 14 when a release names E14', () => {
    const list = buildEpisodeList(persistedRows(13), [namedRelease([14])], 13, context);

    expect(list).toHaveLength(14);
    expect(list.map((episode) => episode.number)).toEqual(
      Array.from({ length: 14 }, (_unused, index) => index + 1),
    );
    expect(list[13]).toMatchObject({ id: null, season: 1, number: 14, synthetic: true });
    expect(list.slice(0, 13).every((episode) => episode.synthetic === false)).toBe(true);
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
    const list = buildEpisodeList([], [], null, { seriesId: SERIES_ID, monitored: true });

    expect(list).toEqual([]);
    const withTotal = buildEpisodeList([], [], 2, { seriesId: SERIES_ID, monitored: false });
    expect(withTotal.map((episode) => episode.monitored)).toEqual([false, false]);
  });

  it('keeps seasons isolated: a season-2 release never inflates season 1', () => {
    const list = buildEpisodeList(
      [episodeRow({ number: 1 })],
      [namedRelease([5], 2), namedRelease([2], 1)],
      null,
      context,
    );

    expect(list.map((episode) => `${episode.season}:${episode.number}`)).toEqual([
      '1:1',
      '1:2',
      '2:5',
    ]);
    expect(
      list.filter((episode) => episode.season === 2).map((episode) => episode.synthetic),
    ).toEqual([true]);
  });

  it('does not inflate season 2 with episodesTotal, only with that season rows or releases', () => {
    const list = buildEpisodeList(
      [episodeRow({ id: 200, season: 2, number: 1 })],
      [namedRelease([7], 1)],
      13,
      context,
    );

    expect(list.filter((episode) => episode.season === 2).map((episode) => episode.number)).toEqual(
      [1],
    );
    expect(list.filter((episode) => episode.season === 1).map((episode) => episode.number)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
    expect(list.find((episode) => episode.season === 2 && episode.number === 7)).toBeUndefined();
  });

  it('treats a release with no parsed season as season 1', () => {
    const list = buildEpisodeList([], [namedRelease([3], null)], null, context);

    expect(list).toHaveLength(3);
    expect(list.every((episode) => episode.season === 1 && episode.synthetic)).toBe(true);
  });

  it('orders by season ascending and then by number ascending', () => {
    const list = buildEpisodeList(
      [
        episodeRow({ id: 201, season: 2, number: 2 }),
        episodeRow({ id: 101, season: 1, number: 2 }),
        episodeRow({ id: 200, season: 2, number: 1 }),
      ],
      [namedRelease([1], 1), namedRelease([3], 2)],
      2,
      context,
    );

    expect(list.map((episode) => `${episode.season}:${episode.number}`)).toEqual([
      '1:1',
      '1:2',
      '2:1',
      '2:2',
      '2:3',
    ]);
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
