import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, QueueItemWithContext, Release } from '../db/types.js';
import type { EpisodeListContext } from './series.episodes.js';
import { buildEpisodeList, episodeStatus } from './series.episodes.js';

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
  publishedAt: null,
  fetchedAt: FETCHED_AT,
  ...overrides,
});

const namedRelease = (episodes: number[], season: number | null = 1): Release =>
  releaseRow({ parsed: parsedShape({ season, episodes }) });

/** Fixed clock so `upcoming`/`ready` never depend on the day the suite runs (T20.1). */
const NOW = '2026-11-04T12:00:00.000Z';

const context = { seriesId: SERIES_ID, monitored: true, season: 1, now: NOW };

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
        status: 'ready',
        download: null,
        pack: null,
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
        status: 'imported',
        download: null,
        pack: null,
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

/** One queue row joined with its release context, as `listBySeriesWithContext` returns it. */
let nextQueueId = 1;

const queueItem = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: `queue-${nextQueueId++}`,
  seriesId: SERIES_ID,
  releaseId: null,
  season: 1,
  episodes: [1],
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:10:00.000Z',
  seriesTitle: 'Yagate Kimi ni Naru',
  release: null,
  ...overrides,
});

const downloadWithDate = (publishedAt: string): QueueItemWithContext =>
  queueItem({ release: releaseRow({ publishedAt }) });

describe('buildEpisodeList — air dates (T9.17)', () => {
  it('prefers the persisted row date over AniList and the release', () => {
    const list = buildEpisodeList([episodeRow({ airDate: '2018-10-05' })], [], 1, {
      ...context,
      airDates: { 1: '2018-10-12T15:30:00.000Z' },
      downloads: [downloadWithDate('2018-10-19T15:30:00.000Z')],
    });

    expect(list[0]?.airDate).toBe('2018-10-05');
  });

  it('falls back to the AniList schedule when the row has no date', () => {
    const list = buildEpisodeList([episodeRow({ airDate: null })], [], 1, {
      ...context,
      airDates: { 1: '2018-10-12T15:30:00.000Z' },
      downloads: [downloadWithDate('2018-10-19T15:30:00.000Z')],
    });

    expect(list[0]?.airDate).toBe('2018-10-12T15:30:00.000Z');
  });

  it('falls back to the release behind the download, then to null', () => {
    const withDownload = buildEpisodeList([], [], 1, {
      ...context,
      downloads: [downloadWithDate('2018-10-19T15:30:00.000Z')],
    });
    expect(withDownload[0]?.airDate).toBe('2018-10-19T15:30:00.000Z');

    const withoutAny = buildEpisodeList([episodeRow()], [], 1, context);
    expect(withoutAny[0]?.airDate).toBeNull();
  });
});

