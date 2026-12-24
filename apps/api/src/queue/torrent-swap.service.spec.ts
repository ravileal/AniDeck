import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { QueueRepository, ReleaseRepository } from '../db/ports.js';
import type { DownloadSwap, NewDownloadSwap, QueueItem, Release } from '../db/types.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import type { GrabOutcome, GrabService } from './grab.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import type { ReleasesService } from '../releases/releases.service.js';
import type { TransmissionPort } from './transmission.port.js';
import { TORRENT_SWAPPED, TorrentSwapService } from './torrent-swap.service.js';

/**
 * T28.3 — the ordered effects of a swap: pick the best candidate while excluding dead hashes,
 * grab through the single writer with the chain fields, remove the dropped torrent only after a
 * replacement exists, mark the old row `swapped`, and append the swap row.
 *
 * Peer-aware (S56) — with no usable candidate (or a failed grab) the current torrent is KEPT:
 * no removal, no transition, no swap row, so the item is never failed for lack of an alternative
 * and the watchdog keeps probing it. The only health failure left is the watchdog's swap cap.
 * An `idle`/stalled torrent (seeds known, download not moving) is replaced only by a candidate
 * whose feed seeders beat the seeds the current trackers actually report.
 *
 * T39 — the dropped hash is **not** blocklisted: "no peers now" is transient, and a `blocklist`
 * row turned a few bad minutes into a permanent `409 release_blocked`.
 */

const NOW_ISO = '2026-11-06T10:10:00.000Z';
const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const BLOCKED = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const CANDIDATE = 'cccccccccccccccccccccccccccccccccccccccc';
const HEALTHY = 'dddddddddddddddddddddddddddddddddddddddd';

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'old-download',
  seriesId: 1,
  releaseId: 5,
  season: 1,
  episodes: [3],
  magnet: null,
  torrentUrl: null,
  infoHash: HASH,
  state: 'published',
  attempts: 0,
  lastError: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: 'root-download',
  swapIndex: 1,
  swapReason: 'no_peers',
  healthVerdict: 'no_peers',
  healthCheckedAt: NOW_ISO,
  healthDetails: null,
  strikes: 2,
  createdAt: '2026-11-06T09:00:00.000Z',
  updatedAt: NOW_ISO,
  ...overrides,
});

const health = (overrides: Partial<TorrentHealth> = {}): TorrentHealth => ({
  verdict: 'no_peers',
  found: true,
  peersConnected: 0,
  status: 4,
  statusName: 'downloading',
  percent: 3.2,
  rateDownload: 0,
  ageSeconds: 540,
  idleSeconds: 515,
  trackers: [
    { host: 'tracker.example', announce: 'success', seeds: 3, leechers: 0, lastAnnounceAt: null },
  ],
  reason: '0 peers connected, idle 515s',
  ...overrides,
});

const releaseDto = (
  id: number,
  infoHash: string | null,
  overrides: Partial<ReleaseDto> = {},
): ReleaseDto => ({
  id,
  seriesId: 1,
  indexer: 'nyaa',
  title: `[SubsPlease] Yagate Kimi ni Naru - 03 (1080p) [${id}]`,
  guid: `https://nyaa.si/view/${id}`,
  infoHash,
  size: 1_000,
  seeders: 10,
  category: '1_2',
  parsed: {
    resolution: '1080p',
    source: 'BD',
    codec: 'h265',
    audio: ['jpn'],
    group: null,
    season: 1,
    episodes: [3],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'multi',
    confidence: 0.8,
  },
  score: 80,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: NOW_ISO,
  ...overrides,
});

const releaseRow = (): Release => ({
  id: 5,
  seriesId: 1,
  indexer: 'nyaa',
  title: 'Dropped torrent',
  guid: 'https://nyaa.si/view/5',
  infoHash: HASH,
  size: 1_000,
  seeders: 0,
  category: null,
  parsed: {},
  score: 0,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: NOW_ISO,
});

interface Harness {
  service: TorrentSwapService;
  events: string[];
  list: ReturnType<typeof vi.fn>;
  grab: ReturnType<typeof vi.fn>;
  transition: ReturnType<typeof vi.fn>;
  recordSwap: ReturnType<typeof vi.fn>;
  block: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
}

