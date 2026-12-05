import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { PlayerPort } from '../player/player.port.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type {
  QueueItem,
  QueueState,
  QueueTransition,
  QueueTransitionOptions,
} from '../db/types.js';
import type { ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import type { QueueEventDeps, QueueLifecycleDeps } from './queue.ports.js';
import { QueueReadService } from './queue.reads.js';
import { PROGRESS_TICK_SLUG, QueueService } from './queue.service.js';
import { TransmissionUnavailableError } from './transmission.client.js';
import type { TransmissionPort } from './transmission.port.js';

/**
 * T25.1 — the two queue actions that never touch the state machine:
 *
 * - `POST /api/v1/queue/refresh` asks the hub to run `download-progress-tick` now, and a hub that
 *   refuses must surface as `502 hub_unavailable` instead of a fake success;
 * - `DELETE /api/v1/queue/:id/file` removes the torrent **and its payload** only for a finished,
 *   non-hardlinked row, and is idempotent once the payload is gone.
 */

const NOW = '2026-11-05T12:00:00.000Z';

/**
 * The three seams, built from one deps object the way `queueProviders` does in the module: the read
 * side gets the rows, the lifecycle gets the rows plus the clients and the hub, and the events get
 * the row and the importer.
 */
const serviceOf = (deps: QueueLifecycleDeps & QueueEventDeps): QueueService => {
  const reads = new QueueReadService(deps);
  return new QueueService(
    reads,
    new QueueLifecycleService(deps, (id) => reads.detail(id)),
    new QueueEventService(deps),
  );
};

const queueItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-1',
  seriesId: 1,
  releaseId: 5,
  season: 1,
  episodes: [3],
  magnet: null,
  torrentUrl: null,
  infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
  state: 'imported',
  attempts: 0,
  lastError: null,
  removedEpisodes: [],
  downloadRemovedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

interface Harness {
  service: QueueService;
  queue: {
    transition: ReturnType<typeof vi.fn>;
    markDownloadRemoved: ReturnType<typeof vi.fn>;
    markPaused: ReturnType<typeof vi.fn>;
    markJumped: ReturnType<typeof vi.fn>;
  };
  transmission: {
    listFiles: ReturnType<typeof vi.fn>;
    selectFiles: ReturnType<typeof vi.fn>;
    removeTorrent: ReturnType<typeof vi.fn>;
    stopTorrent: ReturnType<typeof vi.fn>;
    startTorrent: ReturnType<typeof vi.fn>;
    moveToTop: ReturnType<typeof vi.fn>;
  };
  player: { listTorrents: ReturnType<typeof vi.fn> };
  clock: { wake: ReturnType<typeof vi.fn>; sleep: ReturnType<typeof vi.fn> };
  marked: { id: string; at: string }[];
  paused: { id: string; at: string | null }[];
  jumped: { id: string; at: string }[];
}

const build = (
  item: QueueItem | null,
  importMode = 'copy',
  /** `null` = the stack has no player (the optional port is absent). */
  player: { listTorrents: ReturnType<typeof vi.fn> } | null = null,
): Harness => {
  let current = item;
  const transitions: QueueTransition[] = [];
  const transmission = {
    listFiles: vi.fn(async () => []),
    selectFiles: vi.fn(async () => undefined),
    removeTorrent: vi.fn(async () => undefined),
    stopTorrent: vi.fn(async () => undefined),
    startTorrent: vi.fn(async () => undefined),
    moveToTop: vi.fn(async () => true),
  };
  const marked: { id: string; at: string }[] = [];
  const paused: { id: string; at: string | null }[] = [];
  const jumped: { id: string; at: string }[] = [];
  const clock = { wake: vi.fn(async () => undefined), sleep: vi.fn(async () => undefined) };
  const queue = {
    findById: vi.fn(async (id: string) => (current !== null && current.id === id ? current : null)),
    findByIdWithTransitions: vi.fn(async (id: string) =>
      current !== null && current.id === id ? { ...current, transitions: [...transitions] } : null,
    ),
    transition: vi.fn(async (id: string, to: QueueState, options?: QueueTransitionOptions) => {
      if (current === null || current.id !== id) return null;
      const from = current.state;
      current = {
        ...current,
        state: to,
        lastError: options?.lastError === undefined ? current.lastError : options.lastError,
      };
      transitions.push({ from, to, eventId: options?.eventId ?? null, at: NOW });
      return current;
    }),
    markDownloadRemoved: vi.fn(async (id: string, at: string) => {
      marked.push({ id, at });
      if (current === null || current.id !== id) return null;
      current = { ...current, downloadRemovedAt: at };
      return current;
    }),
    markPaused: vi.fn(async (id: string, at: string | null) => {
      paused.push({ id, at });
      if (current === null || current.id !== id) return null;
      current = { ...current, pausedAt: at };
      return current;
    }),
    markJumped: vi.fn(async (id: string, at: string) => {
      jumped.push({ id, at });
      if (current === null || current.id !== id) return null;
      current = {
        ...current,
        queuePriority: (current.queuePriority ?? 0) + 1,
        jumpedAt: at,
      };
      return current;
    }),
    listImportedFiles: vi.fn(async () => new Map()),
    findTranslations: vi.fn(async () => new Map()),
    findSwapSummaries: vi.fn(async () => new Map()),
  } as unknown as QueueRepository;
  const service = serviceOf({
    queue,
    releases: { findById: vi.fn(async () => null) } as unknown as ReleaseRepository,
    series: {
      findById: vi.fn(async (id: number) => ({ id, titleRomaji: 'Yagate Kimi ni Naru' })),
    } as unknown as SeriesRepository,
    publisher: { publish: vi.fn() } as unknown as EventPublisherPort,
    importer: {} as unknown as ImporterPort,
    transmission: transmission as unknown as TransmissionPort,
    config: { hubUrl: 'http://127.0.0.1:8495/', importMode } as unknown as AppConfig,
    clock: clock as unknown as TorrentWatchdogClock,
    player: player === null ? null : (player as unknown as PlayerPort),
    removal: async () => 0,
  });
  return {
    service,
    queue: queue as unknown as Harness['queue'],
    transmission,
    player: player ?? { listTorrents: vi.fn(async () => []) },
    clock,
    marked,
    paused,
    jumped,
  };
};

/** Nest's error body, whatever exception type carried it. */
const errorBody = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse;
    return typeof response === 'function' ? response.call(error) : undefined;
  }
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('QueueService.refreshProgress — POST /api/v1/queue/refresh (T25.1)', () => {
  it('runs the hub activity now and answers requested', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { service } = build(queueItem());

    await expect(service.refreshProgress()).resolves.toEqual({ requested: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://127.0.0.1:8495/activities/${PROGRESS_TICK_SLUG}/run`);
    expect(init.method).toBe('POST');
  });

  it('answers 502 hub_unavailable when the hub refuses the run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 })),
    );
    const { service } = build(queueItem());

    expect(await errorBody(service.refreshProgress())).toEqual({ error: 'hub_unavailable' });
  });

  it('answers 502 hub_unavailable when the hub cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    const { service } = build(queueItem());

    expect(await errorBody(service.refreshProgress())).toEqual({ error: 'hub_unavailable' });
  });
});

