import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueHealthUpdate, QueueItem } from '../db/types.js';
import { IMPORT_ERRORS, ImportFailure } from '../importer/importer.errors.js';
import type { DownloadCompletedPayload, ImporterPort } from './importer.port.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import { QueueEventService } from './queue.events.js';
import { TORRENT_MISSING } from './queue.reconcile.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import { NO_HEALTHY_PEERS, TorrentSwapService } from './torrent-swap.service.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import { QueueCoverageService } from './coverage.service.js';
import { JUDGEMENT_TALLY, TorrentWatchdogService } from './torrent-watchdog.service.js';

/**
 * T28.3 — the watchdog's behaviour: no probe while a row is young, a broken probe never touches the
 * strikes, bad verdicts accrue and reset, the swap happens exactly at the threshold, the chain cap
 * fails the row instead, and neither an individual row nor a whole run can throw out of the pass.
 *
 * T28.5 — the clock it is delivered by: the boot decides the activity's state from the database, a
 * pass pauses the activity when nothing is in flight, and a pass that threw never pauses it.
 *
 * T39 — a `stopped` torrent is judged by its percentage: incomplete accuses (the transfer is dead
 * and the client will never download it), complete is health. The old rule read `stopped` as good
 * and zeroed the strikes forever, which is how a row stayed `published` for eight days.
 *
 * S56 — peer-aware swaps: a stalled download (rate 0, idle past the threshold) accrues strikes
 * even when the probe word is `healthy`; when the swap service keeps the current torrent (no
 * candidate), strikes restart so the row is simply probed again next cycle — never failed. The
 * chain cap remains the only health failure, and only on a bad verdict.
 */