const build = (
  options: {
    stored?: ReleaseDto[];
    refreshed?: ReleaseDto[];
    blocked?: string[];
    grabFails?: Error;
    removeFails?: Error;
    refreshFails?: Error;
  } = {},
): Harness => {
  const events: string[] = [];
  const stored = options.stored ?? [releaseDto(9, CANDIDATE)];
  const refreshed = options.refreshed ?? [];

  const list = vi.fn(async (_seriesId: number, query: { refresh: boolean }) => {
    events.push(query.refresh ? 'refresh' : 'list');
    if (query.refresh && options.refreshFails !== undefined) throw options.refreshFails;
    return query.refresh ? refreshed : stored;
  });

  const grab = vi.fn(async () => {
    events.push('grab');
    if (options.grabFails !== undefined) throw options.grabFails;
    return {
      item: { id: 'new-download' },
      created: true,
    } as unknown as GrabOutcome;
  });

  const transition = vi.fn(async (id: string, state: string, transitionOptions: unknown) => {
    events.push(`transition:${state}`);
    return { ...item(), id, state, transitionOptions };
  });

  const recordSwap = vi.fn(async (input: NewDownloadSwap): Promise<DownloadSwap> => {
    events.push(`swap:${input.reason}`);
    return {
      id: 'swap-1',
      ...input,
      episodes: [...input.episodes],
      seriesTitle: 'Yagate Kimi ni Naru',
      chainId: 'root-download',
    };
  });

  const adopt = vi.fn(
    async (id: string, chain: { chainId: string; swapIndex: number; swapReason: string }) => {
      events.push('adopt');
      return {
        ...item(),
        id,
        chainId: chain.chainId,
        swapIndex: chain.swapIndex,
        swapReason: chain.swapReason,
      };
    },
  );

  const block = vi.fn(async () => {
    events.push('block');
  });

  const remove = vi.fn(async () => {
    events.push('remove');
    if (options.removeFails !== undefined) throw options.removeFails;
  });

  const queue = {
    listBlockedInfoHashes: vi.fn(async () => options.blocked ?? []),
    blockInfoHash: block,
    transition,
    adoptIntoChain: adopt,
    recordSwap,
  } as unknown as QueueRepository;

  const releases = { list } as unknown as ReleasesService;
  const releaseRows = { findById: async () => releaseRow() } as unknown as ReleaseRepository;
  const transmission = {
    removeTorrent: remove,
    moveToTop: async () => true,
  } as unknown as TransmissionPort;

  const service = new TorrentSwapService(
    queue,
    releaseRows,
    releases,
    { grab } as unknown as GrabService,
    transmission,
  );

  return { service, events, list, grab, transition, recordSwap, block, remove };
};

