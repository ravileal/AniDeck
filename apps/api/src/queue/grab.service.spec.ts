import 'reflect-metadata';
import type {
  AppTopic,
  EventPublisherPort,
  PublishOptions,
  PublishResult,
} from '@ravileal/anime-tracker-event-hub';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import type { DatabaseContext } from '../db/index.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type {
  DownloadSwap,
  ImportedFileEpisode,
  NewQueueItem,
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
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** The watchdog's hub clock is not what these tests are about (T28.5); it is a no-op here. */
const noClock = {
  wake: async () => undefined,
  sleep: async () => undefined,
} as unknown as TorrentWatchdogClock;

/**
 * T19.3 acceptance for the grab service: an episode grab records the caller's intent (never the
 * title's coverage), the payload tells the executor to narrow, and a second episode on a live pack
 * unions the row and publishes only the addition.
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

  async findActiveByRelease(): Promise<QueueItem | null> {
    return this.item;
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
  async list(): Promise<QueueItem[]> {
    return this.item === null ? [] : [this.item];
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

const database = {
  knex: () => ({ where: () => ({ first: async () => undefined }) }),
} as unknown as DatabaseContext;

const createHarness = (
  options: {
    active?: QueueItem | null;
    release?: Release;
    publish?: PublishResult | Error;
    config?: AppConfig;
  } = {},
) => {
  const release = options.release ?? releaseRow();
  const releases = { findById: async () => release } as unknown as ReleaseRepository;
  const series = { findById: async () => seriesRow() } as unknown as SeriesRepository;
  const queue = new FakeQueue(options.active ?? null);
  const publisher = new FakePublisher(options.publish);
  // In-place is the shipped default; a test that cares passes `ANIME_INPLACE=0` explicitly.
  const config = options.config ?? loadConfig({ LIBRARY_PATH: '/animes', ANIME_INPLACE: '1' });
  const service = new GrabService(releases, series, queue, publisher, database, noClock, config);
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

  it('unions a second episode onto the live row and publishes only the addition', async () => {
    const active = queueRow({ episodes: [3] });
    const fake = createHarness({ active });

    const outcome = await fake.service.grab({ releaseId: 5, season: 1, episodes: [4] });

    expect(outcome.created).toBe(false);
    expect(outcome.item.episodes).toEqual([3, 4]);
    expect(fake.queue.setEpisodeCalls[0]).toEqual({
      id: active.id,
      episodes: [3, 4],
      options: { lastError: null },
    });

    const selected = fake.publisher.calls.filter(
      (entry) => entry.topic === 'download.files-selected',
    );
    expect(selected).toHaveLength(1);
    expect(selected[0]?.payload).toEqual({
      download_id: active.id,
      info_hash: 'abcdef0123456789abcdef0123456789abcdef01',
      episodes: [4],
    });
    expect(selected[0]?.options.idempotencyKey).toBe(`${active.id}:files:e4`);
    expect(fake.publisher.calls.some((entry) => entry.topic === 'download.queued')).toBe(false);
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
