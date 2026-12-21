import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** The watchdog's hub clock is not what these tests are about (T28.5); it is a no-op here. */
const noClock = {
  wake: async () => undefined,
  sleep: async () => undefined,
} as unknown as TorrentWatchdogClock;
import type { QueueRepository } from '../db/ports.js';
import type { DownloadSwap, QueueItemWithContext } from '../db/types.js';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { ImporterPort } from './importer.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import { QueueService } from './queue.service.js';

/**
 * T28.3 — the two read endpoints. `GET /queue/:id/history` answers the whole chain (items ascending
 * by `swapIndex`, swaps ascending by `at`, `health` null until a probe exists); the swap feed echoes
 * the clamped window and preserves the repository's newest-first order. The queue list carries
 * `chainId` and `swap`.
 */

const NOW = '2026-11-06T10:00:00.000Z';

const item = (overrides: Partial<QueueItemWithContext> = {}): QueueItemWithContext => ({
  id: 'root',
  seriesId: 1,
  releaseId: 5,
  season: 1,
  episodes: [3],
  magnet: null,
  torrentUrl: null,
  infoHash: 'aaaa',
  state: 'swapped',
  attempts: 0,
  lastError: 'torrent_swapped:no_peers',
  queuePriority: 0,
  jumpedAt: null,
  chainId: null,
  swapIndex: 0,
  swapReason: null,
  healthVerdict: 'no_peers',
  healthCheckedAt: NOW,
  healthDetails: {
    verdict: 'no_peers',
    found: true,
    peersConnected: 0,
    status: 4,
    statusName: 'downloading',
    percent: 3.2,
    rateDownload: 0,
    ageSeconds: 540,
    idleSeconds: 515,
    trackers: [],
    reason: '0 peers connected, idle 515s',
  },
  strikes: 2,
  createdAt: '2026-11-06T08:00:00.000Z',
  updatedAt: NOW,
  seriesTitle: 'Yagate Kimi ni Naru',
  release: null,
  ...overrides,
});

const swap = (overrides: Partial<DownloadSwap> = {}): DownloadSwap => ({
  id: 'swap-1',
  downloadId: 'root',
  nextDownloadId: 'second',
  seriesId: 1,
  seriesTitle: 'Yagate Kimi ni Naru',
  season: 1,
  episodes: [3],
  fromInfoHash: 'aaaa',
  fromTitle: 'Dropped torrent',
  fromIndexer: 'nyaa',
  toInfoHash: 'bbbb',
  toTitle: 'Replacement torrent',
  toIndexer: 'nyaa',
  reason: 'no_peers',
  details: { verdict: 'no_peers', peersConnected: 0, ageSeconds: 540 },
  createdAt: '2026-11-06T09:00:00.000Z',
  chainId: 'root',
  ...overrides,
});

interface Harness {
  service: QueueService;
  queue: {
    findById: ReturnType<typeof vi.fn>;
    listByChainWithContext: ReturnType<typeof vi.fn>;
    listSwapsByChain: ReturnType<typeof vi.fn>;
    listSwapsSince: ReturnType<typeof vi.fn>;
    listWithContext: ReturnType<typeof vi.fn>;
    findSwapSummaries: ReturnType<typeof vi.fn>;
  };
}

const build = (
  options: {
    found?: QueueItemWithContext | null;
    chain?: QueueItemWithContext[];
    chainSwaps?: DownloadSwap[];
    feed?: DownloadSwap[];
    list?: QueueItemWithContext[];
    summaries?: Map<string, { count: number; reason: string; at: string }>;
  } = {},
): Harness => {
  const queue = {
    findById: vi.fn(async () => options.found ?? null),
    listByChainWithContext: vi.fn(async () => options.chain ?? []),
    listSwapsByChain: vi.fn(async () => options.chainSwaps ?? []),
    listSwapsSince: vi.fn(async () => options.feed ?? []),
    listWithContext: vi.fn(async () => options.list ?? []),
    listTransitionsFor: vi.fn(async () => new Map()),
    listImportedFiles: vi.fn(async () => new Map()),
    findTranslations: vi.fn(async () => new Map()),
    findSwapSummaries: vi.fn(async () => options.summaries ?? new Map()),
  };

  const rows = {
    queue: queue as unknown as QueueRepository,
    releases: {} as never,
    series: {} as never,
  };
  const config = {} as unknown as AppConfig;
  const importer = {} as unknown as ImporterPort;
  const reads = new QueueReadService(rows);
  const service = new QueueService(
    reads,
    new QueueLifecycleService(
      {
        ...rows,
        publisher: { publish: vi.fn() } as unknown as EventPublisherPort,
        config,
        transmission: {} as unknown as TransmissionPort,
        player: null,
        clock: noClock,
        removal: async () => 0,
        outbox: { rearmAndAttempt: async () => null },
      },
      (id) => reads.detail(id),
    ),
    new QueueEventService({ queue: rows.queue, importer, config }),
  );
  return { service, queue };
};

const errorBody = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse;
    return typeof response === 'function' ? response.call(error) : undefined;
  }
};

