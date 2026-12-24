import { BadGatewayException, ConflictException } from '@nestjs/common';
import type { ParsedRelease } from '@ravileal/anideck-indexers';
import { describe, expect, it, vi } from 'vitest';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, Series } from '../db/types.js';
import type { GrabService } from '../queue/grab.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { AiringScanDueDto } from './airing.dto.js';
import { AUTO_RETRY_MS, AiringGrabService, MAX_AUTO_GRAB } from './airing.grab.js';
import type { RefreshedSeries } from './airing.grab.js';

/**
 * T10.5 — the automatic download half of the scheduled scan.
 *
 * Fakes behind the three injected tokens and no Nest: each rule of the spec is one case over
 * hand-built rows, so the cost rule (how many searches), the decision order and the per-episode
 * failure handling are pinned without SQLite, indexers or a hub.
 */

const NOW = new Date('2026-10-31T12:00:00.000Z');

const parsed = (overrides: Partial<ParsedRelease> = {}): ParsedRelease => ({
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [1],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.9,
  ...overrides,
});

const releaseRow = (
  id: number,
  seriesId: number,
  episode: number,
  overrides: Partial<ReleaseDto> = {},
): ReleaseDto => ({
  id,
  seriesId,
  indexer: 'nyaa',
  title: `Series ${seriesId} - ${String(episode).padStart(2, '0')} [1080p]`,
  guid: `guid-${id}`,
  infoHash: `hash-${id}`,
  size: 1_000_000_000,
  seeders: 10,
  category: '1_2',
  parsed: parsed({ episodes: [episode] }),
  score: 80,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 1,
  anilistId: 1001,
  malId: null,
  titleRomaji: 'Airing Now',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  rootFolder: '/library/Airing Now',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'RELEASING',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...overrides,
});

const refreshed = (overrides: Partial<Series> = {}): RefreshedSeries => ({
  series: seriesRow(overrides),
  airing: { airingStatus: 'RELEASING', nextEpisodeNumber: null, nextEpisodeAt: null },
});

const due = (...rows: [number, number][]): AiringScanDueDto[] =>
  rows.map(([seriesId, episode]) => ({ seriesId, episode }));

const queueRow = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-existing',
  seriesId: 1,
  releaseId: 1,
  season: 1,
  episodes: [1],
  magnet: null,
  torrentUrl: null,
  infoHash: null,
  state: 'published',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

interface ReleasesFixture {
  stored?: Record<number, ReleaseDto[]>;
  fresh?: Record<number, ReleaseDto[]>;
  /** Series whose `{refresh:true}` throws 502 `indexers_unavailable`. */
  failRefresh?: number[];
}

const createReleases = (fixture: ReleasesFixture = {}) => {
  const list = vi.fn(async (seriesId: number, options: { refresh: boolean }) => {
    if (!options.refresh) return fixture.stored?.[seriesId] ?? [];
    if ((fixture.failRefresh ?? []).includes(seriesId)) {
      throw new BadGatewayException({ error: 'indexers_unavailable' });
    }
    return fixture.fresh?.[seriesId] ?? fixture.stored?.[seriesId] ?? [];
  });
  return { service: { list } as unknown as ReleasesService, list };
};

type GrabBehaviour = (releaseId: number) => void | Promise<void>;

const createGrabs = (behaviour?: GrabBehaviour, onGrab?: (releaseId: number) => void) => {
  const calls: { releaseId: number; episodes: number[]; season: number }[] = [];
  let sequence = 0;
  const grab = vi.fn(
    async ({
      releaseId,
      episodes,
      season,
    }: {
      releaseId: number;
      episodes: number[];
      season: number;
    }) => {
      calls.push({ releaseId, episodes: [...episodes], season });
      onGrab?.(releaseId);
      if (behaviour !== undefined) await behaviour(releaseId);
      sequence += 1;
      // The queue id is the fake's answer: the test asserts it lands in `grabbed[0]` untouched.
      return { item: { id: `queue-${sequence}-${releaseId}` }, created: true };
    },
  );
  return { service: { grab } as unknown as GrabService, grab, calls };
};

