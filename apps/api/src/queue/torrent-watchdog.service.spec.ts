import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueHealthUpdate, QueueItem } from '../db/types.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { NO_HEALTHY_PEERS } from './torrent-swap.service.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TorrentWatchdogService } from './torrent-watchdog.service.js';

/**
 * T28.3 — the watchdog's behaviour: no probe while a row is young, a broken probe never touches the
 * strikes, bad verdicts accrue and reset, the swap happens exactly at the threshold, the chain cap
 * fails the row instead, and neither an individual row nor a whole run can throw out of the
 * interval.
 */

const NOW = new Date('2026-11-06T10:10:00.000Z');
const CREATED = '2026-11-06T09:00:00.000Z';
const HASH = 'abcdef0123456789abcdef0123456789abcdef01';

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({
    torrentWatchdog: true,
    torrentWatchdogIntervalMs: 60_000,
    torrentWatchdogMinAgeSeconds: 180,
    torrentWatchdogStrikes: 2,
    torrentWatchdogMaxSwaps: 2,
    torrentWatchdogProbeTimeoutMs: 20_000,
    ...overrides,
  }) as unknown as AppConfig;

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
  trackers: [],
  reason: '0 peers connected',
  ...overrides,
});

const row = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-1',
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
  chainId: null,
  swapIndex: 0,
  swapReason: null,
  healthVerdict: null,
  healthCheckedAt: null,
  healthDetails: null,
  strikes: 0,
  createdAt: CREATED,
  updatedAt: CREATED,
  ...overrides,
});

interface Harness {
  service: TorrentWatchdogService;
  rows: QueueItem[];
  probe: ReturnType<typeof vi.fn>;
  swap: ReturnType<typeof vi.fn>;
  updateHealth: ReturnType<typeof vi.fn>;
  transition: ReturnType<typeof vi.fn>;
  countSwaps: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
}

