import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anideck-event-hub';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { createMemoryOutboxRepository, fixedOutboxClock } from '../../test/queue/outbox-memory.js';
import type { DatabaseContext } from '../db/index.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import { ACTIVE_QUEUE_STATES } from '../db/types.js';
import type {
  DownloadSwap,
  ImportedFileEpisode,
  NewQueueItem,
  PrepareState,
  QueueFileInfo,
  QueueHealthUpdate,
  QueueItem,
  QueueItemTranslation,
  QueueState,
  QueueSwapSummary,
  QueueTransition,
  Release,
  Series,
} from '../db/types.js';
import { GrabService } from './grab.service.js';
import { OutboxService } from './outbox.service.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** The watchdog's hub clock is not what these tests are about (T28.5); it is a no-op here. */
const noClock = {
  wake: async () => undefined,
  sleep: async () => undefined,
} as unknown as TorrentWatchdogClock;

/**
 * T19.3 acceptance for the grab service: an episode grab records the caller's intent (never the
 * title's coverage) and the payload tells the executor to narrow. S71 canonical: the extend's
 * row rule (sum disjoint/superset/partial, narrow on a proper subset, no-op when equal) and the
 * published `episodes` is the full active set of the hash, applied by the executor as replace.
 */

const PACK = Array.from({ length: 13 }, (_unused, index) => index + 1);
const NOW = '2026-11-04T03:00:00.000Z';

const releaseRow = (overrides: Partial<Release> = {}): Release => ({
  id: 5,
  seriesId: 1,
  indexer: 'nyaa',
  title: '[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Komu - 01 ~ 13',
  guid: 'guid-5',
  infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  size: 16_170_000_000,
  seeders: 12,
  category: '1_2',
  parsed: { resolution: '1080p', season: 1, episodes: PACK },
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: NOW,
  ...overrides,
});

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: 1,
  anilistId: 104103,
  malId: null,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/library/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: NOW,
  ...overrides,
});

const queueRow = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-1',
  seriesId: 1,
  releaseId: 5,
  season: 1,
  episodes: [3],
  magnet: 'magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  torrentUrl: null,
  infoHash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
  state: 'published',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

interface PublishCall {
  topic: AppTopic;
  payload: unknown;
  options: PublishOptions;
}

class FakePublisher implements EventPublisherPort {
  readonly calls: PublishCall[] = [];
  private next = 100;

  constructor(private readonly answer: PublishResult | Error = { eventId: 0, status: 202 }) {}

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    this.calls.push({ topic, payload, options });
    if (this.answer instanceof Error) throw this.answer;
    return this.answer.eventId === 0
      ? { eventId: (this.next += 1), status: this.answer.status }
      : this.answer;
  }
}

class FakeQueue implements QueueRepository {
  item: QueueItem | null;
  /**
   * T53: the row that is genuinely downloading an episode. The fake answers it only when the
   * series/season/episode really match, so a test can prove the grab refuses one episode and not
   * the neighbour.
   */
  occupied: QueueItem | null = null;
  /** S71: other rows the active-set readers see alongside the primary item. */
  siblings: QueueItem[] = [];
  /** T29.1: the grab writes a row, so the port carries the mutation hook; nothing listens here. */
  onMutation(): void {}
  readonly created: NewQueueItem[] = [];
  readonly setEpisodeCalls: {
    id: string;
    episodes: number[];
    options: { lastError?: string | null };
  }[] = [];

  constructor(active: QueueItem | null = null) {
    this.item = active;
  }

  async markJumped(): Promise<QueueItem | null> {
    return null;
  }

  /** Dismiss is not part of the grab; the port carries it, so the fake answers "already gone". */
  async deleteById(): Promise<boolean> {
    return false;
  }

  /** The episode-delete purge is not part of the grab; the port carries it. */
  async unblockInfoHashes(): Promise<number> {
    return 0;
  }

  async create(input: NewQueueItem): Promise<QueueItem> {
    this.created.push(input);
    this.item = queueRow({
      id: input.id ?? `queue-${this.created.length}`,
      seriesId: input.seriesId,
      releaseId: input.releaseId ?? null,
      season: input.season ?? 1,
      episodes: [...(input.episodes ?? [])],
      magnet: input.magnet ?? null,
      torrentUrl: input.torrentUrl ?? null,
      infoHash: input.infoHash ?? null,
      state: input.state ?? 'queued',
    });
    return this.item;
  }

