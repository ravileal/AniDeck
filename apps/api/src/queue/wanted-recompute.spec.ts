import 'reflect-metadata';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, QueueState, QueueTransitionOptions } from '../db/types.js';
import { IMPORT_ERRORS, ImportFailure } from '../importer/importer.errors.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import type { ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import { TorrentSwapService } from './torrent-swap.service.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TorrentWatchdogService } from './torrent-watchdog.service.js';
import { QueueCoverageService } from './coverage.service.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * Spec 53 — after every terminal transition of a queue item with an infohash, the torrent's
 * wanted set is recomputed from the rows still active on the hash: a non-empty union is
 * republished as `download.files-selected` (replace on the executor), an empty union removes
 * only the torrent entry (`deleteLocalData=false`) and stamps the terminated row. Measured
 * before/during/after, with positive and negative assertions at every point.
 */

const NOW = new Date('2026-12-15T05:00:00.000Z');
const CREATED = '2026-12-15T04:00:00.000Z';
const HASH = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const HASH_LOWER = 'abcdef0123456789abcdef0123456789abcdef01';

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-a',
  seriesId: 1,
  releaseId: 5,
  season: 1,
  episodes: [23],
  magnet: null,
  torrentUrl: null,
  infoHash: HASH,
  state: 'importing',
  attempts: 0,
  lastError: null,
  removedEpisodes: [],
  downloadRemovedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: CREATED,
  updatedAt: CREATED,
  ...overrides,
});

interface FakeQueue {
  queue: QueueRepository;
  rows: QueueItem[];
  stamps: { id: string; at: string }[];
  countSwaps: ReturnType<typeof vi.fn>;
  /** Runs inside `transition`, after the state is written and before it returns. */
  onTransition: ((id: string, to: QueueState) => void) | null;
}

const makeQueue = (initial: QueueItem[]): FakeQueue => {
  const rows = initial.map((row) => ({ ...row }));
  const stamps: { id: string; at: string }[] = [];
  const fake: FakeQueue = {
    rows,
    stamps,
    countSwaps: vi.fn(async () => 0),
    onTransition: null,
    queue: null as unknown as QueueRepository,
  };
  const queue = {
    list: vi.fn(async (filter: { state?: QueueState } = {}) =>
      rows.filter((row) => filter.state === undefined || row.state === filter.state),
    ),
    findById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
    transition: vi.fn(async (id: string, to: QueueState, options?: QueueTransitionOptions) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return null;
      rows[index] = {
        ...(rows[index] as QueueItem),
        state: to,
        lastError:
          options?.lastError === undefined
            ? (rows[index] as QueueItem).lastError
            : options.lastError,
      };
      fake.onTransition?.(id, to);
      return rows[index];
    }),
    markDownloadRemoved: vi.fn(async (id: string, at: string) => {
      stamps.push({ id, at });
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return null;
      rows[index] = { ...(rows[index] as QueueItem), downloadRemovedAt: at };
      return rows[index];
    }),
    updateHealth: vi.fn(
      async (
        id: string,
        update: {
          verdict: string;
          checkedAt: string;
          details: Record<string, unknown>;
          strikes: number;
        },
      ) => {
        const index = rows.findIndex((row) => row.id === id);
        if (index === -1) return null;
        rows[index] = {
          ...(rows[index] as QueueItem),
          healthVerdict: update.verdict,
          healthCheckedAt: update.checkedAt,
          healthDetails: update.details,
          strikes: update.strikes,
        };
        return rows[index];
      },
    ),
    countSwapsInChain: fake.countSwaps,
    listTransitionsFor: vi.fn(
      async (ids: string[]) =>
        new Map(
          ids.map((id) => [id, [{ from: 'queued', to: 'published', eventId: null, at: CREATED }]]),
        ),
    ),
  } as unknown as QueueRepository;
  fake.queue = queue;
  return fake;
};