describe('QueueService.deleteDownloadFiles — DELETE /api/v1/queue/:id/file (T25.1)', () => {
  it('removes the torrent with its payload and stamps downloadRemovedAt', async () => {
    const { service, transmission, marked } = build(queueItem({ state: 'imported' }));

    await service.deleteDownloadFiles('queue-1');

    expect(transmission.removeTorrent).toHaveBeenCalledWith(
      'abcdef0123456789abcdef0123456789abcdef01',
      true,
    );
    expect(marked).toHaveLength(1);
    expect(marked[0]?.id).toBe('queue-1');
    expect(marked[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('is a no-op once the payload is already gone', async () => {
    const { service, transmission, marked } = build(
      queueItem({ downloadRemovedAt: '2026-11-05T11:00:00.000Z' }),
    );

    await service.deleteDownloadFiles('queue-1');

    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(marked).toEqual([]);
  });

  it('refuses an active download with 409 not_terminal', async () => {
    for (const state of ['queued', 'published', 'downloading', 'importing'] as QueueState[]) {
      const { service, transmission } = build(queueItem({ state }));

      expect(await errorBody(service.deleteDownloadFiles('queue-1'))).toEqual({
        error: 'not_terminal',
      });
      expect(transmission.removeTorrent).not.toHaveBeenCalled();
    }
  });

  it('refuses a hardlinked import with 409 hardlinked_import', async () => {
    const { service, transmission, marked } = build(queueItem(), 'hardlink');

    expect(await errorBody(service.deleteDownloadFiles('queue-1'))).toEqual({
      error: 'hardlinked_import',
    });
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(marked).toEqual([]);
  });

  it('refuses a row without an infohash with 409 info_hash_missing', async () => {
    const { service, transmission } = build(queueItem({ infoHash: null }));

    expect(await errorBody(service.deleteDownloadFiles('queue-1'))).toEqual({
      error: 'info_hash_missing',
    });
    expect(transmission.removeTorrent).not.toHaveBeenCalled();
  });

  it('answers 502 transmission_unavailable when the client is down', async () => {
    const { service, transmission, marked } = build(queueItem());
    transmission.removeTorrent.mockImplementation(async () => {
      throw new TransmissionUnavailableError('down');
    });

    expect(await errorBody(service.deleteDownloadFiles('queue-1'))).toEqual({
      error: 'transmission_unavailable',
    });
    // Nothing was stamped: the payload is still there.
    expect(marked).toEqual([]);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { service } = build(null);

    expect(await errorBody(service.deleteDownloadFiles('missing'))).toEqual({
      error: 'not_found',
    });
  });
});

describe('QueueService.cancel — POST /api/v1/queue/:id/cancel (T31.1)', () => {
  it('cancel removes the torrent with its payload and stamps downloadRemovedAt', async () => {
    const { service, queue, transmission, marked } = build(queueItem({ state: 'downloading' }));

    const dto = await service.cancel('queue-1');

    expect(queue.transition).toHaveBeenCalledWith('queue-1', 'cancelled', {
      lastError: 'cancelled_by_user',
    });
    expect(transmission.removeTorrent).toHaveBeenCalledTimes(1);
    expect(transmission.removeTorrent).toHaveBeenCalledWith(
      'abcdef0123456789abcdef0123456789abcdef01',
      true,
    );
    // The row is durable in `cancelled` before the client is called.
    expect(queue.transition.mock.invocationCallOrder[0]).toBeLessThan(
      transmission.removeTorrent.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(marked).toHaveLength(1);
    expect(dto.state).toBe('cancelled');
    expect(dto.lastError).toBe('cancelled_by_user');
    expect(dto.downloadRemovedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('cancel without an infohash never calls the download client', async () => {
    const { service, transmission, marked } = build(queueItem({ state: 'queued', infoHash: null }));

    const dto = await service.cancel('queue-1');

    expect(transmission.removeTorrent).not.toHaveBeenCalled();
    expect(marked).toEqual([]);
    expect(dto.state).toBe('cancelled');
    expect(dto.downloadRemovedAt).toBeNull();
  });

  it('a dead download client leaves the row cancelled instead of failing the request', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, transmission, marked } = build(queueItem({ state: 'published' }));
    transmission.removeTorrent.mockImplementation(async () => {
      throw new TransmissionUnavailableError('down');
    });

    const dto = await service.cancel('queue-1');

    expect(dto.state).toBe('cancelled');
    expect(dto.downloadRemovedAt).toBeNull();
    expect(marked).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('queue-1');
  });

  it('refuses every non-active state with 409 not_cancellable', async () => {
    for (const state of ['imported', 'failed', 'cancelled', 'importing'] as QueueState[]) {
      const { service, queue, transmission } = build(queueItem({ state }));

      expect(await errorBody(service.cancel('queue-1'))).toEqual({
        error: 'not_cancellable',
      });
      expect(queue.transition).not.toHaveBeenCalled();
      expect(transmission.removeTorrent).not.toHaveBeenCalled();
    }
  });
});

/**
 * T43 — pausing is a client operation, not a cancel.
 *
 * `pause` stops the torrent and writes `pausedAt` without touching the state; `resume` starts it and
 * clears the marker. Both refuse the wrong row with their own reason, neither claims anything when
 * the client cannot answer, and a download the player's own client carries is refused instead of
 * half-paused. `resume` also wakes the watchdog clock, because a paused row does not keep it awake.
 */
describe('QueueService.pause — POST /api/v1/queue/:id/pause (T43)', () => {
  it('stops the torrent, stamps pausedAt and keeps the state', async () => {
    const { service, transmission, queue, paused } = build(queueItem({ state: 'published' }));

    const dto = await service.pause('queue-1');

    expect(transmission.stopTorrent).toHaveBeenCalledTimes(1);
    expect(transmission.stopTorrent).toHaveBeenCalledWith(
      'abcdef0123456789abcdef0123456789abcdef01',
    );
    expect(paused).toHaveLength(1);
    expect(paused[0]?.id).toBe('queue-1');
    expect(paused[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Pausing is not a state edge: no transition row is written.
    expect(queue.transition).not.toHaveBeenCalled();
    expect(dto.state).toBe('published');
    expect(dto.pausedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(dto.downloadRemovedAt).toBeNull();
  });

  it('is legal for every in-flight state, queued included', async () => {
    for (const state of ['queued', 'published', 'downloading'] as QueueState[]) {
      const { service, transmission } = build(queueItem({ state }));

      await expect(service.pause('queue-1')).resolves.toMatchObject({ state });
      expect(transmission.stopTorrent).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a row that is already paused with 409 not_pausable', async () => {
    const { service, transmission, paused } = build(
      queueItem({ state: 'downloading', pausedAt: NOW }),
    );

    expect(await errorBody(service.pause('queue-1'))).toEqual({ error: 'not_pausable' });
    expect(transmission.stopTorrent).not.toHaveBeenCalled();
    expect(paused).toEqual([]);
  });

  it('refuses every state that is not in flight with 409 not_pausable', async () => {
    for (const state of [
      'importing',
      'imported',
      'failed',
      'cancelled',
      'swapped',
    ] as QueueState[]) {
      const { service, transmission, paused } = build(queueItem({ state }));

      expect(await errorBody(service.pause('queue-1'))).toEqual({ error: 'not_pausable' });
      expect(transmission.stopTorrent).not.toHaveBeenCalled();
      expect(paused).toEqual([]);
    }
  });

  it('refuses a row without an infohash with 409 info_hash_missing', async () => {
    const { service, transmission } = build(queueItem({ state: 'queued', infoHash: null }));

    expect(await errorBody(service.pause('queue-1'))).toEqual({ error: 'info_hash_missing' });
    expect(transmission.stopTorrent).not.toHaveBeenCalled();
  });

  it('answers 502 transmission_unavailable and stamps nothing when the client is down', async () => {
    const { service, transmission, paused } = build(queueItem({ state: 'downloading' }));
    transmission.stopTorrent.mockImplementation(async () => {
      throw new TransmissionUnavailableError('down');
    });

    expect(await errorBody(service.pause('queue-1'))).toEqual({
      error: 'transmission_unavailable',
    });
    // The row was not paused: the client never stopped the torrent.
    expect(paused).toEqual([]);
  });

  it('refuses a download the player client carries with 409 player_side_download', async () => {
    const player = {
      // Upper-case on purpose: the comparison goes through `normaliseInfoHash`.
      listTorrents: vi.fn(async () => [{ hash: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }]),
    };
    const { service, transmission, paused } = build(
      queueItem({ state: 'downloading' }),
      'copy',
      player,
    );

    expect(await errorBody(service.pause('queue-1'))).toEqual({ error: 'player_side_download' });
    // The tracker's own client is never touched: stopping it would not stop the player's copy.
    expect(transmission.stopTorrent).not.toHaveBeenCalled();
    expect(paused).toEqual([]);
  });

  it('pauses normally when the player carries other torrents', async () => {
    const player = {
      listTorrents: vi.fn(async () => [{ hash: '89abcdef0123456789abcdef0123456789abcdef' }]),
    };
    const { service, transmission } = build(queueItem({ state: 'downloading' }), 'copy', player);

    await expect(service.pause('queue-1')).resolves.toMatchObject({ state: 'downloading' });
    expect(transmission.stopTorrent).toHaveBeenCalledTimes(1);
  });

  it('pauses normally when the player cannot be asked', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const player = {
      listTorrents: vi.fn(async () => {
        throw new Error('player is down');
      }),
    };
    const { service, transmission } = build(queueItem({ state: 'downloading' }), 'copy', player);

    await expect(service.pause('queue-1')).resolves.toMatchObject({ state: 'downloading' });
    expect(transmission.stopTorrent).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('pauses normally on a stack without a player port', async () => {
    const { service, transmission } = build(queueItem({ state: 'downloading' }));

    await expect(service.pause('queue-1')).resolves.toMatchObject({ state: 'downloading' });
    expect(transmission.stopTorrent).toHaveBeenCalledTimes(1);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { service } = build(null);

    expect(await errorBody(service.pause('missing'))).toEqual({ error: 'not_found' });
  });
});

describe('QueueService.resume — POST /api/v1/queue/:id/resume (T43)', () => {
  it('starts the torrent, clears pausedAt and wakes the watchdog clock', async () => {
    const { service, transmission, paused, clock } = build(
      queueItem({ state: 'downloading', pausedAt: NOW }),
    );

    const dto = await service.resume('queue-1');

    expect(transmission.startTorrent).toHaveBeenCalledTimes(1);
    expect(transmission.startTorrent).toHaveBeenCalledWith(
      'abcdef0123456789abcdef0123456789abcdef01',
    );
    expect(paused).toEqual([{ id: 'queue-1', at: null }]);
    expect(dto.state).toBe('downloading');
    expect(dto.pausedAt).toBeNull();
    // A paused row is not probed, so it does not keep the hub activity awake (T28.5).
    expect(clock.wake).toHaveBeenCalledTimes(1);
  });

  it('refuses a row that is not paused with 409 not_paused', async () => {
    const { service, transmission } = build(queueItem({ state: 'published' }));

    expect(await errorBody(service.resume('queue-1'))).toEqual({ error: 'not_paused' });
    expect(transmission.startTorrent).not.toHaveBeenCalled();
  });

  it('refuses a marker left on a terminal row with 409 not_paused', async () => {
    const { service, transmission } = build(queueItem({ state: 'imported', pausedAt: NOW }));

    expect(await errorBody(service.resume('queue-1'))).toEqual({ error: 'not_paused' });
    expect(transmission.startTorrent).not.toHaveBeenCalled();
  });

  it('answers 502 transmission_unavailable and keeps the marker when the client is down', async () => {
    const { service, transmission, paused } = build(
      queueItem({ state: 'downloading', pausedAt: NOW }),
    );
    transmission.startTorrent.mockImplementation(async () => {
      throw new TransmissionUnavailableError('down');
    });

    expect(await errorBody(service.resume('queue-1'))).toEqual({
      error: 'transmission_unavailable',
    });
    // The torrent is still stopped, so the row stays honestly paused.
    expect(paused).toEqual([]);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { service } = build(null);

    expect(await errorBody(service.resume('missing'))).toEqual({ error: 'not_found' });
  });
});

/**
 * T43 — the marker never outlives the download it describes.
 */
describe('QueueService pausedAt bookkeeping (T43)', () => {
  it('clears the marker when a paused row is cancelled', async () => {
    const { service, paused } = build(queueItem({ state: 'downloading', pausedAt: NOW }));

    const dto = await service.cancel('queue-1');

    expect(paused).toEqual([{ id: 'queue-1', at: null }]);
    expect(dto.state).toBe('cancelled');
    expect(dto.pausedAt).toBeNull();
  });

  it('never reports pausedAt on a terminal row, even when the column kept a stale value', async () => {
    const { service } = build(queueItem({ state: 'imported', pausedAt: NOW }));

    const dto = await service.detail('queue-1');

    expect(dto.state).toBe('imported');
    expect(dto.pausedAt).toBeNull();
  });
});

/**
 * T-jumpq — a jump moves the torrent in the client and records the local rank. The client is called
 * before the write, a row that cannot be jumped answers `not_jumpable`, and a second jump is a
 * no-op that neither calls the client nor bumps the rank.
 */
describe('QueueService.jump — POST /api/v1/queue/:id/jump (T-jumpq)', () => {
  it('moves the row to the front, calls moveToTop once and wakes the clock', async () => {
    const { service, transmission, queue, jumped, clock } = build(queueItem({ state: 'queued' }));

    const dto = await service.jump('queue-1');

    expect(transmission.moveToTop).toHaveBeenCalledTimes(1);
    expect(transmission.moveToTop).toHaveBeenCalledWith('abcdef0123456789abcdef0123456789abcdef01');
    // The client answers before the row is written.
    expect(transmission.moveToTop.mock.invocationCallOrder[0]).toBeLessThan(
      queue.markJumped.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(jumped).toHaveLength(1);
    expect(jumped[0]?.id).toBe('queue-1');
    expect(jumped[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(dto.queuePriority).toBe(1);
    expect(dto.jumpedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(dto.state).toBe('queued');
    expect(clock.wake).toHaveBeenCalledTimes(1);
  });

  it('is legal for every in-flight, not-paused state', async () => {
    for (const state of ['queued', 'published', 'downloading'] as QueueState[]) {
      const { service, transmission } = build(queueItem({ state }));

      await expect(service.jump('queue-1')).resolves.toMatchObject({ state });
      expect(transmission.moveToTop).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses every state that is not in flight with 409 not_jumpable', async () => {
    for (const state of [
      'importing',
      'imported',
      'failed',
      'cancelled',
      'swapped',
    ] as QueueState[]) {
      const { service, transmission, jumped } = build(queueItem({ state }));

      expect(await errorBody(service.jump('queue-1'))).toEqual({ error: 'not_jumpable' });
      expect(transmission.moveToTop).not.toHaveBeenCalled();
      expect(jumped).toEqual([]);
    }
  });

  it('refuses a paused in-flight row with 409 not_jumpable', async () => {
    const { service, transmission, jumped } = build(
      queueItem({ state: 'downloading', pausedAt: NOW }),
    );

    expect(await errorBody(service.jump('queue-1'))).toEqual({ error: 'not_jumpable' });
    expect(transmission.moveToTop).not.toHaveBeenCalled();
    expect(jumped).toEqual([]);
  });

  it('refuses a row without an infohash with 409 info_hash_missing', async () => {
    const { service, transmission, jumped } = build(queueItem({ state: 'queued', infoHash: null }));

    expect(await errorBody(service.jump('queue-1'))).toEqual({ error: 'info_hash_missing' });
    expect(transmission.moveToTop).not.toHaveBeenCalled();
    expect(jumped).toEqual([]);
  });

  it('answers 502 transmission_unavailable and writes nothing when the client is down', async () => {
    const { service, transmission, jumped } = build(queueItem({ state: 'downloading' }));
    transmission.moveToTop.mockImplementation(async () => {
      throw new TransmissionUnavailableError('down');
    });

    expect(await errorBody(service.jump('queue-1'))).toEqual({
      error: 'transmission_unavailable',
    });
    expect(jumped).toEqual([]);
  });

  it('is idempotent: a row already jumped is answered without a client call or a write', async () => {
    const { service, transmission, queue, jumped } = build(
      queueItem({ state: 'downloading', queuePriority: 4, jumpedAt: NOW }),
    );

    const dto = await service.jump('queue-1');

    expect(dto.queuePriority).toBe(4);
    expect(dto.jumpedAt).toBe(NOW);
    expect(transmission.moveToTop).not.toHaveBeenCalled();
    expect(queue.markJumped).not.toHaveBeenCalled();
    expect(jumped).toEqual([]);
  });

  it('answers 404 not_found for an unknown id', async () => {
    const { service } = build(null);

    expect(await errorBody(service.jump('missing'))).toEqual({ error: 'not_found' });
  });
});