const NOW = new Date('2026-11-06T10:10:00.000Z');
const CREATED = '2026-11-06T09:00:00.000Z';
const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const OTHER = '89abcdef0123456789abcdef0123456789abcdef';

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({
    torrentWatchdog: true,
    torrentWatchdogMinAgeSeconds: 180,
    torrentWatchdogStrikes: 2,
    torrentWatchdogMaxSwaps: 2,
    torrentWatchdogProbeTimeoutMs: 20_000,
    torrentReconcileMinAgeSeconds: 180,
    downloadsPath: '/downloads/anime',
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

/** The live EP 11 case: the torrent finished before the watch, so the hook never fires again. */
const complete = (overrides: Partial<TorrentHealth> = {}): TorrentHealth =>
  health({
    verdict: 'complete',
    found: true,
    percent: 100,
    status: 6,
    statusName: 'seeding',
    rateDownload: 0,
    idleSeconds: 640,
    trackers: [],
    reason: 'download complete, seeding',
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
  queuePriority: 0,
  jumpedAt: null,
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
  queue: QueueRepository;
  probe: ReturnType<typeof vi.fn>;
  swap: ReturnType<typeof vi.fn>;
  updateHealth: ReturnType<typeof vi.fn>;
  transition: ReturnType<typeof vi.fn>;
  countSwaps: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
  wake: ReturnType<typeof vi.fn>;
  sleep: ReturnType<typeof vi.fn>;
  events: QueueEventService;
  importer: { import: ReturnType<typeof vi.fn> };
  publish: ReturnType<typeof vi.fn>;
  transmission: {
    listTorrentHashes: ReturnType<typeof vi.fn>;
    listFiles: ReturnType<typeof vi.fn>;
    removeTorrent: ReturnType<typeof vi.fn>;
  };
  coverage: { checkRow: ReturnType<typeof vi.fn> };
}

const build = (
  rows: QueueItem[],
  options: { config?: AppConfig; healths?: unknown; swapKept?: boolean } = {},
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
  const findById = vi.fn(async (id: string) => stateRows.find((item) => item.id === id) ?? null);

  const queue = {
    list,
    updateHealth,
    transition,
    countSwapsInChain: countSwaps,
    // `QueueEventService.complete()` resolves a synthesized payload by `download_id`.
    findById,
    // T-orphan: the reconcile reads the audit trail to date the row's current state.
    listTransitionsFor: async (ids: string[]) =>
      new Map(
        ids.map((id) => [id, [{ from: 'queued', to: 'published', eventId: null, at: CREATED }]]),
      ),
  } as unknown as QueueRepository;

  const answer = options.healths as TorrentHealth | null | undefined;
  // The batch answers the same verdict for every requested hash, which is what the per-row tests
  // need; a test that wants a partial batch replaces the mock itself.
  const probe = vi.fn(async (hashes: readonly string[]) => {
    if (answer === null || answer === undefined) return null;
    return {
      checkedAt: NOW.toISOString(),
      byHash: new Map(hashes.map((hash) => [hash, answer])),
    };
  });
  const swap = vi.fn(async (_item, _health) => {
    return options.swapKept ? null : { id: 'swap-1' };
  });
  const swaps = { swap } as unknown as TorrentSwapService;

  const wake = vi.fn(async () => undefined);
  const sleep = vi.fn(async () => undefined);
  const clock = { wake, sleep } as unknown as TorrentWatchdogClock;

  const coverage = {
    checkRow: vi.fn().mockResolvedValue({ status: 'ok' }),
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    removedForCoverage: new Map(),
    queue: {},
    transmission: {},
    swap: {},
  } as any; // eslint-disable-line @typescript-eslint/no-explicit-any

  const importer = {
    import: vi.fn(async (_item: QueueItem, _payload: DownloadCompletedPayload) => ({
      imported: true,
      files: [] as string[],
    })),
  };
  const events = new QueueEventService({
    queue,
    importer: importer as unknown as ImporterPort,
    config: {} as AppConfig,
  });
  const publish = vi.fn(async () => ({ eventId: null }));

  const service = new TorrentWatchdogService(
    queue,
    { probe } as unknown as TorrentHealthPort,
    swaps,
    clock,
    options.config ?? config(),
    coverage,
  );
  // T-orphan: the reconcile asks the client which torrents it holds. Here the client holds every
  // row this spec lists, so no case below is about a missing torrent by accident. The events seam
  // is property-injected on the real class, exactly like the client.
  const transmission = {
    listTorrentHashes: vi.fn(async () =>
      stateRows.map((item) => item.infoHash).filter((hash) => hash !== null),
    ),
    // The done hook reports dir/name; the watchdog has to reconstruct them from the client.
    listFiles: vi.fn(async (_hash: string) => [
      {
        name: '[Judas] Pack/[Judas] Yanisuu - S01E11v2.mkv',
        size: 1_000_000,
        bytesCompleted: 1_000_000,
        wanted: true,
        index: 0,
      },
    ]),
    removeTorrent: vi.fn(async () => undefined),
  };
  Object.assign(service, { transmission, events });
  return {
    service,
    rows: stateRows,
    queue,
    probe,
    swap,
    updateHealth,
    transition,
    countSwaps,
    list,
    wake,
    sleep,
    events,
    importer,
    publish,
    transmission,
    coverage,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TorrentWatchdogService.runOnce', () => {
  it('does nothing at all when TORRENT_WATCHDOG=0', async () => {
    const harness = build([row()], { config: config({ torrentWatchdog: false }) });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.list).not.toHaveBeenCalled();
    expect(harness.probe).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 0, probed: 0 });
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

    const tick = await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledWith([HASH]);
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'healthy', strikes: 0 }),
    );
    expect(harness.swap).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ inFlight: 1, probed: 1, swaps: 0 });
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

  // T39: a paused torrent was read as healthy forever, so a dead transfer stayed `published`.
  const stopped = (overrides: Partial<TorrentHealth> = {}): TorrentHealth =>
    health({
      verdict: 'stopped',
      found: true,
      peersConnected: 0,
      status: 0,
      statusName: 'stopped',
      percent: 0,
      rateDownload: 0,
      idleSeconds: 695_038,
      trackers: [],
      reason: 'status stopped, not downloading',
      ...overrides,
    });

  it('accuses a stopped torrent with percent 0 and increments the strike (T39)', async () => {
    const harness = build([row({ strikes: 0 })], { healths: stopped() });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'stopped', strikes: 1 }),
    );
    expect(harness.swap).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ probed: 1, swaps: 0 });
  });

  it('does not accuse a stopped torrent whose download completed — and imports it (T39)', async () => {
    const harness = build([row({ strikes: 1 })], { healths: stopped({ percent: 100 }) });

    await harness.service.runOnce(NOW);

    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'stopped', strikes: 0 }),
    );
    expect(harness.importer.import).toHaveBeenCalledTimes(1);
    expect(harness.rows[0]).toMatchObject({ state: 'imported', strikes: 0 });
    expect(harness.swap).not.toHaveBeenCalled();
  });

  it('keeps accusing no_peers, idle and missing (T39)', async () => {
    for (const verdict of ['no_peers', 'idle', 'missing'] as const) {
      const harness = build([row({ strikes: 0 })], { healths: health({ verdict }) });

      await harness.service.runOnce(NOW);

      expect(harness.updateHealth).toHaveBeenCalledWith(
        'queue-1',
        expect.objectContaining({ verdict, strikes: 1 }),
      );
      expect(harness.swap).not.toHaveBeenCalled();
    }
  });

  it('accuses a stopped torrent at the threshold and swaps it (T39)', async () => {
    const harness = build([row({ strikes: 1, chainId: 'root' })], { healths: stopped() });

    await harness.service.runOnce(NOW);

    expect(harness.swap).toHaveBeenCalledTimes(1);
    const [item, answer] = harness.swap.mock.calls[0] as [QueueItem, TorrentHealth];
    expect(item.strikes).toBe(2);
    expect(answer.verdict).toBe('stopped');
  });

  it('fails a stopped transfer with no_healthy_peers when the chain is exhausted (T39)', async () => {
    const harness = build([row({ strikes: 1 })], { healths: stopped() });
    harness.countSwaps.mockResolvedValue(2);

    const tick = await harness.service.runOnce(NOW);

    expect(harness.swap).not.toHaveBeenCalled();
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'failed', {
      lastError: NO_HEALTHY_PEERS,
    });
    expect(tick).toMatchObject({ probed: 1, swaps: 1 });
  });

  it('swaps exactly at the threshold, with the updated row', async () => {
    const harness = build([row({ strikes: 1, chainId: 'root' })], { healths: health() });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.swap).toHaveBeenCalledTimes(1);
    const [item, answer] = harness.swap.mock.calls[0] as [QueueItem, TorrentHealth];
    expect(item.strikes).toBe(2);
    expect(item.chainId).toBe('root');
    expect(answer.verdict).toBe('no_peers');
    expect(tick).toMatchObject({ probed: 1, swaps: 1 });
  });

  it('fails the row with no_healthy_peers when the chain exhausted its swaps', async () => {
    const harness = build([row({ strikes: 1 })], { healths: health() });
    harness.countSwaps.mockResolvedValue(2);

    const tick = await harness.service.runOnce(NOW);

    expect(harness.swap).not.toHaveBeenCalled();
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'failed', {
      lastError: NO_HEALTHY_PEERS,
    });
    expect(tick).toMatchObject({ probed: 1, swaps: 1 });
  });

  it('keeps probing without failing when the swap keeps the current torrent (S56)', async () => {
    const harness = build([row({ strikes: 1, chainId: 'root' })], {
      healths: health(),
      swapKept: true,
    });

    const tick = await harness.service.runOnce(NOW);

    const [itemAtSwap] = harness.swap.mock.calls[0] as [QueueItem, TorrentHealth];
    expect(itemAtSwap.strikes).toBe(2);
    // DL-13: o progresso observado emite downloading uma vez antes do swap.
    expect(harness.transition).toHaveBeenCalledTimes(1);
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'downloading', {});
    expect(harness.rows[0]).toMatchObject({ state: 'downloading', strikes: 0 });
    expect(harness.updateHealth).toHaveBeenLastCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'no_peers', strikes: 0 }),
    );
    expect(tick).toMatchObject({ probed: 1, swaps: 0 });
  });

  it('emits downloading once when progress is observed on a published row (DL-13)', async () => {
    const harness = build([row()], {
      healths: health({
        verdict: 'healthy',
        peersConnected: 2,
        percent: 10,
        rateDownload: 5000,
        idleSeconds: 0,
      }),
    });

    await harness.service.runOnce(NOW);
    expect(harness.transition).toHaveBeenCalledTimes(1);
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'downloading', {});
    expect(harness.rows[0]).toMatchObject({ state: 'downloading' });

    await harness.service.runOnce(NOW);
    expect(harness.transition).toHaveBeenCalledTimes(1);
  });

  it('does not emit downloading without observed progress', async () => {
    const harness = build([row()], {
      healths: health({
        verdict: 'healthy',
        peersConnected: 2,
        percent: 0,
        rateDownload: 0,
        idleSeconds: 0,
      }),
    });

    await harness.service.runOnce(NOW);

    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.rows[0]).toMatchObject({ state: 'published' });
  });

  it('accuses a stalled download the probe still calls healthy, and swaps at the threshold (S56)', async () => {
    const stalled = health({
      verdict: 'healthy',
      peersConnected: 3,
      rateDownload: 0,
      idleSeconds: 600,
      percent: 10,
    });

    const accruing = build([row({ strikes: 0 })], { healths: stalled });
    await accruing.service.runOnce(NOW);
    expect(accruing.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'healthy', strikes: 1 }),
    );
    expect(accruing.swap).not.toHaveBeenCalled();

    const swapping = build([row({ strikes: 1, chainId: 'root' })], { healths: stalled });
    await swapping.service.runOnce(NOW);
    expect(swapping.swap).toHaveBeenCalledTimes(1);
  });

  it('never fails a healthy verdict, even with the swap cap reached (S56 teto)', async () => {
    const harness = build([row({ strikes: 1 })], {
      healths: health({
        verdict: 'healthy',
        peersConnected: 4,
        rateDownload: 1_000,
        idleSeconds: 0,
      }),
    });
    harness.countSwaps.mockResolvedValue(2);

    await harness.service.runOnce(NOW);

    expect(harness.swap).not.toHaveBeenCalled();
    // DL-13: progresso observado emite downloading uma vez (sem swap/fail).
    expect(harness.transition).toHaveBeenCalledTimes(1);
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'downloading', {});
    expect(harness.rows[0]).toMatchObject({ state: 'downloading', strikes: 0 });
  });

  it('leaves the strikes untouched when the probe answers nothing', async () => {
    const harness = build([row({ strikes: 1 })], { healths: null });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.updateHealth).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.swap).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ inFlight: 1, probed: 0 });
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
    expect(harness.probe).toHaveBeenCalledWith([HASH]);
  });

  it('probes the whole pass in one batch and judges every row from it', async () => {
    const harness = build([row({ id: 'a' }), row({ id: 'b', infoHash: OTHER })], {
      healths: health(),
    });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledTimes(1);
    expect(harness.probe).toHaveBeenCalledWith([HASH, OTHER]);
    expect(harness.updateHealth).toHaveBeenCalledTimes(2);
    expect(tick).toMatchObject({ inFlight: 2, probed: 2 });
  });

  it('asks for each hash once when two rows share it', async () => {
    const harness = build([row({ id: 'a' }), row({ id: 'b' })], { healths: health() });

    await harness.service.runOnce(NOW);

    expect(harness.probe).toHaveBeenCalledWith([HASH]);
  });

  it('keeps the strikes of a row the batch answered nothing about', async () => {
    const harness = build(
      [row({ id: 'answered' }), row({ id: 'skipped', infoHash: OTHER, strikes: 1 })],
      { healths: health() },
    );
    harness.probe.mockResolvedValue({
      checkedAt: NOW.toISOString(),
      byHash: new Map([[HASH, health()]]),
    });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.updateHealth).toHaveBeenCalledTimes(1);
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'answered',
      expect.objectContaining({ strikes: 1 }),
    );
    expect(tick).toMatchObject({ inFlight: 2, probed: 1 });
  });

  it('does not let one broken row abort the rest of the pass', async () => {
    const harness = build([row({ id: 'bad' }), row({ id: 'good' })], { healths: health() });
    harness.updateHealth.mockImplementationOnce(async () => {
      throw new Error('database is locked');
    });

    await harness.service.runOnce(NOW);

    expect(harness.updateHealth).toHaveBeenCalledTimes(2);
    expect(harness.updateHealth).toHaveBeenLastCalledWith(
      'good',
      expect.objectContaining({ strikes: 1 }),
    );
  });

  it('never judges a row the user paused, and never keeps the clock awake for it (T43)', async () => {
    /*
     * The measured case: a paused row older than `strikes × 60 s`. Before T43 the probe read the
     * stopped torrent as bad, added a strike per minute and swapped or failed the row — the pause
     * would have lasted two minutes.
     */
    const pausedAt = '2026-11-06T09:30:00.000Z';
    const harness = build([row({ state: 'published', strikes: 0, pausedAt })], {
      healths: health(),
    });

    const tick = await harness.service.runOnce(NOW);

    expect(harness.probe).not.toHaveBeenCalled();
    expect(harness.updateHealth).not.toHaveBeenCalled();
    expect(harness.transition).not.toHaveBeenCalled();
    expect(harness.swap).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 0, probed: 0, swaps: 0 });
    // The row itself did not move: still `published`, still zero strikes.
    expect(harness.rows[0]).toMatchObject({ state: 'published', strikes: 0, pausedAt });
  });

  it('judges the other rows of the pass while one is paused (T43)', async () => {
    const harness = build(
      [
        row({ id: 'paused', pausedAt: '2026-11-06T09:30:00.000Z' }),
        row({ id: 'live', infoHash: OTHER }),
      ],
      { healths: health() },
    );

    const tick = await harness.service.runOnce(NOW);

    // Only the running torrent is probed: the paused one is not even named in the batch.
    expect(harness.probe).toHaveBeenCalledWith([OTHER]);
    expect(harness.updateHealth).toHaveBeenCalledTimes(1);
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'live',
      expect.objectContaining({ strikes: 1 }),
    );
    expect(tick).toMatchObject({ inFlight: 1, probed: 1 });
  });

  it('pauses the hub activity when every in-flight row is paused (T43)', async () => {
    const harness = build([row({ state: 'downloading', pausedAt: '2026-11-06T09:30:00.000Z' })]);

    await harness.service.reconcile();
    const tick = await harness.service.tick();

    expect(harness.wake).not.toHaveBeenCalled();
    expect(harness.sleep).toHaveBeenCalledTimes(2);
    expect(tick).toMatchObject({ inFlight: 0, probed: 0 });
  });
});