  /**
   * T53: only a row that is still working on the release counts as "already queued" — the same
   * `ACTIVE_QUEUE_STATES` filter the knex repository applies, so a settled row is modelled as what
   * it is: history, not a download.
   */
  async findActiveByRelease(releaseId?: number): Promise<QueueItem | null> {
    const row = this.item;
    if (row === null) return null;
    if (releaseId !== undefined && row.releaseId !== releaseId) return null;
    return (ACTIVE_QUEUE_STATES as readonly string[]).includes(row.state) ? row : null;
  }

  async findActiveByEpisode(
    seriesId: number,
    season: number,
    episode: number,
  ): Promise<QueueItem | null> {
    const row = this.occupied;
    if (row === null) return null;
    const matches =
      row.seriesId === seriesId && row.season === season && row.episodes.includes(episode);
    return matches ? row : null;
  }

  /** The swap's adoption of an already-queued candidate (T28.3); the fake records it in place. */
  async adoptIntoChain(
    id: string,
    chain: { chainId: string; swapIndex: number; swapReason: string },
  ): Promise<QueueItem | null> {
    if (this.item === null || this.item.id !== id) return null;
    this.item = {
      ...this.item,
      chainId: chain.chainId,
      swapIndex: chain.swapIndex,
      swapReason: chain.swapReason,
      strikes: 0,
    };
    return this.item;
  }

  async transition(
    _id: string,
    to: QueueState,
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    if (this.item === null) return null;
    this.item = {
      ...this.item,
      state: to,
      lastError: options.lastError === undefined ? this.item.lastError : options.lastError,
      updatedAt: NOW,
    };
    return this.item;
  }

  async transitionFrom(
    id: string,
    expected: QueueState,
    to: QueueState,
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    if (this.item === null || this.item.id !== id || this.item.state !== expected) return null;
    return this.transition(id, to, options);
  }

  async setEpisodes(
    id: string,
    episodes: number[],
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    this.setEpisodeCalls.push({ id, episodes: [...episodes], options });
    if (this.item === null || this.item.id !== id) return null;
    this.item = {
      ...this.item,
      episodes: [...episodes],
      lastError: options.lastError === undefined ? this.item.lastError : options.lastError,
      updatedAt: NOW,
    };
    return this.item;
  }

  async listTransitions(): Promise<QueueTransition[]> {
    return [];
  }

  // The remaining port methods are never touched by the grab; they exist so the fake is total.
  async findById(): Promise<QueueItem | null> {
    return this.item;
  }
  async findByIdWithTransitions(): Promise<null> {
    return null;
  }
  async list(filter?: { state?: QueueState }): Promise<QueueItem[]> {
    const rows = [...(this.item === null ? [] : [this.item]), ...this.siblings];
    return filter?.state === undefined ? rows : rows.filter((row) => row.state === filter.state);
  }
  async listWithContext(): Promise<[]> {
    return [];
  }
  async listBySeriesWithContext(): Promise<[]> {
    return [];
  }
  async listTransitionsFor(): Promise<Map<string, QueueTransition[]>> {
    return new Map();
  }
  async markEpisodeRemoved(): Promise<QueueItem | null> {
    return this.item;
  }
  /** T52: the grab path never clears a removal stamp; the importer does. */
  async clearEpisodeRemoved(): Promise<number> {
    return 0;
  }
  async markDownloadRemoved(): Promise<QueueItem | null> {
    return this.item;
  }
  async markPaused(_id: string, at: string | null): Promise<QueueItem | null> {
    if (this.item === null) return null;
    this.item = { ...this.item, pausedAt: at };
    return this.item;
  }
  async markPrepareState(
    _id: string,
    state: PrepareState,
    error: string | null = null,
  ): Promise<QueueItem | null> {
    if (this.item === null) return null;
    this.item = { ...this.item, prepareState: state, prepareError: error };
    return this.item;
  }
  async unblockSeries(): Promise<number> {
    return 0;
  }
  async listImportedFiles(): Promise<Map<string, QueueFileInfo[]>> {
    return new Map();
  }
  async findEpisodeByFile(): Promise<ImportedFileEpisode | null> {
    return null;
  }
  async recordTranslation(): Promise<void> {
    return undefined;
  }
  async findTranslations(): Promise<Map<string, QueueItemTranslation>> {
    return new Map();
  }
  async count(): Promise<number> {
    return this.item === null ? 0 : 1;
  }
  // T28.3 watchdog ports: also unreachable from the grab, total for the interface.
  async listByChainWithContext(): Promise<[]> {
    return [];
  }
  async countSwapsInChain(): Promise<number> {
    return 0;
  }
  async listBlockedInfoHashes(): Promise<string[]> {
    return [];
  }
  async blockInfoHash(): Promise<void> {
    return undefined;
  }
  async updateHealth(_id: string, update: QueueHealthUpdate): Promise<QueueItem | null> {
    if (this.item === null) return null;
    this.item = {
      ...this.item,
      healthVerdict: update.verdict,
      healthCheckedAt: update.checkedAt,
      healthDetails: update.details,
      strikes: update.strikes,
    };
    return this.item;
  }
  async recordSwap(): Promise<DownloadSwap> {
    throw new Error('recordSwap is not exercised by the grab spec');
  }
  async listSwapsSince(): Promise<DownloadSwap[]> {
    return [];
  }
  async listSwapsByChain(): Promise<DownloadSwap[]> {
    return [];
  }
  async findSwapSummaries(): Promise<Map<string, QueueSwapSummary>> {
    return new Map();
  }
}