const makeTransmission = () => ({
  listFiles: vi.fn(async () => []),
  listTorrentHashes: vi.fn(async () => [HASH_LOWER]),
  selectFiles: vi.fn(async () => undefined),
  removeTorrent: vi.fn(async () => undefined),
  stopTorrent: vi.fn(async () => undefined),
  startTorrent: vi.fn(async () => undefined),
  moveToTop: vi.fn(async () => true),
});

const config = (): AppConfig =>
  ({
    hubUrl: 'http://127.0.0.1:8495',
    torrentWatchdog: true,
    torrentWatchdogMinAgeSeconds: 180,
    torrentWatchdogStrikes: 2,
    torrentWatchdogMaxSwaps: 2,
    torrentReconcileMinAgeSeconds: 180,
    downloadsPath: '/downloads/anime',
  }) as unknown as AppConfig;

type ImportImpl = (item: QueueItem) => Promise<{ imported: boolean; files: string[] }>;

const makeEvents = (
  fake: FakeQueue,
  importImpl: ImportImpl,
  publishImpl?: () => Promise<{ eventId: number | null; status: number }>,
) => {
  const publish = vi.fn(async (..._args: unknown[]) =>
    publishImpl ? publishImpl() : { eventId: 77, status: 202 },
  );
  const transmission = makeTransmission();
  const importer = { import: vi.fn(importImpl) };
  const events = new QueueEventService({
    queue: fake.queue,
    importer: importer as unknown as ImporterPort,
    config: config(),
    publisher: { publish } as unknown as EventPublisherPort,
    transmission: transmission as unknown as TransmissionPort,
  });
  return { events, publish, transmission, importer };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spec 53 — wanted recompute after import terminals (queue.events)', () => {
  it('W1: importing the row publishes the sibling union without its own episode', async () => {
    const fake = makeQueue([
      item({ id: 'queue-a', episodes: [23], state: 'importing' }),
      item({
        id: 'queue-b',
        episodes: [21, 24, 25, 27],
        state: 'downloading',
        infoHash: HASH_LOWER,
      }),
    ]);
    let publishDuringImport: number | null = null;
    let publishAtTransition: number | null = null;
    const { events, publish, transmission, importer } = makeEvents(fake, async () => {
      publishDuringImport = publish.mock.calls.length;
      return { imported: true, files: [] };
    });
    fake.onTransition = (id, to) => {
      if (id === 'queue-a' && to === 'imported') publishAtTransition = publish.mock.calls.length;
    };

    // ANTES: both rows live on the same pack hash; nothing published, nothing removed.
    expect(fake.rows.map((row) => row.state)).toEqual(['importing', 'downloading']);
    expect(publish).not.toHaveBeenCalled();
    expect(transmission.removeTorrent).not.toHaveBeenCalled();

    const outcome = await events.complete({ download_id: 'queue-a', hash: HASH_LOWER });
    await events.whenIdle();

    // DURANTE: the import ran before any republish; at the very transition, still nothing.
    expect(outcome).toEqual({ ok: true, imported: false, reason: 'accepted' });
    expect(importer.import).toHaveBeenCalledTimes(1);
    expect(publishDuringImport).toBe(0);
    expect(publishAtTransition).toBe(0);
    // DEPOIS: imported, and the wanted set is exactly the still-active sibling union — no 23.
    expect(fake.rows[0]).toMatchObject({ state: 'imported', lastError: null });
    expect(fake.rows[1]).toMatchObject({ state: 'downloading' });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'download.files-selected',
      {
        download_id: 'queue-a',
        info_hash: HASH_LOWER,
        season: 1,
        episodes: [21, 24, 25, 27],
      },
      { idempotencyKey: 'queue-a:files:e21-24-25-27' },
    );
    const payload = publish.mock.calls[0]?.[1] as { episodes: number[] };
    expect(payload.episodes).not.toContain(23);
    // Negative: a non-empty union never removes the torrent nor stamps the row.
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.stamps).toEqual([]);
    expect(fake.rows[0]?.downloadRemovedAt ?? null).toBeNull();
  });

  it('W2: importing the last active row removes only the entry and stamps it; pack files stay', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'wanted-recompute-'));
    const packFile = join(directory, 'ep23.mkv');
    writeFileSync(packFile, 'payload');
    try {
      const fake = makeQueue([item({ id: 'queue-a', episodes: [23], state: 'importing' })]);
      const { events, publish, transmission } = makeEvents(fake, async () => ({
        imported: true,
        files: [],
      }));

      // ANTES: the sole active row, pack payload on disk, nothing removed yet.
      expect(fake.rows[0]).toMatchObject({ state: 'importing' });
      expect(existsSync(packFile)).toBe(true);
      expect(transmission.removeTorrent).not.toHaveBeenCalled();

      await events.complete({ download_id: 'queue-a', hash: HASH_LOWER });
      await events.whenIdle();

      // DEPOIS: imported, entry removed without local data exactly once, row stamped,
      // no empty-set publish, and the pack payload is untouched on disk.
      expect(fake.rows[0]).toMatchObject({ state: 'imported' });
      expect(transmission.removeTorrent).toHaveBeenCalledTimes(1);
      expect(transmission.removeTorrent).toHaveBeenCalledWith(HASH_LOWER, false);
      expect(fake.stamps).toHaveLength(1);
      expect(fake.stamps[0]?.id).toBe('queue-a');
      expect(fake.rows[0]?.downloadRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(publish).not.toHaveBeenCalled();
      expect(existsSync(packFile)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('import failure (importer answers not-imported) also recomputes the sibling union', async () => {
    const fake = makeQueue([
      item({ id: 'queue-a', episodes: [23], state: 'importing' }),
      item({ id: 'queue-b', episodes: [25], state: 'downloading', infoHash: HASH_LOWER }),
    ]);
    const { events, publish, transmission } = makeEvents(fake, async () => ({
      imported: false,
      files: [],
    }));

    await events.complete({ download_id: 'queue-a', hash: HASH_LOWER });
    await events.whenIdle();

    expect(fake.rows[0]?.state).toBe('failed');
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'download.files-selected',
      { download_id: 'queue-a', info_hash: HASH_LOWER, season: 1, episodes: [25] },
      { idempotencyKey: 'queue-a:files:e25' },
    );
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.stamps).toEqual([]);
  });

  it('import failure (importer throws a final error) also recomputes the sibling union', async () => {
    const fake = makeQueue([
      item({ id: 'queue-a', episodes: [23], state: 'importing' }),
      item({ id: 'queue-b', episodes: [24], state: 'downloading', infoHash: HASH_LOWER }),
    ]);
    const { events, publish, transmission } = makeEvents(fake, async () => {
      throw new ImportFailure(IMPORT_ERRORS.importFailed);
    });

    await events.complete({ download_id: 'queue-a', hash: HASH_LOWER });
    await events.whenIdle();

    expect(fake.rows[0]).toMatchObject({ state: 'failed', lastError: 'import_failed' });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'download.files-selected',
      { download_id: 'queue-a', info_hash: HASH_LOWER, season: 1, episodes: [24] },
      { idempotencyKey: 'queue-a:files:e24' },
    );
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
  });

  it('W4: a hub outage on the recompute publish leaves the terminal transition intact and warns', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fake = makeQueue([
      item({ id: 'queue-a', episodes: [23], state: 'importing' }),
      item({ id: 'queue-b', episodes: [25], state: 'downloading', infoHash: HASH_LOWER }),
    ]);
    const { events, publish, transmission } = makeEvents(
      fake,
      async () => ({ imported: true, files: [] }),
      async () => ({ eventId: null, status: 0 }),
    );

    // ANTES: importing row + active sibling; the hub will refuse the recompute.
    expect(fake.rows[0]).toMatchObject({ state: 'importing' });
    expect(publish).not.toHaveBeenCalled();

    await expect(events.complete({ download_id: 'queue-a', hash: HASH_LOWER })).resolves.toEqual({
      ok: true,
      imported: false,
      reason: 'accepted',
    });
    await expect(events.whenIdle()).resolves.toBeUndefined();

    // DEPOIS: the import terminal is untouched, the publish was attempted once, the torrent
    // was NOT removed as a fallback, and the failure is one warn naming the row.
    expect(fake.rows[0]).toMatchObject({ state: 'imported', lastError: null });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.stamps).toEqual([]);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('queue-a'))).toBe(true);
  });

  it('a cancelled row answered not_eligible never imports nor recomputes (no cancel double-fire)', async () => {
    const fake = makeQueue([
      item({ id: 'queue-a', episodes: [23], state: 'cancelled' }),
      item({ id: 'queue-b', episodes: [25], state: 'downloading', infoHash: HASH_LOWER }),
    ]);
    const { events, publish, transmission, importer } = makeEvents(fake, async () => ({
      imported: true,
      files: [],
    }));

    const outcome = await events.complete({ download_id: 'queue-a', hash: HASH_LOWER });
    await events.whenIdle();

    expect(outcome).toEqual({ ok: true, imported: false, reason: 'not_eligible' });
    expect(importer.import).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.rows[0]).toMatchObject({ state: 'cancelled' });
  });
});