describe('TorrentWatchdogService.runOnce — a torrent already complete (S11)', () => {
  it('imports a published row whose torrent already completed, without a strike, swap or republication', async () => {
    const harness = build([row()], { healths: complete() });
    const completeSpy = vi.spyOn(harness.events, 'complete');
    let during: { state: QueueItem['state']; strikes: number | null } | null = null;
    harness.importer.import.mockImplementationOnce(async (item: QueueItem) => {
      during = { state: item.state, strikes: item.strikes ?? null };
      return { imported: true, files: [] };
    });

    // ANTES: the only observable is the stuck `published` row; nothing has been imported.
    expect(harness.rows[0]).toMatchObject({ state: 'published', strikes: 0 });
    expect(completeSpy).not.toHaveBeenCalled();
    expect(harness.importer.import).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();

    const tick = await harness.service.runOnce(NOW);
    // The completion is claimed synchronously and imported in the background; drain it.
    await harness.events.whenIdle();

    // DURANTE: the importer received the row after `published → importing`.
    expect(during).toEqual({ state: 'importing', strikes: 0 });
    // DEPOIS: one import through the idempotent domain seam, no hub event, no strike, no swap.
    expect(harness.transmission.listFiles).toHaveBeenCalledWith(HASH);
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(completeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        download_id: 'queue-1',
        hash: HASH,
        name: '[Judas] Pack',
        dir: '/downloads/anime',
      }),
    );
    expect(harness.importer.import).toHaveBeenCalledTimes(1);
    expect(harness.rows[0]).toMatchObject({ state: 'imported', strikes: 0, lastError: null });
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'importing', { lastError: null });
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'imported', { lastError: null });
    expect(harness.updateHealth).toHaveBeenCalledWith(
      'queue-1',
      expect.objectContaining({ verdict: 'complete', strikes: 0 }),
    );
    expect(harness.swap).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 1, probed: 1, swaps: 0 });
  });

  it('does not import again when a second delivery finds the row already imported', async () => {
    const harness = build([row()], { healths: complete() });

    await harness.service.runOnce(NOW);
    await harness.events.whenIdle();
    expect(harness.importer.import).toHaveBeenCalledTimes(1);

    const again = await harness.events.complete({ download_id: 'queue-1', hash: HASH });
    const tick = await harness.service.runOnce(NOW);

    expect(again).toEqual({ ok: true, imported: true, reason: 'already_imported' });
    expect(harness.importer.import).toHaveBeenCalledTimes(1);
    expect(harness.rows[0]).toMatchObject({ state: 'imported', strikes: 0 });
    expect(harness.probe).toHaveBeenCalledTimes(1);
    expect(harness.publish).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 0, probed: 0 });
  });

  it('defers a completion whose files are not on disk yet instead of failing the row', async () => {
    const harness = build([row({ state: 'downloading' })]);
    harness.importer.import.mockRejectedValueOnce(
      new ImportFailure(IMPORT_ERRORS.downloadDirMissing),
    );

    // ANTES: downloading, nothing imported, no error recorded.
    expect(harness.rows[0]).toMatchObject({ state: 'downloading', lastError: null });

    const outcome = await harness.events.complete({ download_id: 'queue-1', hash: HASH });
    // The claim answers `accepted`; the deferral is DEPOIS, once the background import settles.
    await harness.events.whenIdle();

    // DEPOIS: still downloading (the watchdog/recovery completes it when the files land),
    // the transient reason stays visible, and the row is NOT failed.
    expect(outcome).toEqual({ ok: true, imported: false, reason: 'accepted' });
    expect(harness.rows[0]).toMatchObject({ state: 'downloading' });
    expect(harness.rows[0]?.state).not.toBe('failed');
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'importing', { lastError: null });
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'downloading', {
      lastError: 'download_dir_missing',
    });
    expect(harness.transition).not.toHaveBeenCalledWith('queue-1', 'failed', expect.anything());
  });

  it('leaves name absent when the client holds no files, keeping the release fallback', async () => {
    const harness = build([row()], { healths: complete() });
    harness.transmission.listFiles.mockResolvedValue([]);
    const completeSpy = vi.spyOn(harness.events, 'complete');

    await harness.service.runOnce(NOW);
    await harness.events.whenIdle();

    expect(completeSpy).toHaveBeenCalledTimes(1);
    const payload = completeSpy.mock.calls[0]?.[0];
    expect(payload).toMatchObject({ download_id: 'queue-1', hash: HASH, dir: '/downloads/anime' });
    expect(payload?.name).toBeUndefined();
    expect(harness.importer.import).toHaveBeenCalledTimes(1);
    expect(harness.publish).not.toHaveBeenCalled();
  });

  it('fails a missing hash with torrent_missing, without importing, deleting or striking', async () => {
    const harness = build([row({ strikes: 1 })], { healths: complete() });
    harness.transmission.listTorrentHashes.mockResolvedValue([]);

    // ANTES: a published row with one old strike and a torrent the client does not hold.
    expect(harness.rows[0]).toMatchObject({ state: 'published', strikes: 1 });

    const tick = await harness.service.runOnce(NOW);

    // DEPOIS: failed for the honest reason; no import, no strike, no delete, no event.
    expect(harness.rows[0]).toMatchObject({ state: 'failed', strikes: 1 });
    expect(harness.transition).toHaveBeenCalledWith('queue-1', 'failed', {
      lastError: TORRENT_MISSING,
    });
    expect(harness.transition).not.toHaveBeenCalledWith('queue-1', 'importing', expect.anything());
    expect(harness.probe).not.toHaveBeenCalled();
    expect(harness.transmission.listFiles).not.toHaveBeenCalled();
    expect(harness.importer.import).not.toHaveBeenCalled();
    expect(harness.swap).not.toHaveBeenCalled();
    expect(harness.transmission.removeTorrent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
    expect(tick).toMatchObject({ ok: true, inFlight: 0, probed: 0, swaps: 0 });
  });
});