describe('TorrentSwapService.swap — success', () => {
  it('picks and grabs before removing the dropped torrent', async () => {
    const harness = build();

    const swap = await harness.service.swap(item(), health());

    expect(harness.events.slice(0, 2)).toEqual(['list', 'grab']);
    expect(harness.events.indexOf('remove')).toBeGreaterThan(harness.events.indexOf('grab'));
    expect(swap?.reason).toBe('no_peers');
  });

  it('excludes the dropped infohash and every blocked one from the candidates', async () => {
    const harness = build({
      stored: [releaseDto(7, HASH), releaseDto(8, BLOCKED), releaseDto(9, CANDIDATE)],
      blocked: [BLOCKED],
    });

    await harness.service.swap(item(), health());

    const [grabInput] = harness.grab.mock.calls[0] as [{ releaseId: number; episodes: number[] }];
    expect(grabInput.releaseId).toBe(9);
    expect(grabInput.episodes).toEqual([3]);
  });

  it('refreshes the stored rows once when nothing usable is stored', async () => {
    const harness = build({
      stored: [releaseDto(7, HASH)],
      refreshed: [releaseDto(9, CANDIDATE)],
    });

    await harness.service.swap(item(), health());

    expect(harness.list.mock.calls.map((call) => call[1])).toEqual([
      { refresh: false },
      { refresh: true },
    ]);
  });

  it('carries the chain fields on the replacement grab', async () => {
    const harness = build();

    await harness.service.swap(item(), health());

    expect(harness.grab).toHaveBeenCalledWith(
      { releaseId: 9, episodes: [3], season: 1 },
      { chainId: 'root-download', swapIndex: 2, swapReason: 'no_peers' },
    );
  });

  it('passes the item season to the health swap grab', async () => {
    const harness = build();

    await harness.service.swap(item({ season: 2 }), health());

    expect(harness.grab).toHaveBeenCalledWith(
      { releaseId: 9, episodes: [3], season: 2 },
      { chainId: 'root-download', swapIndex: 2, swapReason: 'no_peers' },
    );
  });

  it('passes the item season to the coverage swap grab', async () => {
    const harness = build();

    await harness.service.swapForCoverage(item({ season: 2 }), {
      coverageReason: 'pack_missing_episode:4',
      excludeDownloadId: 'old-download',
      failOnNoCandidate: false,
    });

    expect(harness.grab).toHaveBeenCalledWith(
      { releaseId: 9, episodes: [3], season: 2 },
      {
        chainId: 'root-download',
        swapIndex: 2,
        swapReason: 'pack_missing_episode:4',
        excludeDownloadId: 'old-download',
      },
    );
  });

  it('passes the item season to the stall swap grab', async () => {
    const harness = build();

    await harness.service.swapForStall(item({ season: 2 }), {
      stallReason: 'torrent_stalled:45%_60s',
      excludeDownloadId: 'old-download',
      failOnNoCandidate: false,
    });

    expect(harness.grab).toHaveBeenCalledWith(
      { releaseId: 9, episodes: [3], season: 2 },
      {
        chainId: 'root-download',
        swapIndex: 2,
        swapReason: 'torrent_stalled:45%_60s',
        excludeDownloadId: 'old-download',
      },
    );
  });

  it('marks the old row swapped and records the swap with its destination', async () => {
    const harness = build();

    const swap = await harness.service.swap(item(), health());

    expect(harness.transition).toHaveBeenCalledWith('old-download', 'swapped', {
      lastError: `${TORRENT_SWAPPED}:no_peers`,
    });
    expect(harness.recordSwap).toHaveBeenCalledWith(
      expect.objectContaining({
        downloadId: 'old-download',
        nextDownloadId: 'new-download',
        seriesId: 1,
        season: 1,
        episodes: [3],
        fromInfoHash: HASH,
        fromTitle: 'Dropped torrent',
        fromIndexer: 'nyaa',
        toInfoHash: CANDIDATE,
        toIndexer: 'nyaa',
        reason: 'no_peers',
      }),
    );
    expect(swap).toMatchObject({ nextDownloadId: 'new-download', reason: 'no_peers' });
    expect(swap?.details).toMatchObject({ peersConnected: 0, ageSeconds: 540 });
  });

  it('does not blocklist the dropped hash: no_healthy_peers is transient (T39)', async () => {
    const harness = build();

    await harness.service.swap(item(), health());

    expect(harness.block).not.toHaveBeenCalled();
  });

  it('does not abort when the torrent removal fails', async () => {
    const harness = build({ removeFails: new Error('client down') });

    const swap = await harness.service.swap(item(), health());

    expect(harness.grab).toHaveBeenCalledTimes(1);
    expect(swap?.nextDownloadId).toBe('new-download');
  });

  it('accepts a stopped incomplete verdict, and refuses a stopped complete one (T39)', async () => {
    const harness = build();

    const swap = await harness.service.swap(
      item(),
      health({ verdict: 'stopped', status: 0, statusName: 'stopped', percent: 0 }),
    );
    expect(swap?.reason).toBe('stopped');

    const complete = build();
    await expect(
      complete.service.swap(item(), health({ verdict: 'stopped', percent: 100 })),
    ).rejects.toThrow(/bad verdict/);
    expect(complete.events).toEqual([]);
  });

  it('keeps the idle and missing verdicts distinct in the swap reason', async () => {
    for (const verdict of ['idle', 'missing'] as const) {
      const harness = build();
      await harness.service.swap(item(), health({ verdict }));
      expect(harness.recordSwap).toHaveBeenCalledWith(expect.objectContaining({ reason: verdict }));
      expect(harness.transition).toHaveBeenCalledWith('old-download', 'swapped', {
        lastError: `${TORRENT_SWAPPED}:${verdict}`,
      });
    }
  });
});