const noPeers = (): TorrentHealth => ({
  verdict: 'no_peers',
  found: true,
  peersConnected: 0,
  status: 4,
  statusName: 'downloading',
  percent: 3.2,
  rateDownload: 0,
  ageSeconds: 3600,
  idleSeconds: 3500,
  trackers: [],
  reason: '0 peers connected',
});

const makeWatchdog = (fake: FakeQueue, swapImpl: (item: QueueItem) => Promise<unknown>) => {
  const probe = vi.fn(async (hashes: readonly string[]) => ({
    checkedAt: NOW.toISOString(),
    byHash: new Map(hashes.map((hash) => [hash, noPeers()])),
  }));
  const swap = vi.fn(swapImpl);
  const clock = {
    wake: vi.fn(async () => undefined),
    sleep: vi.fn(async () => undefined),
  } as unknown as TorrentWatchdogClock;
  const coverage = {
    checkRow: vi.fn().mockResolvedValue({ status: 'ok' }),
  } as unknown as QueueCoverageService;
  const service = new TorrentWatchdogService(
    fake.queue,
    { probe } as unknown as TorrentHealthPort,
    { swap } as unknown as TorrentSwapService,
    clock,
    config(),
    coverage,
  );
  const publish = vi.fn(async () => ({ eventId: 88, status: 202 }));
  const transmission = makeTransmission();
  const events = new QueueEventService({
    queue: fake.queue,
    importer: {
      import: vi.fn(async () => ({ imported: true, files: [] })),
    } as unknown as ImporterPort,
    config: config(),
    publisher: { publish } as unknown as EventPublisherPort,
    transmission: transmission as unknown as TransmissionPort,
  });
  Object.assign(service, { transmission, events, publisher: { publish } });
  return { service, publish, transmission, swap, probe };
};