/** S8.3: the blocklist as the grab sees it — one row, read through the knex port. */
const databaseFor = (blocked: { infoHash: string; reason: string } | null): DatabaseContext =>
  ({
    knex: () => ({
      where: (_column: string, value: string) => ({
        first: async () => (blocked?.infoHash === value ? { reason: blocked.reason } : undefined),
      }),
    }),
  }) as unknown as DatabaseContext;

const createHarness = (
  options: {
    active?: QueueItem | null;
    /** T53: a row genuinely downloading an episode (per-episode occupancy). */
    occupied?: QueueItem | null;
    release?: Release;
    series?: Series;
    publish?: PublishResult | Error;
    config?: AppConfig;
    /** S8.3: one `blocklist` row the real `rejectBlocked` must find. */
    blocked?: { infoHash: string; reason: string } | null;
    /** S71: extra queue rows the active-set readers can see (same-hash siblings). */
    siblings?: QueueItem[];
  } = {},
) => {
  const release = options.release ?? releaseRow();
  const releases = { findById: async () => release } as unknown as ReleaseRepository;
  const series = {
    findById: async () => options.series ?? seriesRow(),
  } as unknown as SeriesRepository;
  const queue = new FakeQueue(options.active ?? null);
  queue.occupied = options.occupied ?? null;
  const publisher = new FakePublisher(options.publish);
  // In-place is the shipped default; a test that cares passes `ANIME_INPLACE=0` explicitly.
  const config = options.config ?? loadConfig({ LIBRARY_PATH: '/animes', ANIME_INPLACE: '1' });
  const blocklist = databaseFor(options.blocked ?? null);
  queue.siblings = options.siblings ?? [];
  const database = { ...blocklist, releases, series, queue } as unknown as DatabaseContext;
  const outbox = new OutboxService({
    outbox: createMemoryOutboxRepository(queue),
    queue,
    publisher,
    config,
    clock: fixedOutboxClock(),
  });
  const service = new GrabService({
    database,
    publisher,
    clock: noClock,
    config,
    outbox,
  });
  return { service, queue, publisher, release, config };
};

const queuedPayload = (publisher: FakePublisher): Record<string, unknown> => {
  const call = publisher.calls.find((entry) => entry.topic === 'download.queued');
  if (call === undefined) throw new Error('no download.queued was published');
  return call.payload as Record<string, unknown>;
};