describe('buildEpisodeList — status and pack (T9.17)', () => {
  it('computes the status in the contract order', () => {
    const imported = buildEpisodeList([episodeRow({ hasFile: true })], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'downloading' })],
    });
    expect(imported[0]?.status).toBe('imported');

    const downloading = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'importing' })],
    });
    expect(downloading[0]?.status).toBe('downloading');

    const untracked = buildEpisodeList([], [], 1, { ...context, monitored: false });
    expect(untracked[0]?.status).toBe('untracked');

    const ready = buildEpisodeList([episodeRow()], [], 1, context);
    expect(ready[0]?.status).toBe('ready');
  });

  it('does not call a queued or imported row a download, while a failed row is failed', () => {
    for (const state of ['queued', 'imported', 'cancelled'] as const) {
      const list = buildEpisodeList([episodeRow()], [], 1, {
        ...context,
        downloads: [queueItem({ state })],
      });
      expect(list[0]?.status).toBe('ready');
    }

    const failed = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'failed' })],
    });
    expect(failed[0]?.status).toBe('failed');
  });

  it('prefers the newest active row over a newer finished one', () => {
    const list = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [
        queueItem({
          id: 'active',
          state: 'published',
          createdAt: '2026-10-01T03:00:00.000Z',
          release: releaseRow({ publishedAt: '2018-10-05T15:30:00.000Z' }),
        }),
        queueItem({
          id: 'finished',
          state: 'imported',
          createdAt: '2026-10-30T03:00:00.000Z',
          release: releaseRow({ publishedAt: '2018-10-12T15:30:00.000Z' }),
        }),
      ],
    });

    expect(list[0]?.status).toBe('downloading');
    expect(list[0]?.airDate).toBe('2018-10-05T15:30:00.000Z');
  });

  it('labels a multi-episode download with the position of this episode (2 de 3)', () => {
    const list = buildEpisodeList(persistedRows(3), [], 3, {
      ...context,
      downloads: [queueItem({ episodes: [1, 2, 3] })],
    });

    expect(list[1]).toMatchObject({
      number: 2,
      status: 'downloading',
      pack: { position: 2, total: 3 },
    });
    expect(list[0]?.pack).toEqual({ position: 1, total: 3 });
    expect(list[2]?.pack).toEqual({ position: 3, total: 3 });
  });

  it('gives a single-episode download no pack and a synthetic row the series monitor flag', () => {
    const list = buildEpisodeList([], [], 1, {
      ...context,
      downloads: [queueItem({ episodes: [1], state: 'published' })],
    });

    expect(list[0]).toMatchObject({
      status: 'downloading',
      pack: null,
      monitored: true,
      synthetic: true,
    });
  });
});

describe('buildEpisodeList — the six states and the covering download (T20.1)', () => {
  const now = new Date(NOW);
  const future = '2026-11-07T15:30:00.000Z';
  const past = '2020-10-03T12:00:00.000Z';

  it('imported wins over an active download, a failure and a future air date', () => {
    const list = buildEpisodeList([episodeRow({ hasFile: true, airDate: future })], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'downloading' })],
    });

    expect(list[0]?.status).toBe('imported');
  });

  it('downloading beats a newer failed row', () => {
    const list = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [
        queueItem({
          id: 'failed-newer',
          state: 'failed',
          createdAt: '2026-10-30T03:00:00.000Z',
        }),
        queueItem({
          id: 'active-older',
          state: 'downloading',
          createdAt: '2026-10-01T03:00:00.000Z',
        }),
      ],
    });

    expect(list[0]?.status).toBe('downloading');
    expect(list[0]?.download).toEqual({ queueItemId: 'active-older', state: 'downloading' });
  });

  it('failed beats ready', () => {
    const list = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'failed' })],
    });

    expect(list[0]?.status).toBe('failed');
  });

  it('untracked beats upcoming', () => {
    const list = buildEpisodeList([episodeRow({ airDate: future, monitored: false })], [], 1, {
      ...context,
      monitored: false,
    });

    expect(list[0]?.status).toBe('untracked');
  });

  it('answers upcoming for a future air date, and ready for a past or null one', () => {
    expect(episodeStatus(false, true, null, future, now)).toBe('upcoming');
    expect(episodeStatus(false, true, null, past, now)).toBe('ready');
    expect(episodeStatus(false, true, null, null, now)).toBe('ready');
    // An unparseable date, or a missing clock, is not upcoming either.
    expect(episodeStatus(false, true, null, 'not a date', now)).toBe('ready');
    expect(episodeStatus(false, true, null, future, new Date(''))).toBe('ready');
  });

  it('carries the covering queue id and state, and null when nothing covers the episode', () => {
    const covered = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ id: 'covering', state: 'published' })],
    });
    expect(covered[0]).toMatchObject({
      status: 'downloading',
      download: { queueItemId: 'covering', state: 'published' },
    });

    const uncovered = buildEpisodeList([episodeRow()], [], 1, context);
    expect(uncovered[0]?.download).toBeNull();

    const otherSeason = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ season: 2 })],
    });
    expect(otherSeason[0]?.download).toBeNull();
  });

  it('reads the synthetic row date against the clock, so a future row is upcoming', () => {
    const list = buildEpisodeList([], [], 1, {
      ...context,
      airDates: { 1: future },
    });

    expect(list[0]).toMatchObject({ status: 'upcoming', airDate: future, download: null });
  });
});

