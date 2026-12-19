import { describe, expect, it } from 'vitest';
import type { Episode, ParsedReleaseData, QueueItemWithContext, Release } from '../db/types.js';
import type { EpisodeListContext } from './series.episodes.js';
import { buildEpisodeList, episodeStatus, projectAirDates } from './series.episodes.js';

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
  watched: false,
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

/** `number → ISO-8601` for a run of episodes `cadenceDays` apart, starting at `first` (T23.2). */
const scheduleOf = (
  numbers: readonly number[],
  first: string,
  cadenceDays = 7,
): Record<number, string> =>
  Object.fromEntries(
    numbers.map((number, index) => [
      number,
      new Date(Date.parse(first) + index * cadenceDays * 86_400_000).toISOString(),
    ]),
  ) as Record<number, string>;

/** `count` copies of `value`, for the status assertions below. */
const repeated = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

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
        watched: false,
        file: null,
        status: 'ready',
        // T26.1: no date and no announced next episode is an unknown date, never "aired".
        aired: false,
        download: null,
        pack: null,
        synthetic: true,
        progress: null,
        thumbUrl: null,
        // T47: a synthetic row has no file, so there is nothing the player could open.
        playback: { state: 'no_file', reason: null },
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
      watched: false,
      file,
    });

    const list = buildEpisodeList([row], [], 1, {
      ...context,
      playerVerdicts: new Map([[1, { ok: true, reason: null }]]),
    });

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
        watched: false,
        file,
        status: 'imported',
        // T26.1: the row's own air date is in the past, so the episode has aired.
        aired: true,
        download: null,
        pack: null,
        synthetic: false,
        progress: null,
        thumbUrl: null,
        // T47: the file is in place and nobody has judged it, which is `ready` (not a failure).
        playback: { state: 'ready', reason: null },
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
  queuePriority: 0,
  jumpedAt: null,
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
    const imported = buildEpisodeList(
      [
        episodeRow({
          hasFile: true,
          file: {
            id: 7,
            episodeId: 100,
            path: '/library/E01.mkv',
            size: 10,
            quality: null,
            releaseGroup: null,
            importedAt: FETCHED_AT,
          },
        }),
      ],
      [],
      1,
      {
        ...context,
        downloads: [queueItem({ state: 'downloading' })],
        playerVerdicts: new Map([[1, { ok: true, reason: null }]]),
      },
    );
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

  it('does not call an imported or cancelled row a download, while queued and failed rows speak', () => {
    for (const state of ['imported', 'cancelled'] as const) {
      const list = buildEpisodeList([episodeRow()], [], 1, {
        ...context,
        downloads: [queueItem({ state })],
      });
      expect(list[0]?.status).toBe('ready');
    }

    // T40: a grab whose hub is not answering stays `queued`; that is a download in flight, not a
    // reason to fall back to an older row of the same episode.
    const queued = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'queued' })],
    });
    expect(queued[0]?.status).toBe('downloading');

    const failed = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'failed' })],
    });
    expect(failed[0]?.status).toBe('failed');
  });

  it('reads a queued row as in flight over an older failed one (T40)', () => {
    // The shape that broke "assistir enquanto baixa": a fresh grab still queued next to the failed
    // row of a previous attempt. Newest-in-any-state picked the failed one and the screen said the
    // wait was over before it began.
    const list = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [
        queueItem({
          id: 'old',
          state: 'failed',
          createdAt: '2026-10-01T03:00:00.000Z',
        }),
        queueItem({
          id: 'fresh',
          state: 'queued',
          createdAt: '2026-11-14T03:00:00.000Z',
        }),
      ],
    });
    expect(list[0]?.status).toBe('downloading');
    expect(list[0]?.download).toMatchObject({ queueItemId: 'fresh', state: 'queued' });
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
      progress: null,
      thumbUrl: null,
    });
  });
});