describe('TorrentWatchdogService clock (T28.5)', () => {
  it('wakes the hub activity on boot when the queue has a row in flight', async () => {
    const harness = build([row({ state: 'queued' })]);

    await harness.service.reconcile();

    expect(harness.wake).toHaveBeenCalledTimes(1);
    expect(harness.sleep).not.toHaveBeenCalled();
  });

  it('ignores a row with no infohash: it can never be probed', async () => {
    const harness = build([row({ state: 'downloading', infoHash: null })]);

    await harness.service.reconcile();
    const tick = await harness.service.tick();

    expect(harness.wake).not.toHaveBeenCalled();
    expect(harness.sleep).toHaveBeenCalledTimes(2);
    expect(tick.inFlight).toBe(0);
  });

  it('pauses the hub activity on boot when nothing is in flight', async () => {
    const harness = build([row({ state: 'imported' })]);

    await harness.service.reconcile();

    expect(harness.sleep).toHaveBeenCalledTimes(1);
    expect(harness.wake).not.toHaveBeenCalled();
  });

  it('pauses and never wakes when TORRENT_WATCHDOG=0', async () => {
    const harness = build([row()], { config: config({ torrentWatchdog: false }) });

    await harness.service.reconcile();

    expect(harness.sleep).toHaveBeenCalledTimes(1);
    expect(harness.wake).not.toHaveBeenCalled();
  });

  it('does not throw out of the boot when the database is unavailable', async () => {
    const harness = build([]);
    harness.list.mockRejectedValue(new Error('database is locked'));

    await expect(harness.service.reconcile()).resolves.toBeUndefined();
    expect(harness.sleep).not.toHaveBeenCalled();
  });

  it('pauses the activity after a pass that found nothing in flight', async () => {
    const harness = build([row({ state: 'imported' })]);

    const tick = await harness.service.tick();

    expect(tick).toMatchObject({ inFlight: 0, probed: 0 });
    expect(harness.sleep).toHaveBeenCalledTimes(1);
  });

  it('keeps the activity awake while a row is in flight', async () => {
    const harness = build([row({ createdAt: '2026-11-06T10:09:30.000Z' })]);

    await harness.service.tick();

    expect(harness.sleep).not.toHaveBeenCalled();
  });

  it('answers skipped instead of running a second overlapping pass', async () => {
    let release: (value: QueueItem[]) => void = () => undefined;
    const pending = new Promise<QueueItem[]>((resolve) => {
      release = resolve;
    });
    const harness = build([]);
    harness.list.mockReturnValueOnce(pending);

    const first = harness.service.tick();
    const second = await harness.service.tick();

    expect(second.skipped).toBe(true);
    release([]);
    await expect(first).resolves.toMatchObject({ skipped: false });
  });

  it('reports a failed pass and never pauses the clock because of it', async () => {
    const harness = build([]);
    harness.list.mockRejectedValue(new Error('database is locked'));

    const tick = await harness.service.tick();

    expect(tick.ok).toBe(false);
    expect(harness.sleep).not.toHaveBeenCalled();
  });
});

