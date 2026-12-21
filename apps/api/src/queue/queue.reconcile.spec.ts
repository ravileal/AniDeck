import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { OutboxRepository, QueueRepository } from '../db/ports.js';
import type { OutboxItem, QueueItem, QueueState, QueueTransition } from '../db/types.js';
import { RECONCILE_STATES, reconcileMissingTorrents, TORRENT_MISSING } from './queue.reconcile.js';
import { TransmissionUnavailableError } from './transmission.client.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * T-orphan — the row that lied: `published` for ever because the torrent was removed from the
 * client by something other than the tracker.
 *
 * The pass is judged on the four facts it must never invent:
 *
 * 1. a row the client does not list, past the grace window, fails with `torrent_missing`;
 * 2. a row still inside the window is not accused (the executor adds the torrent a moment later);
 * 3. a client that cannot answer is not a client holding nothing — nothing is written;
 * 4. a row that already settled (`failed`, `imported`, …), a paused row and a row without a
 *    usable infohash are never rewritten.
 *
 * `[]` from the client is a real answer and is the case that must fail the row; a list with other
 * torrents is the same verdict for this row.
 */

const NOW = new Date('2026-12-04T12:00:00.000Z');
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER = 'ffeeddccbbaa99887766554433221100ffeeddcc';
/** Ten minutes in `published`: well past the 180 s window. */
const PUBLISHED_LONG_AGO = '2026-12-04T11:50:00.000Z';
/** Thirty seconds in `published`: inside the window. */
const PUBLISHED_JUST_NOW = '2026-12-04T11:59:30.000Z';
const HOUR_AGO = '2026-12-04T11:00:00.000Z';

const config = (overrides: Partial<AppConfig> = {}): AppConfig =>
  ({ torrentReconcileMinAgeSeconds: 180, ...overrides }) as unknown as AppConfig;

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
  createdAt: HOUR_AGO,
  updatedAt: HOUR_AGO,
  ...overrides,
});

/** The transition row that puts a row in its current state, at `at`. */
const entered = (state: QueueState, at: string): QueueTransition => ({
  from: state === 'queued' ? null : 'queued',
  to: state,
  eventId: null,
  at,
});

interface Harness {
  rows: QueueItem[];
  transitions: { id: string; state: QueueState; lastError: string | null | undefined }[];
  held: ReturnType<typeof vi.fn>;
  removed: ReturnType<typeof vi.fn>;
  run: (
    overrides?: Partial<AppConfig>,
    now?: Date,
  ) => Promise<Awaited<ReturnType<typeof reconcileMissingTorrents>>>;
}

const build = (
  rows: QueueItem[],
  options: {
    held?: string[] | Error;
    /** The audit trail `listTransitionsFor` answers; defaults to the row's own state, long ago. */
    trail?: (item: QueueItem) => QueueTransition[];
    /** Simulates a row that moved between the list and the write. */
    current?: (item: QueueItem) => QueueItem | null;
    /** Spec 59: queue item ids whose outbox is still `pending`. */
    outboxPending?: readonly string[];
  } = {},
): Harness => {
  const stateRows = rows;
  const transitions: Harness['transitions'] = [];

  const held = vi.fn(async () => {
    if (options.held instanceof Error) throw options.held;
    return options.held ?? [];
  });
  const removed = vi.fn(async () => undefined);
  const transmission = {
    listTorrentHashes: held,
    removeTorrent: removed,
  } as unknown as TransmissionPort;

  const queue = {
    list: vi.fn(async (filter: { state?: QueueState } = {}) =>
      stateRows.filter((item) => filter.state === undefined || item.state === filter.state),
    ),
    listTransitionsFor: vi.fn(async (ids: string[]) => {
      const map = new Map<string, QueueTransition[]>();
      for (const item of stateRows) {
        if (!ids.includes(item.id)) continue;
        map.set(item.id, options.trail?.(item) ?? [entered(item.state, PUBLISHED_LONG_AGO)]);
      }
      return map;
    }),
    findById: vi.fn(async (id: string) => {
      const item = stateRows.find((candidate) => candidate.id === id) ?? null;
      return item === null ? null : (options.current?.(item) ?? item);
    }),
    transition: vi.fn(
      async (id: string, state: QueueState, extra?: { lastError?: string | null }) => {
        const index = stateRows.findIndex((item) => item.id === id);
        if (index === -1) return null;
        const next = {
          ...(stateRows[index] as QueueItem),
          state,
          lastError: extra?.lastError ?? null,
        };
        stateRows[index] = next;
        transitions.push({ id, state, lastError: extra?.lastError });
        return next;
      },
    ),
  } as unknown as QueueRepository;

  const outbox = {
    findByQueueItemId: vi.fn(async (queueItemId: string): Promise<OutboxItem | null> => {
      if (!(options.outboxPending ?? []).includes(queueItemId)) return null;
      return {
        id: `outbox-${queueItemId}`,
        queueItemId,
        topic: 'download.queued',
        idempotencyKey: queueItemId,
        payload: {},
        state: 'pending',
        origin: 'grab',
        attempts: 0,
        lastStatus: null,
        lastError: null,
        nextAttemptAt: PUBLISHED_JUST_NOW,
        hubEventId: null,
        createdAt: HOUR_AGO,
        updatedAt: HOUR_AGO,
        deliveredAt: null,
      };
    }),
  } as unknown as OutboxRepository;

  const run = (overrides: Partial<AppConfig> = {}, now: Date = NOW) =>
    reconcileMissingTorrents({ queue, transmission, config: config(overrides), outbox }, now);

  return { rows: stateRows, transitions, held, removed, run };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reconcileMissingTorrents — the orphan fails', () => {
  it('fails a published row the client does not list, and says why', async () => {
    const harness = build([row()], { held: [] });

    const report = await harness.run();

    expect(report).toEqual({ ok: true, checked: 1, failed: 1 });
    expect(harness.rows[0]?.state).toBe('failed');
    expect(harness.rows[0]?.lastError).toBe(TORRENT_MISSING);
    expect(harness.transitions).toEqual([
      { id: 'queue-1', state: 'failed', lastError: TORRENT_MISSING },
    ]);
  });

  it('answers `[]` as a client that holds nothing: the row fails', async () => {
    const harness = build([row({ state: 'queued' })], { held: [] });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('failed');
  });

  it('fails the row when the client lists other torrents but not this one', async () => {
    const harness = build([row()], { held: [OTHER] });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('failed');
  });

  it('leaves the row alone when the client lists its torrent', async () => {
    const harness = build([row()], { held: [OTHER, HASH.toUpperCase()] });

    const report = await harness.run();

    expect(report).toMatchObject({ ok: true, checked: 1, failed: 0 });
    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.transitions).toEqual([]);
  });

  it('never deletes anything: an orphan is a verdict, not a cleanup', async () => {
    const harness = build([row()], { held: [] });

    await harness.run();

    expect(harness.removed).not.toHaveBeenCalled();
  });
});