describe('buildEpisodeList — the six states and the covering download (T20.1)', () => {
  const [now, future, past] = [
    new Date(NOW),
    '2026-11-07T15:30:00.000Z',
    '2020-10-03T12:00:00.000Z',
  ] as const;

  it('imported wins over an active download, a failure and a future air date', () => {
    const list = buildEpisodeList(
      [
        episodeRow({
          hasFile: true,
          airDate: future,
          file: {
            id: 7,
            episodeId: 100,
            path: '/library/E01.mkv',
            size: 10,
            quality: null,
            releaseGroup: null,
            importedAt: FETCHED_AT,
          },
        }),
      ],
      [],
      1,
      {
        ...context,
        downloads: [queueItem({ state: 'downloading' })],
        playerVerdicts: new Map([[1, { ok: true, reason: null }]]),
      },
    );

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
    // T25.1 carries the torrent hash so the screen can join the live progress sample; T71 adds the
    // phase the screens read (`downloading` here: the row is past the preparation leg).
    expect(list[0]?.download).toEqual({
      queueItemId: 'active-older',
      state: 'downloading',
      infoHash: null,
      phase: 'downloading',
      prepareError: null,
      // T85: the row's own reason travels with the episode, so a failed one can explain itself.
      lastError: null,
      jumpedAt: null,
    });
  });

  it('carries the reason the download ended, so the failure can be explained (T85)', () => {
    const list = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ state: 'failed', lastError: 'no_healthy_peers' })],
    });

    // Without this field every failed row could only say "the download failed": the sentence the
    // failure modal prints is the api's own reason, never a generic one invented by the screen.
    expect(list[0]?.download?.lastError).toBe('no_healthy_peers');
    expect(list[0]?.download?.phase).toBe('failed');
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
    expect(
      episodeStatus({ hasFile: false, monitored: true, match: null, airDate: future, now }),
    ).toBe('upcoming');
    expect(
      episodeStatus({ hasFile: false, monitored: true, match: null, airDate: past, now }),
    ).toBe('ready');
    expect(
      episodeStatus({ hasFile: false, monitored: true, match: null, airDate: null, now }),
    ).toBe('ready');
    // An unparseable date, or a missing clock, is not upcoming either.
    expect(
      episodeStatus({ hasFile: false, monitored: true, match: null, airDate: 'not a date', now }),
    ).toBe('ready');
    expect(
      episodeStatus({
        hasFile: false,
        monitored: true,
        match: null,
        airDate: future,
        now: new Date(''),
      }),
    ).toBe('ready');
  });

  it('carries the covering queue id and state, and null when nothing covers the episode', () => {
    const covered = buildEpisodeList([episodeRow()], [], 1, {
      ...context,
      downloads: [queueItem({ id: 'covering', state: 'published', infoHash: 'ABC123def456' })],
    });
    expect(covered[0]).toMatchObject({
      status: 'downloading',
      download: { queueItemId: 'covering', state: 'published', infoHash: 'ABC123def456' },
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
        watched: false,
        file: null,
        status: 'upcoming',
        // T26.1: the projected date is still in the future, so the episode has not aired.
        aired: false,
        download: null,
        pack: null,
        synthetic: true,
        progress: null,
        thumbUrl: null,
        // T47: a synthetic row has no file, so there is nothing the player could open.
        playback: { state: 'no_file', reason: null },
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
        watched: false,
        file: null,
        status: 'upcoming',
        aired: false,
        download: null,
        pack: null,
        synthetic: true,
        progress: null,
        thumbUrl: null,
        // T47: a synthetic row has no file, so there is nothing the player could open.
        playback: { state: 'no_file', reason: null },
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

/**
 * T23.2 — an episode that has not aired yet is not "pronto pra baixar".
 *
 * Tokyo Revengers S4 (series 17) is the measured case: `RELEASING`, 13 episodes, next episode 6 on
 * 2026-11-06, and AniList dates twelve of the thirteen. The last row therefore had no date at all
 * and answered `ready` — the screen offered to download an episode that does not exist yet.
 *
 * The fix has two halves, asserted apart: the schedule is completed with a projected date
 * (`projectAirDates`), and the status follows the airing fact rather than the leftover date, so an
 * episode of a releasing season at or beyond the announced next one is `upcoming` even when nothing
 * could be projected. An episode below that cutoff keeps today's behaviour — an undated old episode
 * stays `ready`, which is what lets the grab try one AniList forgot to date.
 */
describe('buildEpisodeList — an unaired episode of a releasing season (T23.2)', () => {
  /** The series-17 schedule: weekly, episode 1 on 2026-10-02, episode 5 on 2026-10-30. */
  const weeklyThrough = (lastDated: number): Record<number, string> =>
    scheduleOf(
      Array.from({ length: lastDated }, (_unused, index) => index + 1),
      '2026-10-02T16:53:00.000Z',
    );

  it('projects a weekly date for every episode AniList stopped dating', () => {
    const list = buildEpisodeList(persistedRows(13), [], 13, {
      ...context,
      airingStatus: 'RELEASING',
      airDates: weeklyThrough(5),
      nextEpisodeNumber: 6,
    });

    expect(list).toHaveLength(13);
    expect(list.map((episode) => episode.number)).toEqual(
      Array.from({ length: 13 }, (_unused, index) => index + 1),
    );
    // 1…5 premiered before the clock: ready, as they were. 6…13 have not aired: upcoming, never
    // ready, whatever the schedule says.
    expect(list.map((episode) => episode.status)).toEqual([
      ...repeated(5, 'ready'),
      ...repeated(8, 'upcoming'),
    ]);
    expect(list.slice(5).map((episode) => episode.airDate)).toEqual([
      '2026-11-06T16:53:00.000Z',
      '2026-11-13T16:53:00.000Z',
      '2026-11-20T16:53:00.000Z',
      '2026-11-27T16:53:00.000Z',
      '2026-12-04T16:53:00.000Z',
      '2026-12-11T16:53:00.000Z',
      '2026-12-18T16:53:00.000Z',
      '2026-12-25T16:53:00.000Z',
    ]);
    // The row that used to answer `ready` with an empty date is the last one, and it now carries the
    // premiere the cadence predicts.
    expect(list.at(-1)).toMatchObject({
      number: 13,
      status: 'upcoming',
      airDate: '2026-12-25T16:53:00.000Z',
      synthetic: false,
      progress: null,
      thumbUrl: null,
    });
  });

  it('answers series 17 as measured: imported 5, ready 1…4, upcoming 6…13', () => {
    // The real shape of the measured series: AniList dates episodes 1…12 (a row is persisted for
    // each, `air_date` null) and episode 5 already has its file. Episode 13 is the one no date
    // reaches, and the one that used to answer `ready` with an empty `Lançado em`.
    const rows = persistedRows(13).map((row, index) =>
      index === 4
        ? {
            ...row,
            hasFile: true,
            file: {
              id: 7,
              episodeId: row.id,
              path: '/library/E05.mkv',
              size: 10,
              quality: null,
              releaseGroup: null,
              importedAt: FETCHED_AT,
            },
          }
        : row,
    );
    const list = buildEpisodeList(rows, [], 13, {
      ...context,
      airingStatus: 'RELEASING',
      airDates: weeklyThrough(12),
      nextEpisodeNumber: 6,
      playerVerdicts: new Map([[5, { ok: true, reason: null }]]),
    });

    expect(list.map((episode) => `${episode.number} ${episode.status} ${episode.airDate}`)).toEqual(
      [
        '1 ready 2026-10-02T16:53:00.000Z',
        '2 ready 2026-10-09T16:53:00.000Z',
        '3 ready 2026-10-16T16:53:00.000Z',
        '4 ready 2026-10-23T16:53:00.000Z',
        '5 imported 2026-10-30T16:53:00.000Z',
        '6 upcoming 2026-11-06T16:53:00.000Z',
        '7 upcoming 2026-11-13T16:53:00.000Z',
        '8 upcoming 2026-11-20T16:53:00.000Z',
        '9 upcoming 2026-11-27T16:53:00.000Z',
        '10 upcoming 2026-12-04T16:53:00.000Z',
        '11 upcoming 2026-12-11T16:53:00.000Z',
        '12 upcoming 2026-12-18T16:53:00.000Z',
        '13 upcoming 2026-12-25T16:53:00.000Z',
      ],
    );
  });

  it('answers upcoming with a null date when nothing could be projected', () => {
    const list = buildEpisodeList(persistedRows(6), [], 6, {
      ...context,
      airingStatus: 'RELEASING',
      airDates: {},
      nextEpisodeNumber: 4,
    });

    expect(list.map((episode) => `${episode.number}:${episode.status}`)).toEqual([
      '1:ready',
      '2:ready',
      '3:ready',
      '4:upcoming',
      '5:upcoming',
      '6:upcoming',
    ]);
    // No dated episode means no anchor and no cadence: the dates stay unknown, the status does not.
    expect(list.slice(3).map((episode) => episode.airDate)).toEqual([null, null, null]);
  });

  it('projects nothing and changes no status once the series is finished', () => {
    const list = buildEpisodeList(persistedRows(13), [], 13, {
      ...context,
      airingStatus: 'FINISHED',
      airDates: weeklyThrough(5),
      nextEpisodeNumber: 6,
    });

    expect(list.slice(5).map((episode) => episode.airDate)).toEqual(repeated(8, null));
    expect(list.map((episode) => episode.status)).toEqual(repeated(13, 'ready'));
  });

  it('keeps the median cadence when the schedule breaks in the middle', () => {
    const list = buildEpisodeList(persistedRows(13), [], 13, {
      ...context,
      airingStatus: 'RELEASING',
      // Weekly 1→2→3, then a three-week break (episode 4 was never dated), then weekly 5→6.
      airDates: {
        1: '2026-10-02T16:53:00.000Z',
        2: '2026-10-09T16:53:00.000Z',
        3: '2026-10-16T16:53:00.000Z',
        5: '2026-11-06T16:53:00.000Z',
        6: '2026-11-13T16:53:00.000Z',
      },
      nextEpisodeNumber: 7,
    });

    // Gaps of 7, 7, 21 and 7 days: the median is 7, where the mean (10.5) would have pushed episode
    // 7 to 23/11 and every later row with it.
    expect(list[6]?.airDate).toBe('2026-11-20T16:53:00.000Z');
    expect(list[12]?.airDate).toBe('2027-01-01T16:53:00.000Z');
    // A dated episode of the schedule is never overwritten by the projection.
    expect(list[4]?.airDate).toBe('2026-11-06T16:53:00.000Z');
    expect(list[5]?.airDate).toBe('2026-11-13T16:53:00.000Z');
    // Episode 4 sits below the cutoff with no date of its own: ready, as before, so the grab can
    // still try an episode AniList forgot to date.
    expect(list[3]).toMatchObject({ number: 4, airDate: null, status: 'ready' });
  });
});

/** The pure projection on its own: cadence fallbacks, the anchor, and the cases where it does nothing. */
describe('projectAirDates (T23.2)', () => {
  it('falls back to seven days when a single date is all there is', () => {
    const projected = projectAirDates({ 3: '2026-10-02T16:53:00.000Z' }, 4, 'RELEASING', 6);

    expect(projected).toEqual({
      3: '2026-10-02T16:53:00.000Z',
      4: '2026-10-09T16:53:00.000Z',
      5: '2026-10-16T16:53:00.000Z',
      6: '2026-10-23T16:53:00.000Z',
    });
  });

  it('never projects a zero cadence, even when every date is identical', () => {
    const same = '2026-10-02T16:53:00.000Z';

    const projected = projectAirDates({ 1: same, 2: same }, 3, 'RELEASING', 4);

    expect(projected[3]).toBe('2026-10-09T16:53:00.000Z');
    expect(projected[4]).toBe('2026-10-16T16:53:00.000Z');
  });

  it('never overwrites a date AniList already answered', () => {
    const projected = projectAirDates(
      { 4: '2026-10-23T16:53:00.000Z', 5: '2026-10-30T16:53:00.000Z' },
      5,
      'RELEASING',
      7,
    );

    expect(projected[5]).toBe('2026-10-30T16:53:00.000Z');
    expect(projected[6]).toBe('2026-11-06T16:53:00.000Z');
    expect(projected[7]).toBe('2026-11-13T16:53:00.000Z');
  });

  it('leaves a finished, cancelled or unknown series untouched', () => {
    const airDates = { 1: '2026-10-02T16:53:00.000Z' };

    for (const status of ['FINISHED', 'CANCELLED', 'NOT_YET_RELEASED', null] as const) {
      expect(projectAirDates(airDates, 2, status, 13)).toEqual(airDates);
    }
  });

  it('does nothing without a usable next episode, bound or anchor', () => {
    const airDates = { 1: '2026-10-02T16:53:00.000Z' };

    for (const next of [null, undefined, 0, -2, 2.5]) {
      expect(projectAirDates(airDates, next, 'RELEASING', 13)).toEqual(airDates);
    }
    for (const bound of [null, undefined, 0, 1, 4.5]) {
      expect(projectAirDates(airDates, 2, 'RELEASING', bound)).toEqual(airDates);
    }
    // No episode dated below the cutoff: there is no anchor to measure a cadence from.
    expect(projectAirDates({ 9: '2026-12-04T16:53:00.000Z' }, 2, 'RELEASING', 13)).toEqual({
      9: '2026-12-04T16:53:00.000Z',
    });
    // A schedule whose only value is not a date is not an anchor either.
    expect(projectAirDates({ 1: 'not a date' }, 2, 'RELEASING', 4)).toEqual({ 1: 'not a date' });
  });
});

describe('buildEpisodeList — a closed series (T27)', () => {
  it('marks every row of a finished season as aired, dated or not', () => {
    const list = buildEpisodeList(persistedRows(3), [], 3, {
      ...context,
      airingStatus: 'FINISHED',
      airDates: { 1: '2012-04-08T00:00:00.000Z' },
    });

    expect(list.map((episode) => episode.number)).toEqual([1, 2, 3]);
    expect(list.every((episode) => episode.aired === true)).toBe(true);
  });

  it('keeps the date rule on a season that is still releasing', () => {
    const list = buildEpisodeList(persistedRows(2), [], 2, {
      ...context,
      airingStatus: 'RELEASING',
    });

    expect(list.map((episode) => episode.aired)).toEqual([false, false]);
  });
});

/**
 * T47 — the episode as "file in place × player can open it".
 *
 * The measured defect: a download whose player hop failed still left the row `imported` ("pronto"),
 * with the player free to open a file it could not read. These cases pin the three states the
 * screen needs — `no_file`, `player_unavailable`, `ready` — and the status downgrade that keeps a
 * preparation failure from being painted as a download.
 */
describe('buildEpisodeList — the file × player state (T47)', () => {
  const file = {
    id: 7,
    episodeId: 100,
    path: '/library/E01.mkv',
    size: 1_500_000_000,
    quality: '1080p',
    releaseGroup: 'SubsPlease',
    importedAt: FETCHED_AT,
  };

  it('answers player_unavailable and failed for a file the last probe could not open', () => {
    const list = buildEpisodeList([episodeRow({ id: 100, hasFile: true, file })], [], 1, {
      ...context,
      playerVerdicts: new Map([[1, { ok: false, reason: 'player_unreachable' }]]),
    });

    expect(list[0]).toMatchObject({
      number: 1,
      // The bytes are in the library, but the player never proved it can read them.
      hasFile: true,
      status: 'failed',
      playback: { state: 'player_unavailable', reason: 'player_unreachable' },
    });
  });

  it('answers ready for the same file once the player verified it', () => {
    const list = buildEpisodeList([episodeRow({ id: 100, hasFile: true, file })], [], 1, {
      ...context,
      playerVerdicts: new Map([[1, { ok: true, reason: null }]]),
    });

    expect(list[0]).toMatchObject({
      status: 'imported',
      playback: { state: 'ready', reason: null },
    });
  });

  it('answers no_file for a row the delete left without a file, even with a verdict for it', () => {
    const list = buildEpisodeList([episodeRow({ hasFile: false })], [], 1, {
      ...context,
      // A stale verdict must not resurrect a file that no longer exists.
      playerVerdicts: new Map([[1, { ok: false, reason: 'player_unreachable' }]]),
    });

    expect(list[0]).toMatchObject({
      hasFile: false,
      status: 'ready',
      playback: { state: 'no_file', reason: null },
    });
  });

  it('never leaks one episode verdict onto another number', () => {
    const list = buildEpisodeList(
      [
        episodeRow({ id: 100, number: 1, hasFile: true, file }),
        episodeRow({
          id: 101,
          number: 2,
          hasFile: true,
          file: { ...file, id: 8, episodeId: 101, path: '/library/E02.mkv' },
        }),
      ],
      [],
      2,
      {
        ...context,
        playerVerdicts: new Map([[1, { ok: false, reason: 'player_refused' }]]),
      },
    );

    expect(list[0]?.playback).toEqual({ state: 'player_unavailable', reason: 'player_refused' });
    expect(list[1]?.playback).toEqual({ state: 'unverified', reason: null });
  });

  it('reports a probe that proved the path is gone as no_file, not as a player problem', () => {
    const list = buildEpisodeList([episodeRow({ id: 100, hasFile: true, file })], [], 1, {
      ...context,
      playerVerdicts: new Map([[1, { ok: false, reason: 'file_missing' }]]),
    });

    expect(list[0]?.playback).toEqual({ state: 'no_file', reason: 'file_missing' });
  });

  it('keeps the download state of a row whose file is not there yet', () => {
    const list = buildEpisodeList([episodeRow({ hasFile: false })], [], 1, {
      ...context,
      downloads: [queueItem({ episodes: [1], state: 'downloading' })],
    });

    expect(list[0]).toMatchObject({
      status: 'downloading',
      playback: { state: 'no_file', reason: null },
    });
  });

  it('downgrades the status through episodeStatus only when the player failed', () => {
    const now = new Date(NOW);
    const failed = { state: 'player_unavailable', reason: 'player_unreachable' } as const;

    expect(
      episodeStatus({
        hasFile: true,
        monitored: true,
        match: null,
        airDate: null,
        now,
        unaired: false,
        player: failed,
      }),
    ).toBe('failed');
    expect(
      episodeStatus({
        hasFile: true,
        monitored: true,
        match: null,
        airDate: null,
        now,
        unaired: false,
        player: { state: 'ready', reason: null },
      }),
    ).toBe('imported');
    // A player failure never changes a row that has no file: that row is judged by its download.
    expect(
      episodeStatus({
        hasFile: false,
        monitored: true,
        match: null,
        airDate: null,
        now,
        unaired: false,
        player: failed,
      }),
    ).toBe('ready');
    expect(
      episodeStatus({
        hasFile: false,
        monitored: false,
        match: null,
        airDate: null,
        now,
        unaired: false,
        player: failed,
      }),
    ).toBe('untracked');
  });
});