describe('GrabService — an episode grab narrows the pack (T19.3)', () => {
  it('records the requested episode and publishes narrow_to_episodes true', async () => {
    const fake = createHarness();

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [3] });

    expect(fake.queue.created[0]?.episodes).toEqual([3]);
    expect(outcome.created).toBe(true);
    expect(outcome.item.episodes).toEqual([3]);
    expect(queuedPayload(fake.publisher)).toMatchObject({
      episodes: [3],
      season: 1,
      narrow_to_episodes: true,
    });
  });

  it('keeps the parsed coverage and asks for the whole torrent without episodes', async () => {
    const fake = createHarness();

    await fake.service.grab({ releaseId: 5 });

    expect(fake.queue.created[0]?.episodes).toEqual(PACK);
    expect(queuedPayload(fake.publisher)).toMatchObject({
      episodes: PACK,
      narrow_to_episodes: false,
    });
  });

  // S71 canonical (operator): the extend publishes the FULL active set of the hash as
  // `episodes` (the executor applies it as replace, never a union with the client's
  // current wanted). The row rule: disjoint/superset/partial-overlap sums, a proper
  // subset narrows the row to the request, an equal request is a no-op.
  const selectedPayload = (fake: ReturnType<typeof createHarness>) =>
    fake.publisher.calls.filter((entry) => entry.topic === 'download.files-selected');

  it('sums a disjoint episode and publishes the full active set (S71)', async () => {
    const active = queueRow({ episodes: [3], season: 2 });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 2, episodes: [4] });

    expect(outcome.created).toBe(false);
    expect(outcome.item.episodes).toEqual([3, 4]);
    expect(fake.queue.setEpisodeCalls[0]).toEqual({
      id: active.id,
      episodes: [3, 4],
      options: { lastError: null },
    });
    const selected = selectedPayload(fake);
    expect(selected).toHaveLength(1);
    expect(selected[0]?.payload).toEqual({
      download_id: active.id,
      info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
      season: 2,
      episodes: [3, 4],
    });
    expect(selected[0]?.options.idempotencyKey).toBe(`${active.id}:files:e3-4`);
    expect(fake.publisher.calls.some((entry) => entry.topic === 'download.queued')).toBe(false);
  });

  it('sums a superset request onto the row (S71)', async () => {
    const active = queueRow({ episodes: [3], season: 1 });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [3, 4] });

    expect(outcome.item.episodes).toEqual([3, 4]);
    expect(selectedPayload(fake)[0]?.payload).toMatchObject({ episodes: [3, 4] });
  });

  it('sums a partial overlap with novelty onto the row (S71)', async () => {
    const active = queueRow({ episodes: [3, 4], season: 1 });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [4, 5] });

    expect(outcome.item.episodes).toEqual([3, 4, 5]);
    expect(selectedPayload(fake)[0]?.payload).toMatchObject({ episodes: [3, 4, 5] });
  });

  it('narrows the row to a proper-subset request (S71)', async () => {
    const active = queueRow({ episodes: [3, 4, 5], season: 1 });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [4] });

    expect(outcome.item.episodes).toEqual([4]);
    expect(fake.queue.setEpisodeCalls[0]).toEqual({
      id: active.id,
      episodes: [4],
      options: { lastError: null },
    });
    const selected = selectedPayload(fake);
    expect(selected).toHaveLength(1);
    expect(selected[0]?.payload).toMatchObject({ episodes: [4] });
    expect(selected[0]?.options.idempotencyKey).toBe(`${active.id}:files:e4`);
  });

  it('publishes the union of the hash active rows, imported rows excluded (S71)', async () => {
    const active = queueRow({ episodes: [1], season: 1 });
    const fake = createHarness({
      active,
      siblings: [
        queueRow({ id: 'queue-sibling', releaseId: 99, episodes: [9], state: 'downloading' }),
        queueRow({ id: 'queue-imported', releaseId: 98, episodes: [7], state: 'imported' }),
      ],
    });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [2] });

    expect(outcome.item.episodes).toEqual([1, 2]);
    const payload = selectedPayload(fake)[0]?.payload as { episodes?: number[] };
    expect(payload.episodes).toEqual([1, 2, 9]);
    expect(payload.episodes).not.toContain(7);
  });

  it('scopes the active set to the row season — a same-hash row of another season stays out (S71)', async () => {
    const active = queueRow({ episodes: [1], season: 1 });
    const fake = createHarness({
      active,
      siblings: [
        queueRow({
          id: 'queue-other-season',
          releaseId: 97,
          episodes: [8],
          season: 2,
          state: 'downloading',
        }),
      ],
    });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [2] });

    expect(outcome.item.episodes).toEqual([1, 2]);
    const payload = selectedPayload(fake)[0]?.payload as { episodes?: number[] };
    expect(payload.episodes).toEqual([1, 2]);
    expect(payload.episodes).not.toContain(8);
  });

  it('carries the hash active set on a fresh grab queued payload (S71)', async () => {
    const fake = createHarness({
      siblings: [
        queueRow({ id: 'queue-sibling', releaseId: 99, episodes: [9], state: 'downloading' }),
      ],
    });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [3] });

    expect(outcome.created).toBe(true);
    expect(queuedPayload(fake.publisher)).toMatchObject({
      episodes: [3],
      active_episodes: [3, 9],
    });
  });

  it('writes and publishes nothing when the named episode is already on the row', async () => {
    const active = queueRow({ episodes: [3] });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [3] });

    expect(outcome.created).toBe(false);
    expect(outcome.item.episodes).toEqual([3]);
    expect(fake.queue.setEpisodeCalls).toEqual([]);
    expect(fake.publisher.calls).toEqual([]);
  });

  it('records info_hash_missing and publishes nothing for a release without an infohash', async () => {
    const active = queueRow({ episodes: [3], infoHash: null });
    const fake = createHarness({ active, release: releaseRow({ infoHash: null }) });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [4] });

    expect(outcome.created).toBe(false);
    expect(outcome.item.episodes).toEqual([3]);
    expect(outcome.item.lastError).toBe('info_hash_missing');
    expect(fake.queue.setEpisodeCalls).toEqual([
      { id: active.id, episodes: [3], options: { lastError: 'info_hash_missing' } },
    ]);
    expect(fake.publisher.calls).toEqual([]);
  });

  it('keeps the row and records hub_unavailable when the selection publish answers no event id', async () => {
    const active = queueRow({ episodes: [3] });
    const fake = createHarness({ active, publish: { eventId: null, status: 0 } });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [4] });

    expect(outcome.created).toBe(false);
    expect(outcome.item.episodes).toEqual([3, 4]);
    expect(outcome.item.lastError).toBe('hub_unavailable');
    expect(fake.queue.setEpisodeCalls.at(-1)).toEqual({
      id: active.id,
      episodes: [3, 4],
      options: { lastError: 'hub_unavailable' },
    });
  });
});