describe('QueueService.history — GET /api/v1/queue/:id/history (T28.3)', () => {
  it('answers the whole chain ascending by swapIndex, with swaps ascending by at', async () => {
    const root = item({ id: 'root', swapIndex: 0, chainId: null });
    const second = item({
      id: 'second',
      swapIndex: 1,
      chainId: 'root',
      state: 'swapped',
      swapReason: 'no_peers',
      healthCheckedAt: null,
      healthDetails: null,
    });
    const third = item({
      id: 'third',
      swapIndex: 2,
      chainId: 'root',
      state: 'downloading',
      swapReason: 'idle',
    });
    const early = swap({ id: 'swap-1', createdAt: '2026-11-06T09:00:00.000Z' });
    const late = swap({
      id: 'swap-2',
      downloadId: 'second',
      nextDownloadId: 'third',
      fromInfoHash: 'bbbb',
      toInfoHash: 'cccc',
      reason: 'idle',
      createdAt: '2026-11-06T09:30:00.000Z',
    });
    const harness = build({
      found: third,
      chain: [root, second, third],
      chainSwaps: [early, late],
    });

    const history = await harness.service.history('second');

    expect(harness.queue.listByChainWithContext).toHaveBeenCalledWith('root');
    expect(history.chainId).toBe('root');
    expect(history.items.map((entry) => entry.id)).toEqual(['root', 'second', 'third']);
    expect(history.items.map((entry) => entry.swapIndex)).toEqual([0, 1, 2]);
    expect(history.items[0]?.health).toEqual({
      verdict: 'no_peers',
      checkedAt: NOW,
      peersConnected: 0,
      reason: '0 peers connected, idle 515s',
    });
    expect(history.items[1]?.health).toBeNull();
    expect(history.swaps.map((entry) => entry.at)).toEqual([
      '2026-11-06T09:00:00.000Z',
      '2026-11-06T09:30:00.000Z',
    ]);
    expect(history.swaps[1]).toMatchObject({
      reason: 'idle',
      from: { downloadId: 'second' },
      to: { downloadId: 'third', infoHash: 'cccc' },
      details: { peersConnected: 0, ageSeconds: 540 },
    });
  });

  it('answers 404 queue_item_not_found for an unknown id', async () => {
    const harness = build({ found: null });

    expect(await errorBody(harness.service.history('missing'))).toEqual({
      error: 'queue_item_not_found',
    });
  });

  it('answers to:null for a no_candidate swap and uses the series title when the release is gone', async () => {
    const harness = build({
      found: item(),
      chain: [item({ release: null })],
      chainSwaps: [
        swap({ nextDownloadId: null, toTitle: null, toInfoHash: null, reason: 'no_candidate' }),
      ],
    });

    const history = await harness.service.history('root');

    expect(history.items[0]?.title).toBe('Yagate Kimi ni Naru');
    expect(history.items[0]?.indexer).toBeNull();
    expect(history.swaps[0]?.to).toBeNull();
  });
});

describe('QueueService.list — chainId and swap (T28.3)', () => {
  it('fills chainId and the swap summary from one batched read', async () => {
    const row = item({ id: 'row', chainId: 'root', swapIndex: 1 });
    const harness = build({
      list: [row],
      summaries: new Map([
        ['row', { count: 2, reason: 'no_peers', at: '2026-11-06T09:00:00.000Z' }],
      ]),
    });

    const [dto] = await harness.service.list();

    expect(harness.queue.findSwapSummaries).toHaveBeenCalledWith([row]);
    expect(dto?.chainId).toBe('root');
    expect(dto?.swap).toEqual({
      count: 2,
      reason: 'no_peers',
      at: '2026-11-06T09:00:00.000Z',
    });
  });

  it('answers chainId=id and swap:null for a root row that never swapped', async () => {
    const harness = build({ list: [item({ id: 'root', chainId: null })] });

    const [dto] = await harness.service.list();

    expect(dto?.chainId).toBe('root');
    expect(dto?.swap).toBeNull();
  });
});

describe('QueueService.swaps — GET /api/v1/queue/swaps (T28.3)', () => {
  it('echoes the clamped window and keeps the newest-first order', async () => {
    const newer = swap({ id: 'swap-2', createdAt: '2026-11-06T09:30:00.000Z' });
    const older = swap({ id: 'swap-1', createdAt: '2026-11-06T09:00:00.000Z' });
    const harness = build({ feed: [newer, older] });

    const feed = await harness.service.swaps('999', '999');

    expect(feed.sinceHours).toBe(168);
    expect(feed.count).toBe(2);
    expect(feed.swaps.map((entry) => entry.id)).toEqual(['swap-2', 'swap-1']);
    const [since, limit] = harness.queue.listSwapsSince.mock.calls[0] as [string, number];
    expect(limit).toBe(200);
    const ageHours = (Date.now() - Date.parse(since)) / 3_600_000;
    expect(ageHours).toBeGreaterThan(167.9);
    expect(ageHours).toBeLessThan(168.1);
  });

  it('clamps a zero window and limit up to one', async () => {
    const harness = build();

    const feed = await harness.service.swaps('0', '0');

    expect(feed.sinceHours).toBe(1);
    expect((harness.queue.listSwapsSince.mock.calls[0] as [string, number])[1]).toBe(1);
  });

  it('answers the defaults for a missing or non-numeric query', async () => {
    const harness = build();

    const feed = await harness.service.swaps(undefined, 'many');

    expect(feed.sinceHours).toBe(24);
    expect((harness.queue.listSwapsSince.mock.calls[0] as [string, number])[1]).toBe(50);
  });

  it('maps the feed entry with its chain, series and both torrents', async () => {
    const harness = build({ feed: [swap()] });

    const [entry] = (await harness.service.swaps()).swaps;

    expect(entry).toMatchObject({
      reason: 'no_peers',
      seriesId: 1,
      seriesTitle: 'Yagate Kimi ni Naru',
      season: 1,
      episodes: [3],
      chainId: 'root',
      downloadId: 'root',
      from: { infoHash: 'aaaa', title: 'Dropped torrent', indexer: 'nyaa' },
      to: { infoHash: 'bbbb', title: 'Replacement torrent', indexer: 'nyaa' },
    });
  });
});