const createQueue = (rows: QueueItem[] = []) => {
  const list = vi.fn(async (filter: { state?: string } = {}) =>
    rows.filter((row) => filter.state === undefined || row.state === filter.state),
  );
  return { service: { list } as unknown as QueueRepository, list };
};

interface HarnessOptions extends ReleasesFixture {
  queue?: QueueItem[];
  behaviour?: GrabBehaviour;
  onGrab?: (releaseId: number) => void;
}

const createHarness = (options: HarnessOptions = {}) => {
  const releases = createReleases(options);
  const grabs = createGrabs(options.behaviour, options.onGrab);
  const queue = createQueue(options.queue);
  const service = new AiringGrabService(releases.service, grabs.service, queue.service);
  return { service, releases, grabs, queue };
};

describe('AiringGrabService — policy gate (R1)', () => {
  it('grabs the stored accepted release of a monitored series with autoDownload on', async () => {
    const fake = createHarness({
      stored: { 1: [releaseRow(11, 1, 1)] },
      fresh: { 1: [releaseRow(11, 1, 1)] },
    });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed()],
      due: due([1, 1]),
      now: NOW,
    });

    expect(fake.grabs.grab).toHaveBeenCalledTimes(1);
    expect(fake.grabs.grab).toHaveBeenCalledWith({ releaseId: 11, episodes: [1], season: 1 });
    // One stored read for the series, no refresh: its stored rows already answer.
    expect(fake.releases.list).toHaveBeenCalledTimes(1);
    expect(fake.releases.list).toHaveBeenCalledWith(1, { refresh: false });
    expect(result).toEqual({
      grabbed: [{ seriesId: 1, episode: 1, releaseId: 11, queueId: 'queue-1-11' }],
      grabFailed: [],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
    });
    // One read per active state, never one per episode.
    expect(fake.queue.list).toHaveBeenCalledTimes(3);
  });

  it('counts every due episode of an autoDownload-off series and never searches or grabs', async () => {
    const fake = createHarness({ stored: { 1: [releaseRow(11, 1, 1)] } });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed({ autoDownload: false })],
      due: due([1, 1]),
      now: NOW,
    });

    expect(result).toEqual({
      grabbed: [],
      grabFailed: [],
      skippedAuto: { autoDownloadOff: 1, inFlight: 0, retry: 0, capped: 0 },
    });
    expect(fake.releases.list).not.toHaveBeenCalled();
    expect(fake.grabs.grab).not.toHaveBeenCalled();
  });

  it('does nothing at all for an unmonitored series', async () => {
    const fake = createHarness({ stored: { 1: [releaseRow(11, 1, 1)] } });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed({ monitored: false })],
      due: due([1, 1]),
      now: NOW,
    });

    expect(result).toEqual({
      grabbed: [],
      grabFailed: [],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
    });
    expect(fake.releases.list).not.toHaveBeenCalled();
    expect(fake.grabs.grab).not.toHaveBeenCalled();
  });
});

describe('AiringGrabService — season owner (spec 65)', () => {
  it('passes the series seasonIndex to the grab', async () => {
    const fake = createHarness({
      stored: { 2: [releaseRow(21, 2, 1)] },
    });

    await fake.service.autoGrab({
      refreshed: [refreshed({ id: 2, anilistId: 1002, seasonIndex: 2 })],
      due: due([2, 1]),
      now: NOW,
    });

    expect(fake.grabs.calls).toEqual([{ releaseId: 21, episodes: [1], season: 2 }]);
    expect(fake.grabs.grab).toHaveBeenCalledWith({ releaseId: 21, episodes: [1], season: 2 });
  });
});

describe('AiringGrabService — in flight (R2)', () => {
  it('skips an episode already in queued|published|downloading without searching or grabbing', async () => {
    for (const state of ['queued', 'published', 'downloading'] as const) {
      const fake = createHarness({
        stored: { 1: [releaseRow(11, 1, 1)] },
        queue: [queueRow({ state, episodes: [1] })],
      });

      const result = await fake.service.autoGrab({
        refreshed: [refreshed()],
        due: due([1, 1]),
        now: NOW,
      });

      expect(result.skippedAuto.inFlight).toBe(1);
      expect(result.grabbed).toEqual([]);
      expect(fake.releases.list).not.toHaveBeenCalled();
      expect(fake.grabs.grab).not.toHaveBeenCalled();
    }
  });
});