/**
 * A releasing season whose episode count AniList does not know still has a future.
 *
 * The list used to stop at the highest number a release named, so the next episode of a weekly show
 * never had a row: nothing to show as pending, and nothing for the sweep to grab once it aired. The
 * AniList schedule (and the announced next episode) now extend that season — and only that one: a
 * usable count stays authoritative, and a series that stopped releasing does not grow a row.
 */
describe('buildEpisodeList — a releasing season without a known count', () => {
  const schedule = {
    5: '2026-11-07T15:30:00.000Z',
    6: '2026-11-14T15:30:00.000Z',
  };

  const releasing = (overrides: Partial<EpisodeListContext> = {}): EpisodeListContext => ({
    ...context,
    airingStatus: 'RELEASING',
    airDates: schedule,
    nextEpisodeNumber: 5,
    ...overrides,
  });

  it('extends past the last episode a release names to the ones the schedule announces', () => {
    const list = buildEpisodeList(persistedRows(3), [namedRelease([4])], null, releasing());

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3, 4, 5, 6]);
    // The future rows carry the very date AniList published, so the screen can tell them apart from
    // the episodes that already aired without any extra field.
    expect(list.slice(4)).toEqual([
      {
        id: null,
        seriesId: SERIES_ID,
        season: 1,
        number: 5,
        title: null,
        airDate: '2026-11-07T15:30:00.000Z',
        monitored: true,
        hasFile: false,
        file: null,
        status: 'upcoming',
        download: null,
        pack: null,
        synthetic: true,
      },
      {
        id: null,
        seriesId: SERIES_ID,
        season: 1,
        number: 6,
        title: null,
        airDate: '2026-11-14T15:30:00.000Z',
        monitored: true,
        hasFile: false,
        file: null,
        status: 'upcoming',
        download: null,
        pack: null,
        synthetic: true,
      },
    ]);
  });

  it('lists the announced next episode when the schedule names none', () => {
    const list = buildEpisodeList(
      persistedRows(3),
      [],
      null,
      releasing({ airDates: {}, nextEpisodeNumber: 4 }),
    );

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3, 4]);
    expect(list.at(-1)).toMatchObject({ number: 4, synthetic: true, airDate: null });
  });

  it('stops at the last known episode once the series is no longer releasing', () => {
    const list = buildEpisodeList(
      persistedRows(3),
      [namedRelease([4])],
      null,
      releasing({ airingStatus: 'FINISHED' }),
    );

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3, 4]);
    // Episode 4 comes from the release, and the finished series stops there: the schedule entries
    // for 5 and 6 are not episodes the season still owes.
    expect(list.some((episode) => episode.number > 4)).toBe(false);
  });

  it('keeps a usable AniList count authoritative while the series releases', () => {
    const list = buildEpisodeList(
      [],
      [],
      12,
      releasing({
        airDates: { ...schedule, 13: '2026-11-21T15:30:00.000Z' },
        nextEpisodeNumber: 13,
      }),
    );

    expect(list).toHaveLength(12);
    expect(list.at(-1)).toMatchObject({ number: 12, synthetic: true });
  });

  it('leaves an unknown count without airing facts exactly as it was', () => {
    const list = buildEpisodeList(persistedRows(3), [namedRelease([4])], null, context);

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3, 4]);
  });

  it('ignores an unusable schedule key instead of inventing an episode', () => {
    const list = buildEpisodeList(
      persistedRows(2),
      [],
      null,
      releasing({
        airDates: {
          x: 'not a number',
          0: '2026-11-07T15:30:00.000Z',
          '-3': '2026-11-14T15:30:00.000Z',
        } as unknown as Record<number, string>,
        nextEpisodeNumber: null,
      }),
    );

    expect(list.map((episode) => episode.number)).toEqual([1, 2]);
  });
});