describe('JUDGEMENT_TALLY — the table the pass counts through', () => {
  it.each([
    { judgement: 'none', probed: 0, swaps: 0 },
    { judgement: 'probed', probed: 1, swaps: 0 },
    { judgement: 'swap', probed: 1, swaps: 1 },
    { judgement: 'fail', probed: 1, swaps: 1 },
  ] as const)('$judgement counts probed=$probed and swaps=$swaps', (row) => {
    expect(JUDGEMENT_TALLY[row.judgement]).toEqual({ probed: row.probed, swaps: row.swaps });
  });

  it('has a row for every judgement the pass can answer', () => {
    expect(Object.keys(JUDGEMENT_TALLY).sort()).toEqual(['fail', 'none', 'probed', 'swap']);
  });
});

describe('TorrentWatchdogService module wiring', () => {
  it('resolves completion through the injected QueueEventService and never republishes download.completed', async () => {
    const harness = build([row()], { healths: complete() });
    const moduleRef = await Test.createTestingModule({
      providers: [
        TorrentWatchdogService,
        { provide: QUEUE_REPOSITORY, useValue: harness.queue },
        { provide: TORRENT_HEALTH_PORT, useValue: { probe: harness.probe } },
        { provide: TorrentSwapService, useValue: { swap: harness.swap } },
        { provide: TorrentWatchdogClock, useValue: { wake: harness.wake, sleep: harness.sleep } },
        { provide: APP_CONFIG, useValue: config() },
        { provide: TRANSMISSION_PORT, useValue: harness.transmission },
        {
          provide: QueueCoverageService,
          useValue: { checkRow: vi.fn().mockResolvedValue({ status: 'ok' }) },
        },
        {
          provide: QueueEventService,
          useFactory: () =>
            new QueueEventService({
              queue: harness.queue,
              importer: harness.importer as unknown as ImporterPort,
              config: {} as AppConfig,
            }),
        },
        {
          provide: EVENT_PUBLISHER,
          useValue: { publish: harness.publish } as unknown as EventPublisherPort,
        },
      ],
    }).compile();
    const service = moduleRef.get(TorrentWatchdogService);

    // ANTES: a `published` row the client holds, whose torrent the probe says is complete.
    expect(harness.rows[0]).toMatchObject({ state: 'published', strikes: 0 });
    expect(harness.importer.import).not.toHaveBeenCalled();

    await service.runOnce(NOW);
    await moduleRef.get(QueueEventService).whenIdle();

    // DEPOIS: the DI graph actually called the domain seam; the hub saw no new event.
    expect(harness.importer.import).toHaveBeenCalledTimes(1);
    expect(harness.rows[0]).toMatchObject({ state: 'imported' });
    expect(harness.publish).not.toHaveBeenCalled();
    await moduleRef.close();
  });
});