describe('spec 53 — wanted recompute after watchdog terminals (W3)', () => {
  it('W3 fail: a row failed by the watchdog (chain exhausted) republishes the sibling union', async () => {
    const fake = makeQueue([
      item({ id: 'queue-1', episodes: [8, 11], state: 'published', strikes: 1 }),
      item({
        id: 'queue-2',
        episodes: [1, 14],
        state: 'downloading',
        infoHash: HASH_LOWER,
      }),
    ]);
    fake.countSwaps.mockResolvedValue(2);
    const { service, publish, transmission, swap } = makeWatchdog(fake, async () => ({
      id: 'swap-never',
    }));
    let publishAtFail: number | null = null;
    fake.onTransition = (id, to) => {
      if (id === 'queue-1' && to === 'failed') publishAtFail = publish.mock.calls.length;
    };

    // ANTES: target in flight with one strike, sibling active on the same hash, no publish.
    expect(fake.rows[0]).toMatchObject({ state: 'published', strikes: 1 });
    expect(fake.rows[1]).toMatchObject({ state: 'downloading' });
    expect(publish).not.toHaveBeenCalled();

    const tick = await service.runOnce(NOW);

    // DEPOIS: failed with the honest reason, publish exactly once AFTER the transition
    // (0 at transition time), union = sibling episodes only; no removal, sibling untouched.
    expect(tick).toMatchObject({ swaps: 1 });
    expect(fake.rows[0]).toMatchObject({ state: 'failed' });
    expect(swap).not.toHaveBeenCalled();
    expect(publishAtFail).toBe(0);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'download.files-selected',
      {
        download_id: 'queue-1',
        info_hash: HASH_LOWER,
        season: 1,
        episodes: [1, 14],
      },
      { idempotencyKey: 'queue-1:files:e1-14' },
    );
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.stamps).toEqual([]);
    expect(fake.rows[1]).toMatchObject({ state: 'downloading' });
  });

  it('W3 swap: a row swapped by the watchdog recomputes the old hash from the rows still active', async () => {
    const fake = makeQueue([
      item({ id: 'queue-1', episodes: [8, 11], state: 'published', strikes: 1, chainId: 'root' }),
      item({
        id: 'queue-2',
        episodes: [1, 14],
        state: 'downloading',
        infoHash: HASH_LOWER,
      }),
    ]);
    // The real swap service grabs the replacement, then transitions the dropped row and
    // answers the swap record; this fake reproduces that post-state on the old row.
    const { service, publish, transmission, swap } = makeWatchdog(fake, async (row) => {
      await fake.queue.transition(row.id, 'swapped', { lastError: 'torrent_swapped:no_peers' });
      return { id: 'swap-1' };
    });
    let publishAtSwap: number | null = null;
    fake.onTransition = (_id, to) => {
      if (to === 'swapped') publishAtSwap = publish.mock.calls.length;
    };

    // ANTES: both rows in flight on the old hash; nothing published.
    expect(fake.rows[0]).toMatchObject({ state: 'published' });
    expect(publish).not.toHaveBeenCalled();

    const tick = await service.runOnce(NOW);

    // DEPOIS: swapped exactly once through the watchdog, then one recompute publish for
    // the old hash with the sibling union; the entry is not removed (sibling still active).
    expect(tick).toMatchObject({ swaps: 1 });
    expect(swap).toHaveBeenCalledTimes(1);
    expect(fake.rows[0]).toMatchObject({ state: 'swapped' });
    expect(publishAtSwap).toBe(0);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      'download.files-selected',
      {
        download_id: 'queue-1',
        info_hash: HASH_LOWER,
        season: 1,
        episodes: [1, 14],
      },
      { idempotencyKey: 'queue-1:files:e1-14' },
    );
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(fake.stamps).toEqual([]);
    expect(fake.rows[1]).toMatchObject({ state: 'downloading' });
  });

  it('watchdog fail of the last active row removes only the entry and stamps it', async () => {
    const fake = makeQueue([
      item({ id: 'queue-1', episodes: [8], state: 'published', strikes: 1 }),
    ]);
    fake.countSwaps.mockResolvedValue(2);
    const { service, publish, transmission } = makeWatchdog(fake, async () => null);

    await service.runOnce(NOW);

    expect(fake.rows[0]).toMatchObject({ state: 'failed' });
    expect(transmission.removeTorrent).toHaveBeenCalledTimes(1);
    expect(transmission.removeTorrent).toHaveBeenCalledWith(HASH_LOWER, false);
    expect(fake.stamps).toHaveLength(1);
    expect(fake.stamps[0]?.id).toBe('queue-1');
    expect(fake.rows[0]?.downloadRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(publish).not.toHaveBeenCalled();
  });
});
