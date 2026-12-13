import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueHealthUpdate, QueueItem } from '../db/types.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import type { DownloadCompletedPayload, ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import type { QueueReadDeps } from './queue.ports.js';
import { QueueReadService } from './queue.reads.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * Spec 21 — the lost `download.completed`: the hook failed five times and became
 * `permanent_failure` while the hub watchdog was paused. Nothing in the read path noticed a torrent
 * that was already finished, so the row sat at `published` forever.
 *
 * The regression drives the *existing* queue read (`QueueReadService.list`) with the collaborators
 * the recovery needs injected as extra deps. It deliberately does not import the recovery module:
 * against the original code the collaborators are ignored and the assertions below fail on behaviour
 * (the row stays `published`, zero `complete()`, zero import), not on a missing symbol.
 */

const HASH = 'abcdef0123456789abcdef0123456789abcdef01';
const CREATED = '2026-12-09T04:00:00.000Z';
const NOW_MS = Date.parse('2026-12-09T05:00:00.000Z');

const config = { downloadsPath: '/downloads/anime' } as AppConfig;

const complete = (overrides: Partial<TorrentHealth> = {}): TorrentHealth => ({
  verdict: 'complete',
  found: true,
  peersConnected: 0,
  status: 6,
  statusName: 'seeding',
  percent: 100,
  rateDownload: 0,
  ageSeconds: 3600,
  idleSeconds: 600,
  trackers: [],
  reason: 'download complete, seeding',
  ...overrides,
});

const stopped = (percent: number): TorrentHealth =>
  complete({
    verdict: 'stopped',
    status: 0,
    statusName: 'stopped',
    percent,
    reason: 'status stopped, not downloading',
  });

const row = (overrides: Partial<QueueItem> = {}): QueueItem =>
  ({
    id: 'queue-1',
    seriesId: 1,
    releaseId: 5,
    season: 1,
    episodes: [3],
    magnet: null,
    torrentUrl: null,
    infoHash: HASH,
    state: 'published',
    attempts: 5,
    lastError: 'download.completed delivery permanently failed',
    queuePriority: 0,
    jumpedAt: null,
    chainId: null,
    swapIndex: 0,
    swapReason: null,
    healthVerdict: null,
    healthCheckedAt: null,
    healthDetails: null,
    strikes: 0,
    seriesTitle: 'Yagate Kimi ni Naru',
    release: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...overrides,
  }) as QueueItem;

interface Harness {
  readonly reads: QueueReadService;
  readonly events: QueueEventService;
  readonly rows: QueueItem[];
  readonly probe: ReturnType<typeof vi.fn>;
  readonly completeSpy: ReturnType<typeof vi.spyOn>;
  readonly importer: { import: ReturnType<typeof vi.fn> };
  readonly updateHealth: ReturnType<typeof vi.fn>;
  readonly transition: ReturnType<typeof vi.fn>;
  readonly listFiles: ReturnType<typeof vi.fn>;
  readonly publisher: { publish: ReturnType<typeof vi.fn> };
  readonly clock: { now: Date };
}