describe('GrabService — the row season belongs to the series, not the release title (spec 65)', () => {
  it('uses series.seasonIndex when no override is given, ignoring release.parsed.season', async () => {
    const fake = createHarness({
      release: releaseRow({ parsed: { resolution: '1080p', season: 1, episodes: PACK } }),
      series: seriesRow({ seasonIndex: 2 }),
    });

    const outcome = await fake.service.grab({ releaseId: 5, episodes: [5] });

    expect(outcome.item.season).toBe(2);
    expect(fake.queue.created[0]?.season).toBe(2);
    expect(queuedPayload(fake.publisher)).toMatchObject({ episodes: [5], season: 2 });
  });

  it('lets an explicit season override win over series.seasonIndex', async () => {
    const fake = createHarness({
      release: releaseRow({ parsed: { resolution: '1080p', season: 1, episodes: PACK } }),
      series: seriesRow({ seasonIndex: 2 }),
    });

    const outcome = await fake.service.grab({ releaseId: 5, season: 3, episodes: [5] });

    expect(outcome.item.season).toBe(3);
    expect(fake.queue.created[0]?.season).toBe(3);
    expect(queuedPayload(fake.publisher)).toMatchObject({ episodes: [5], season: 3 });
  });
});

describe('GrabService — a settled row never blocks a re-grab (T53)', () => {
  /**
   * The measured complaint: an episode whose file was deleted could never be downloaded again,
   * because the `imported` row that produced that file was read as "already in the queue". A
   * settled row is history; the grab creates a new one and the hub gets a fresh download id.
   */
  it.each<QueueState>(['imported', 'importing', 'cancelled', 'failed', 'swapped'])(
    'creates a new row when the release has a settled %s row',
    async (state) => {
      const settled = queueRow({ id: 'queue-old', state, episodes: [3] });
      const fake = createHarness({ active: settled });

      const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [3] });

      expect(outcome.created).toBe(true);
      expect(fake.queue.created).toHaveLength(1);
      expect(fake.queue.created[0]?.episodes).toEqual([3]);
      // The hub deduplicates idempotency keys globally, so a fresh download id is the only way the
      // download can actually start again.
      expect(fake.queue.item?.id).not.toBe(settled.id);
      expect(fake.publisher.calls.some((entry) => entry.topic === 'download.queued')).toBe(true);
    },
  );

  it('refuses an episode another row is genuinely downloading, with 409 already_active', async () => {
    const downloading = queueRow({
      id: 'queue-live',
      releaseId: 9,
      state: 'downloading',
      episodes: [3],
    });
    const fake = createHarness({ occupied: downloading });

    const failure = await fake.service
      .grab({ releaseId: 5, season: 1, episodes: [3] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect((failure as ConflictException).getResponse()).toMatchObject({
      error: 'already_active',
      downloadId: 'queue-live',
      state: 'downloading',
      episode: 3,
    });
    // Nothing was written and nothing was published: the row in flight is the answer.
    expect(fake.queue.created).toEqual([]);
    expect(fake.publisher.calls).toEqual([]);
  });

  it('still refuses a paused row: paused is a state of a download, not the end of it', async () => {
    const paused = queueRow({
      id: 'queue-paused',
      releaseId: 9,
      state: 'downloading',
      pausedAt: NOW,
      episodes: [3],
    });
    const fake = createHarness({ occupied: paused });

    await expect(
      fake.service.grab({ releaseId: 5, season: 1, episodes: [3] }),
    ).rejects.toMatchObject({ response: { error: 'already_active', downloadId: 'queue-paused' } });
  });

  it('lets a season grab cover an episode another row is downloading', async () => {
    // A bulk grab must not die on one episode already in flight: the bulk path has its own
    // per-episode skip rule, so the whole-pack request keeps creating its row.
    const fake = createHarness({
      occupied: queueRow({ id: 'queue-live', releaseId: 9, state: 'downloading', episodes: [2] }),
    });

    const outcome = await fake.service.grab({ releaseId: 5 });

    expect(outcome.created).toBe(true);
    expect(fake.queue.created[0]?.episodes).toEqual(PACK);
  });
});