describe('reconcileMissingTorrents — the false positives it must not make', () => {
  it('never touches a row still inside the grace window', async () => {
    const harness = build([row()], {
      held: [],
      trail: () => [entered('published', PUBLISHED_JUST_NOW)],
    });

    const report = await harness.run();

    expect(report).toMatchObject({ ok: true, checked: 1, failed: 0 });
    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.transitions).toEqual([]);
  });

  it('measures the window from the moment the row was published, not from its creation', async () => {
    const harness = build([row({ updatedAt: NOW.toISOString() })], {
      held: [],
      trail: () => [entered('queued', HOUR_AGO), entered('published', PUBLISHED_JUST_NOW)],
    });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('published');
  });

  it('writes nothing when the client cannot answer', async () => {
    const harness = build([row()], {
      held: new TransmissionUnavailableError('transmission is unreachable: fetch failed'),
    });

    const report = await harness.run();

    expect(report).toEqual({ ok: false, checked: 1, failed: 0 });
    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.transitions).toEqual([]);
  });

  it('leaves a row that already settled in `failed` untouched', async () => {
    const harness = build([row({ state: 'failed', lastError: 'no_healthy_peers' })], { held: [] });

    await harness.run();

    expect(harness.rows[0]?.lastError).toBe('no_healthy_peers');
    expect(harness.transitions).toEqual([]);
  });

  it('leaves a `done` (imported) row untouched', async () => {
    const harness = build([row({ state: 'imported' })], { held: [] });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('imported');
    expect(harness.transitions).toEqual([]);
    expect(harness.held).not.toHaveBeenCalled();
  });

  it('leaves a paused row to the user who paused it', async () => {
    const harness = build([row({ pausedAt: '2026-12-04T11:55:00.000Z' })], { held: [] });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.transitions).toEqual([]);
  });

  it('leaves a row whose infohash is not a v1 hash alone', async () => {
    const harness = build([row({ infoHash: 'not-a-hash' })], { held: [] });

    await harness.run();

    expect(harness.rows[0]?.state).toBe('published');
    expect(harness.held).not.toHaveBeenCalled();
  });

  it('never fails a row whose durable download.queued outbox is still pending (spec 59)', async () => {
    const harness = build([row({ id: 'queue-pending' })], {
      held: [],
      outboxPending: ['queue-pending'],
    });

    const report = await harness.run();

    expect(report).toEqual({ ok: true, checked: 1, failed: 0 });
    expect(harness.rows[0]).toMatchObject({ state: 'published', lastError: null });
    expect(harness.transitions).toEqual([]);

    // Negative: the same row with no pending outbox is an orphan and fails as before.
    const orphan = build([row({ id: 'queue-no-outbox' })], { held: [] });
    const orphanReport = await orphan.run();
    expect(orphanReport).toEqual({ ok: true, checked: 1, failed: 1 });
    expect(orphan.rows[0]).toMatchObject({ state: 'failed', lastError: TORRENT_MISSING });
  });

  it('writes nothing for a row that changed state between the read and the write', async () => {
    const harness = build([row()], {
      held: [],
      current: () => row({ state: 'imported' }),
    });

    const report = await harness.run();

    expect(report).toMatchObject({ ok: true, failed: 0 });
    expect(harness.transitions).toEqual([]);
  });
});

describe('reconcileMissingTorrents — the pass itself', () => {
  it('reads only the two states the client is supposed to hold', async () => {
    expect(RECONCILE_STATES).toEqual(['queued', 'published']);
  });

  it('does nothing at all, and asks no client, with an empty queue', async () => {
    const harness = build([]);

    const report = await harness.run();

    expect(report).toEqual({ ok: true, checked: 0, failed: 0 });
    expect(harness.held).not.toHaveBeenCalled();
  });

  it('judges every candidate in one pass, and only the orphans fail', async () => {
    const harness = build([row(), row({ id: 'queue-2', infoHash: OTHER })], { held: [HASH] });

    const report = await harness.run();

    expect(report).toEqual({ ok: true, checked: 2, failed: 1 });
    expect(harness.transitions).toEqual([
      { id: 'queue-2', state: 'failed', lastError: TORRENT_MISSING },
    ]);
  });
});