describe('AiringGrabService — one search per series (R5)', () => {
  it('refreshes once when no stored release covers an episode and grabs the fresh row', async () => {
    const fake = createHarness({
      stored: { 1: [] },
      fresh: { 1: [releaseRow(21, 1, 2), releaseRow(22, 1, 3)] },
    });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed()],
      due: due([1, 2], [1, 3]),
      now: NOW,
    });

    expect(fake.releases.list.mock.calls).toEqual([
      [1, { refresh: false }],
      [1, { refresh: true }],
    ]);
    expect(fake.grabs.calls).toEqual([
      { releaseId: 21, episodes: [2], season: 1 },
      { releaseId: 22, episodes: [3], season: 1 },
    ]);
    expect(result.grabbed.map((row) => row.releaseId)).toEqual([21, 22]);
  });

  it('keeps the stored rows and records indexers_unavailable when the refresh throws', async () => {
    const fake = createHarness({
      stored: { 1: [releaseRow(11, 1, 1)], 2: [releaseRow(21, 2, 1)] },
      failRefresh: [1],
    });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed({ id: 1 }), refreshed({ id: 2, anilistId: 1002 })],
      due: due([1, 1], [1, 2], [2, 1]),
      now: NOW,
    });

    // The stored candidate of the failing series is still grabbed; the uncovered one is reported.
    expect(fake.grabs.calls).toEqual([
      { releaseId: 11, episodes: [1], season: 1 },
      { releaseId: 21, episodes: [1], season: 1 },
    ]);
    expect(result.grabFailed).toEqual([
      { seriesId: 1, episode: 2, reason: 'indexers_unavailable' },
    ]);
    expect(result.grabbed.map((row) => row.seriesId)).toEqual([1, 2]);
  });
});

describe('AiringGrabService — selection and failures (R6, R7)', () => {
  it('reports no_release when nothing accepted covers the episode', async () => {
    const unsure = releaseRow(11, 1, 1, { verdict: 'unsure' });
    const fake = createHarness({ stored: { 1: [unsure] }, fresh: { 1: [unsure] } });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed()],
      due: due([1, 1]),
      now: NOW,
    });

    expect(result).toEqual({
      grabbed: [],
      grabFailed: [{ seriesId: 1, episode: 1, reason: 'no_release' }],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
    });
    expect(fake.grabs.grab).not.toHaveBeenCalled();
  });

  it('reports release_blocked and grab_failed and still attempts the following episode', async () => {
    const fake = createHarness({
      stored: {
        1: [releaseRow(11, 1, 1), releaseRow(12, 1, 2), releaseRow(13, 1, 3)],
      },
      behaviour: (releaseId) => {
        if (releaseId === 11) throw new ConflictException({ error: 'release_blocked' });
        if (releaseId === 12) throw new Error('sqlite is locked');
      },
    });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed()],
      due: due([1, 1], [1, 2], [1, 3]),
      now: NOW,
    });

    expect(fake.grabs.calls).toEqual([
      { releaseId: 11, episodes: [1], season: 1 },
      { releaseId: 12, episodes: [2], season: 1 },
      { releaseId: 13, episodes: [3], season: 1 },
    ]);
    expect(result.grabFailed).toEqual([
      { seriesId: 1, episode: 1, reason: 'release_blocked' },
      { seriesId: 1, episode: 2, reason: 'grab_failed' },
    ]);
    expect(result.grabbed).toEqual([
      { seriesId: 1, episode: 3, releaseId: 13, queueId: 'queue-1-13' },
    ]);
  });
});

