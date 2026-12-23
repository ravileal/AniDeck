import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem, QueueState, QueueTransition } from '../db/types.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TorrentWatchdogService } from './torrent-watchdog.service.js';
import { TransmissionUnavailableError } from './transmission.client.js';
import type { TransmissionPort } from './transmission.port.js';
import type { TorrentSwapService } from './torrent-swap.service.js';

/**
 * T-orphan, at the pass the hub delivers every 60 s.
 *
 * The unit spec proves the reconciliation's rules; this one proves the *hook*: the periodic pass is
 * what runs it, so no extra clock had to be introduced. The row below is the production symptom —
 * `published`, its torrent removed from the client by something other than the tracker — and the
 * expected end state is `failed` with `torrent_missing`, before the health probe gets a say.
 *
 * `torrent_missing` is spelled as a literal on purpose: this file has to compile against the code
 * that predates the fix, which is what the red half of the pair was run against.
 */

const NOW = new Date('2026-12-04T12:00:00.000Z');
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const LONG_AGO = '2026-12-04T11:50:00.000Z';
const JUST_NOW = '2026-12-04T11:59:30.000Z';

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({
    torrentWatchdog: true,
    torrentWatchdogMinAgeSeconds: 180,
    torrentWatchdogStrikes: 2,
    torrentWatchdogMaxSwaps: 2,
    torrentWatchdogProbeTimeoutMs: 20_000,
    torrentReconcileMinAgeSeconds: 180,
    ...overrides,
  }) as unknown as AppConfig;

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
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: LONG_AGO,
  updatedAt: LONG_AGO,
  ...overrides,
});

const entered = (state: QueueState, at: string): QueueTransition => ({
  from: 'queued',
  to: state,
  eventId: null,
  at,
});

const build = (rows: QueueItem[], options: { held?: string[] | Error; since?: string } = {}) => {
  const stateRows = rows;

  const transmission = {
    listTorrentHashes: vi.fn(async () => {
      if (options.held instanceof Error) throw options.held;
      return options.held ?? [];
    }),
    removeTorrent: vi.fn(async () => undefined),
  } as unknown as TransmissionPort;

  const queue = {
    list: vi.fn(async (filter: { state?: QueueState } = {}) =>
      stateRows.filter((item) => filter.state === undefined || item.state === filter.state),
    ),
    listTransitionsFor: vi.fn(async (ids: string[]) => {
      const map = new Map<string, QueueTransition[]>();
      for (const item of stateRows) {
        if (ids.includes(item.id))
          map.set(item.id, [entered(item.state, options.since ?? LONG_AGO)]);
      }
      return map;
    }),
    findById: vi.fn(async (id: string) => stateRows.find((item) => item.id === id) ?? null),
    updateHealth: vi.fn(async () => null),
    transition: vi.fn(
      async (id: string, state: QueueState, extra?: { lastError?: string | null }) => {
        const index = stateRows.findIndex((item) => item.id === id);
        if (index === -1) return null;
        stateRows[index] = {
          ...(stateRows[index] as QueueItem),
          state,
          lastError: extra?.lastError ?? null,
        };
        return stateRows[index];
      },
    ),
    countSwapsInChain: vi.fn(async () => 0),
  } as unknown as QueueRepository;

  const probe = vi.fn(async () => null);
  const health = { probe } as unknown as TorrentHealthPort;
  const swaps = { swap: vi.fn(async () => ({ id: 'swap-1' })) } as unknown as TorrentSwapService;
  const clock = { wake: vi.fn(async () => undefined), sleep: vi.fn(async () => undefined) };
  const coverage = {
    checkRow: vi.fn().mockResolvedValue({ status: 'ok' }),
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    removedForCoverage: new Map(),
    queue: {},
    transmission: {},
    swap: {},
  } as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const service = new TorrentWatchdogService(
    queue,
    health,
    swaps,
    clock as unknown as TorrentWatchdogClock,
    config(),
    coverage,
  );
  // The client is property-injected on the real class; a directly built instance gets it here.
  Object.assign(service, { transmission });

  return { service, rows: stateRows, probe, transmission };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TorrentWatchdogService.runOnce — the orphan row', () => {
  it('fails the published row whose torrent the client no longer holds', async () => {
    const harness = build([row()], { held: [] });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.rows[0]?.state).toBe('failed');
    expect(harness.rows[0]?.lastError).toBe('torrent_missing');
    // The row left the chain before the probe: nothing is left to strike or swap.
    expect(harness.probe).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 0, probed: 0, swaps: 0 });
    expect(harness.transmission.removeTorrent).not.toHaveBeenCalled();
  });

  it('keeps the row when the client holds it', async () => {
    const harness = build([row()], { held: [HASH] });

    await harness.service.runOnce(NOW);

    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.rows[0]?.lastError).toBeNull();
  });

  it('keeps a row still inside the grace window', async () => {
    const harness = build([row()], { held: [], since: JUST_NOW });

    await harness.service.runOnce(NOW);

    expect(harness.rows[0]?.state).toBe('published');
  });

  it('never fails a row on a client that could not answer', async () => {
    const harness = build([row()], {
      held: new TransmissionUnavailableError('transmission is unreachable: fetch failed'),
    });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.rows[0]?.state).toBe('published');
    expect(tick).toMatchObject({ ok: true, inFlight: 1 });
  });
});