describe('GrabService — in-place destination (ANIME_INPLACE)', () => {
  it('points download.queued at <LIBRARY_PATH>/<series> when in-place is on', async () => {
    const fake = createHarness();

    await fake.service.grab({ releaseId: 5 });

    const payload = queuedPayload(fake.publisher);
    expect(payload.dir).toBe(path.join('/animes', 'Yagate Kimi ni Naru'));
    expect(String(payload.dir).endsWith(`${path.sep}Yagate Kimi ni Naru`)).toBe(true);
  });

  it('omits dir entirely when ANIME_INPLACE=0, leaving the client download dir alone', async () => {
    const fake = createHarness({
      config: loadConfig({ LIBRARY_PATH: '/animes', ANIME_INPLACE: '0' }),
    });

    await fake.service.grab({ releaseId: 5 });

    expect(queuedPayload(fake.publisher)).not.toHaveProperty('dir');
  });
});

describe('GrabService — a refused release stays refused while its row exists (S8.3)', () => {
  const HASH = 'abcdef0123456789abcdef0123456789abcdef01';

  it('answers 409 release_blocked: target_exists only while the blocklist row is there', async () => {
    // ANTES: the stored reason is the message, not a generic quality-refusal text.
    const blocked = createHarness({
      blocked: { infoHash: HASH, reason: 'target_exists' },
      release: releaseRow({ infoHash: HASH }),
    });
    await expect(blocked.service.grab({ releaseId: 5 })).rejects.toMatchObject({
      response: { error: 'release_blocked', message: 'release_blocked: target_exists' },
    });
    expect(blocked.queue.created).toEqual([]);
    expect(blocked.publisher.calls).toEqual([]);

    // DEPOIS: with the row gone (the DELETE's unblock succeeded), the same release is grabbable.
    const unblocked = createHarness({ release: releaseRow({ infoHash: HASH }) });
    const outcome = await unblocked.service.grab({ releaseId: 5 });
    expect(outcome.created).toBe(true);
    expect(outcome.item.lastError).toBeNull();
    expect(unblocked.queue.created).toHaveLength(1);
  });
});