describe('AiringGrabService — cap and order (R4)', () => {
  it('queues five of six target episodes and counts the sixth as capped without attempting it', async () => {
    const rows = [1, 2, 3, 4, 5, 6].map((episode) => releaseRow(10 + episode, 1, episode));
    const fake = createHarness({ stored: { 1: rows } });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed()],
      due: due(...[1, 2, 3, 4, 5, 6].map((episode): [number, number] => [1, episode])),
      now: NOW,
    });

    expect(MAX_AUTO_GRAB).toBe(5);
    expect(fake.grabs.grab).toHaveBeenCalledTimes(5);
    expect(result.grabbed.map((row) => row.episode)).toEqual([1, 2, 3, 4, 5]);
    expect(result.skippedAuto.capped).toBe(1);
    expect(result.skippedAuto.retry).toBe(0);
  });

  it('attempts series and episodes in ascending order', async () => {
    const fake = createHarness({
      stored: {
        1: [releaseRow(11, 1, 1), releaseRow(12, 1, 2)],
        2: [releaseRow(21, 2, 1)],
      },
    });

    await fake.service.autoGrab({
      refreshed: [refreshed({ id: 2, anilistId: 1002 }), refreshed({ id: 1 })],
      due: due([2, 1], [1, 2], [1, 1]),
      now: NOW,
    });

    expect(fake.releases.list.mock.calls.map(([seriesId]) => seriesId)).toEqual([1, 2]);
    expect(fake.grabs.calls).toEqual([
      { releaseId: 11, episodes: [1], season: 1 },
      { releaseId: 12, episodes: [2], season: 1 },
      { releaseId: 21, episodes: [1], season: 1 },
    ]);
  });

  it('queues nothing else once the cap is spent on an earlier series', async () => {
    const first = [1, 2, 3, 4, 5].map((episode) => releaseRow(10 + episode, 1, episode));
    const fake = createHarness({
      stored: { 1: first, 2: [releaseRow(21, 2, 1)] },
    });

    const result = await fake.service.autoGrab({
      refreshed: [refreshed({ id: 1 }), refreshed({ id: 2, anilistId: 1002 })],
      due: due([1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [2, 1]),
      now: NOW,
    });

    expect(result.grabbed).toHaveLength(5);
    expect(result.skippedAuto.capped).toBe(1);
    // The second series was not even searched: its episode stays due for the next tick.
    expect(fake.releases.list.mock.calls.map(([seriesId]) => seriesId)).toEqual([1]);
  });
});

describe('AiringGrabService — retry window (R3)', () => {
  it('rests a series that queued nothing for AUTO_RETRY_MS and retries a series that queued one', async () => {
    const fake = createHarness({
      stored: { 1: [], 2: [releaseRow(21, 2, 1)] },
      fresh: { 1: [] },
    });
    const input = {
      refreshed: [refreshed({ id: 1 }), refreshed({ id: 2, anilistId: 1002 })],
      due: due([1, 1], [2, 1]),
    };

    const first = await fake.service.autoGrab({ ...input, now: NOW });
    expect(first.grabbed.map((row) => row.seriesId)).toEqual([2]);
    expect(first.grabFailed).toEqual([{ seriesId: 1, episode: 1, reason: 'no_release' }]);
    const callsAfterFirst = fake.releases.list.mock.calls.length;

    const second = await fake.service.autoGrab({ ...input, now: NOW });
    expect(second.skippedAuto.retry).toBe(1);
    // Series 1 rested (no stored read); series 2 was asked again on the very next run.
    expect(fake.releases.list.mock.calls.length).toBe(callsAfterFirst + 1);
    expect(fake.releases.list.mock.calls.at(-1)).toEqual([2, { refresh: false }]);
    expect(second.grabbed.map((row) => row.seriesId)).toEqual([2]);

    const later = new Date(NOW.getTime() + AUTO_RETRY_MS);
    const third = await fake.service.autoGrab({ ...input, now: later });
    expect(third.skippedAuto.retry).toBe(0);
    expect(third.grabFailed).toEqual([{ seriesId: 1, episode: 1, reason: 'no_release' }]);
    expect(fake.releases.list.mock.calls.filter(([seriesId]) => seriesId === 1)).toHaveLength(4);
  });
});