const build = (
  rows: QueueItem[],
  options: { config?: AppConfig; healths?: unknown } = {},
): Harness => {
  const stateRows = rows;
  const list = vi.fn(async (filter: { state?: string } = {}) =>
    stateRows.filter((item) => filter.state === undefined || item.state === filter.state),
  );
  const updateHealth = vi.fn(async (id: string, update: QueueHealthUpdate) => {
    const index = stateRows.findIndex((item) => item.id === id);
    if (index === -1) return null;
    stateRows[index] = {
      ...(stateRows[index] as QueueItem),
      healthVerdict: update.verdict,
      healthCheckedAt: update.checkedAt,
      healthDetails: update.details,
      strikes: update.strikes,
    };
    return stateRows[index];
  });
  const transition = vi.fn(async (id: string, state: QueueItem['state']) => {
    const index = stateRows.findIndex((item) => item.id === id);
    if (index === -1) return null;
    stateRows[index] = { ...(stateRows[index] as QueueItem), state };
    return stateRows[index];
  });
  const countSwaps = vi.fn(async () => 0);

  const queue = {
    list,
    updateHealth,
    transition,
    countSwapsInChain: countSwaps,
  } as unknown as QueueRepository;

  const answer = options.healths;
  const probe = vi.fn(async () => answer);
  const port = { probe } as unknown as TorrentHealthPort;
  const swap = vi.fn(async () => ({ id: 'swap-1' }));
  const swaps = { swap } as unknown as import('./torrent-swap.service.js').TorrentSwapService;

  const service = new TorrentWatchdogService(queue, port, swaps, options.config ?? config());
  return { service, rows: stateRows, probe, swap, updateHealth, transition, countSwaps, list };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TorrentWatchdogService.runOnce', () => {
  it('does nothing at all when TORRENT_WATCHDOG=0', async () => {
    const harness = build([row()], { config: config({ torrentWatchdog: false }) });

    await harness.service.runOnce(NOW);

    expect(harness.list).not.toHaveBeenCalled();
    expect(harness.probe).not.toHaveBeenCalled();
  });

  it('never probes a row younger than the minimum age', async () => {
    const harness = build([row({ createdAt: '2026-11-06T10:09:30.000Z' })], {
      healths: health(),
    });

    await harness.service.runOnce(NOW);

    expect(harness.probe).not.toHaveBeenCalled();
    expect(harness.updateHealth).not.toHaveBeenCalled();
  });

  it('probes an old downloaded row and resets a previous strike on a healthy verdict', async () => {
    const harness = build([row({ state: 'downloading', strikes: 1 })], {
      healths: health({ verdict: 'healthy', peersConnected: 4, rateDownload: 1000 }),
    });

    await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledWith({ infoHash: HASH, downloadId: 'queue-1' });
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'healthy', strikes: 0 }),
    );
    expect(harness.swap).not.toHaveBeenCalled();
  });

  it('accrues a strike on the first bad verdict without swapping', async () => {
    const harness = build([row({ strikes: 0 })], { healths: health() });

    await harness.service.runOnce(NOW);

    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'no_peers', strikes: 1 }),
    );
    expect(harness.swap).not.toHaveBeenCalled();
  });

  it('swaps exactly at the threshold, with the updated row', async () => {
    const harness = build([row({ strikes: 1, chainId: 'root' })], { healths: health() });

    await harness.service.runOnce(NOW);

    expect(harness.swap).toHaveBeenCalledTimes(1);
    const [item, answer] = harness.swap.mock.calls[0] as [QueueItem, TorrentHealth];
    expect(item.strikes).toBe(2);
    expect(item.chainId).toBe('root');
    expect(answer.verdict).toBe('no_peers');
  });

  it('fails the row with no_healthy_peers when the chain exhausted its swaps', async () => {
    const harness = build([row({ strikes: 1 })], { healths: health() });
    harness.countSwaps.mockResolvedValue(2);

    await harness.service.runOnce(NOW);

    expect(harness.swap).not.toHaveBeenCalled();
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'failed', {
      lastError: NO_HEALTHY_PEERS,
    });
  });

  it('leaves the strikes untouched when the probe answers nothing', async () => {
    const harness = build([row({ strikes: 1 })], { healths: null });

    await harness.service.runOnce(NOW);

    expect(harness.updateHealth).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.swap).not.toHaveBeenCalled();
  });

  it('leaves the strikes untouched when the probe throws', async () => {
    const harness = build([row({ strikes: 1 })], { healths: health() });
    harness.probe.mockRejectedValue(new Error('hub down'));

    await harness.service.runOnce(NOW);

    expect(harness.updateHealth).not.toHaveBeenCalled();
    expect(harness.swap).not.toHaveBeenCalled();
  });

  it('never probes swapped or failed rows again', async () => {
    const harness = build(
      [
        row({ id: 'live', state: 'published' }),
        row({ id: 'swapped', state: 'swapped' }),
        row({ id: 'failed', state: 'failed' }),
      ],
      { healths: health({ verdict: 'healthy' }) },
    );

    await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledTimes(1);
    expect(harness.probe).toHaveBeenCalledWith({ infoHash: HASH, downloadId: 'live' });
  });

  it('does not let one broken row abort the rest of the pass', async () => {
    const harness = build([row({ id: 'bad' }), row({ id: 'good' })], { healths: health() });
    harness.probe.mockImplementationOnce(async () => {
      throw new Error('container died');
    });

    await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledTimes(2);
    expect(harness.updateHealth).toHaveBeenCalledTimes(1);
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'good',
      expect.objectContaining({ strikes: 1 }),
    );
  });
});

describe('TorrentWatchdogService interval', () => {
  it('starts an unref-ed interval and clears it on destroy', () => {
    const timer = { unref: vi.fn() } as unknown as NodeJS.Timeout;
    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockReturnValue(timer);
    const clearIntervalSpy = vi.spyOn(global, 'clearInterval').mockImplementation(() => undefined);
    const harness = build([]);

    harness.service.onModuleInit();
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000);
    expect(timer.unref).toHaveBeenCalledTimes(1);

    harness.service.onModuleDestroy();
    expect(clearIntervalSpy).toHaveBeenCalledWith(timer);

    harness.service.onModuleDestroy();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('runs one pass at a time and never rejects', async () => {
    let release: (value: QueueItem[]) => void = () => undefined;
    const pending = new Promise<QueueItem[]>((resolve) => {
      release = resolve;
    });
    const harness = build([]);
    harness.list.mockReturnValueOnce(pending);

    const first = harness.service.tick();
    const second = harness.service.tick();
    await second;

    expect(harness.list).toHaveBeenCalledTimes(2);
    release([]);
    await expect(first).resolves.toBeUndefined();
  });

  it('swallows a database failure instead of killing the interval', async () => {
    const harness = build([]);
    harness.list.mockRejectedValue(new Error('database is locked'));

    await expect(harness.service.tick()).resolves.toBeUndefined();
  });
});