describe('TorrentSwapService.swap — no candidate (keep the current torrent)', () => {
  it('keeps the row and the torrent when no candidate covers the episode', async () => {
    const harness = build({ stored: [releaseDto(7, HASH)], refreshed: [] });

    const swap = await harness.service.swap(item(), health());

    expect(swap).toBeNull();
    expect(harness.grab).not.toHaveBeenCalled();
    expect(harness.remove).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.recordSwap).not.toHaveBeenCalled();
    expect(harness.block).not.toHaveBeenCalled();
  });

  it('treats a failed refresh as no candidate instead of throwing or failing the row', async () => {
    const harness = build({
      stored: [releaseDto(7, HASH)],
      refreshFails: new Error('indexers_unavailable'),
    });

    const swap = await harness.service.swap(item(), health());

    expect(swap).toBeNull();
    expect(harness.remove).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
  });

  it('keeps the current torrent when the replacement grab throws', async () => {
    const harness = build({ grabFails: new Error('hub_unavailable') });

    const swap = await harness.service.swap(item(), health());

    expect(swap).toBeNull();
    expect(harness.remove).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.recordSwap).not.toHaveBeenCalled();
  });

  it('refuses a healthy verdict: only a bad probe can accuse a torrent', async () => {
    const harness = build();

    await expect(
      harness.service.swap(
        item(),
        health({ verdict: 'healthy', rateDownload: 1_000, idleSeconds: 0 }),
      ),
    ).rejects.toThrow(/bad verdict/);
    expect(harness.events).toEqual([]);
  });
});

describe('TorrentSwapService.swap — idle/stalled needs a healthier candidate', () => {
  const idleHealth = health({
    verdict: 'idle',
    peersConnected: 2,
    rateDownload: 0,
    idleSeconds: 515,
    trackers: [
      { host: 'tracker.example', announce: 'success', seeds: 5, leechers: 1, lastAnnounceAt: null },
    ],
  });

  it('skips a higher-scored candidate that is not healthier and grabs the healthy one', async () => {
    const harness = build({
      stored: [
        releaseDto(9, CANDIDATE, { score: 90, seeders: 3 }),
        releaseDto(10, HEALTHY, { score: 54, seeders: 64 }),
      ],
    });

    const swap = await harness.service.swap(item(), idleHealth);

    const [grabInput] = harness.grab.mock.calls[0] as [{ releaseId: number; episodes: number[] }];
    expect(grabInput.releaseId).toBe(10);
    expect(swap?.reason).toBe('idle');
    expect(harness.remove).toHaveBeenCalledTimes(1);
  });

  it('keeps the current torrent when no candidate beats the tracker seeds', async () => {
    const harness = build({
      stored: [
        releaseDto(9, CANDIDATE, { score: 90, seeders: 5 }),
        releaseDto(10, HEALTHY, { score: 54, seeders: null }),
      ],
      refreshed: [],
    });

    const swap = await harness.service.swap(item(), idleHealth);

    expect(swap).toBeNull();
    expect(harness.grab).not.toHaveBeenCalled();
    expect(harness.remove).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
  });

  it('swaps a stalled download the probe still calls healthy (rate 0, idle past the threshold)', async () => {
    const harness = build({ stored: [releaseDto(10, HEALTHY, { score: 54, seeders: 64 })] });

    const swap = await harness.service.swap(
      item(),
      health({
        verdict: 'healthy',
        peersConnected: 3,
        rateDownload: 0,
        idleSeconds: 600,
        trackers: [
          {
            host: 'tracker.example',
            announce: 'success',
            seeds: 5,
            leechers: 1,
            lastAnnounceAt: null,
          },
        ],
      }),
    );

    expect(swap?.reason).toBe('idle');
    expect(harness.grab).toHaveBeenCalledTimes(1);
    expect(harness.transition).toHaveBeenCalledWith('old-download', 'swapped', {
      lastError: `${TORRENT_SWAPPED}:idle`,
    });
  });
});