const build = (
  options: {
    rows?: QueueItem[];
    answer?: TorrentHealth | null;
    emptyBatch?: boolean;
  } = {},
): Harness => {
  const stateRows = options.rows ?? [row()];
  const listWithContext = vi.fn(async (filter: { state?: string } = {}) =>
    stateRows.filter((item) => filter.state === undefined || item.state === filter.state),
  );
  const updateHealth = vi.fn(async (id: string, update: QueueHealthUpdate) => {
    const index = stateRows.findIndex((item) => item.id === id);
    if (index === -1) return null;
    stateRows[index] = { ...(stateRows[index] as QueueItem), strikes: update.strikes };
    return stateRows[index];
  });
  const transition = vi.fn(async (id: string, state: QueueItem['state']) => {
    const index = stateRows.findIndex((item) => item.id === id);
    if (index === -1) return null;
    stateRows[index] = { ...(stateRows[index] as QueueItem), state };
    return stateRows[index];
  });
  const findById = vi.fn(async (id: string) => stateRows.find((item) => item.id === id) ?? null);
  const queue = {
    listWithContext,
    updateHealth,
    transition,
    findById,
    listTransitionsFor: vi.fn(async () => new Map()),
    listImportedFiles: vi.fn(async () => new Map()),
    findTranslations: vi.fn(async () => new Map()),
    findSwapSummaries: vi.fn(async () => new Map()),
  } as unknown as QueueRepository;

  const importer = {
    import: vi.fn(async (_item: QueueItem, _payload: DownloadCompletedPayload) => ({
      imported: true,
      files: [] as string[],
    })),
  };
  const events = new QueueEventService({
    queue,
    importer: importer as unknown as ImporterPort,
    config,
  });
  const completeSpy = vi.spyOn(events, 'complete');

  const probe = vi.fn(async (hashes: readonly string[]) => {
    if (options.answer === null || options.answer === undefined) return null;
    const byHash = options.emptyBatch
      ? new Map()
      : new Map(hashes.map((hash) => [hash, options.answer]));
    return { checkedAt: null, byHash };
  });
  const listFiles = vi.fn(async (_hash: string) => [
    {
      name: '[Judas] Pack/[Judas] Yanisuu - S01E01v2.mkv',
      size: 1_000_000,
      bytesCompleted: 1_000_000,
      wanted: true,
      index: 0,
    },
  ]);
  const publisher = { publish: vi.fn(async () => ({ eventId: null })) };
  const clock = { now: new Date(NOW_MS) };

  // The extra fields are inert on the original read side; the fixed side builds its one recovery
  // service from them. `publisher` is deliberately present to prove no hub event is republished.
  const deps = {
    queue,
    releases: {},
    series: {},
    recoveryDeps: {
      queue,
      health: { probe } as unknown as TorrentHealthPort,
      transmission: { listFiles } as unknown as TransmissionPort,
      events,
      config,
      now: () => clock.now,
      publisher,
    },
  } as unknown as QueueReadDeps;

  return {
    reads: new QueueReadService(deps),
    events,
    rows: stateRows,
    probe,
    completeSpy,
    importer,
    updateHealth,
    transition,
    listFiles,
    publisher,
    clock,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('queue completion recovery on a read (spec 21)', () => {
  it('recovers a finished torrent with the watchdog paused and no hook delivery', async () => {
    const h = build({ answer: complete() });

    // ANTES: the hook died, the watchdog never ticked, nothing has imported.
    expect(h.rows[0]).toMatchObject({ state: 'published', attempts: 5 });
    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.importer.import).not.toHaveBeenCalled();
    expect(h.transition).not.toHaveBeenCalled();

    // DURANTE: the importer observes the row already in `importing`.
    let during: string | null = null;
    h.importer.import.mockImplementation(async () => {
      during = h.rows[0]?.state ?? null;
      return { imported: true, files: [] };
    });

    await h.reads.list();
    // The read's completion is claimed synchronously and imported in the background; drain it.
    await h.events.whenIdle();

    expect(during).toBe('importing');
    expect(h.probe).toHaveBeenCalledWith([HASH]);
    expect(h.listFiles).toHaveBeenCalledWith(HASH);
    expect(h.completeSpy).toHaveBeenCalledTimes(1);
    expect(h.importer.import).toHaveBeenCalledTimes(1);

    // DEPOIS: imported exactly once, with the watchdog's payload and no health/strike/swap write.
    expect(h.rows[0]).toMatchObject({ state: 'imported' });
    expect(h.completeSpy).toHaveBeenCalledWith({
      download_id: 'queue-1',
      hash: HASH,
      name: '[Judas] Pack',
      dir: '/downloads/anime',
    });
    expect(h.transition.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      ['queue-1', 'importing'],
      ['queue-1', 'imported'],
    ]);
    expect(h.updateHealth).not.toHaveBeenCalled();
    expect(h.publisher.publish).not.toHaveBeenCalled();

    // A second read must neither probe again (throttle) nor import again.
    await h.reads.list();
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.completeSpy).toHaveBeenCalledTimes(1);
    expect(h.importer.import).toHaveBeenCalledTimes(1);
  });

  it('recovers a stopped torrent already at 100%', async () => {
    const h = build({ answer: stopped(100) });

    await h.reads.list();
    await h.events.whenIdle();

    expect(h.completeSpy).toHaveBeenCalledTimes(1);
    expect(h.rows[0]).toMatchObject({ state: 'imported' });
  });

  it.each([
    ['no_peers', complete({ verdict: 'no_peers', percent: 12, reason: '0 peers connected' })],
    ['stopped below 100%', stopped(50)],
  ])('leaves an unfinished torrent alone (%s)', async (_label, answer) => {
    const h = build({ answer });

    await h.reads.list();

    expect(h.rows[0]).toMatchObject({ state: 'published', strikes: 0 });
    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.importer.import).not.toHaveBeenCalled();
    expect(h.updateHealth).not.toHaveBeenCalled();
    expect(h.transition).not.toHaveBeenCalled();
  });

  it('never probes a queued row', async () => {
    const h = build({ rows: [row({ state: 'queued' })], answer: complete() });

    await h.reads.list();

    expect(h.probe).not.toHaveBeenCalled();
    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.rows[0]).toMatchObject({ state: 'queued' });
  });

  it('never probes a row the user paused', async () => {
    const h = build({ rows: [row({ pausedAt: '2026-12-09T04:30:00.000Z' })], answer: complete() });

    await h.reads.list();

    expect(h.probe).not.toHaveBeenCalled();
    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.rows[0]).toMatchObject({ state: 'published', pausedAt: '2026-12-09T04:30:00.000Z' });
  });

  it('does nothing when the probe answers nothing', async () => {
    const h = build({ answer: null });

    await h.reads.list();

    expect(h.rows[0]).toMatchObject({ state: 'published', strikes: 0 });
    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.importer.import).not.toHaveBeenCalled();
    expect(h.updateHealth).not.toHaveBeenCalled();
  });

  it('does nothing when the batch has no verdict for the hash', async () => {
    const h = build({ answer: complete(), emptyBatch: true });

    await h.reads.list();

    expect(h.completeSpy).not.toHaveBeenCalled();
    expect(h.rows[0]).toMatchObject({ state: 'published' });
  });

  it('throttles one probe per hash for 60 seconds', async () => {
    const h = build({ answer: complete({ verdict: 'no_peers', percent: 12 }) });

    await h.reads.list();
    await h.reads.list();
    expect(h.probe).toHaveBeenCalledTimes(1);

    h.clock.now = new Date(NOW_MS + 61_000);
    await h.reads.list();
    expect(h.probe).toHaveBeenCalledTimes(2);
  });
});
