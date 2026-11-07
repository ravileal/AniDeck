import 'reflect-metadata';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** The watchdog's hub clock is not what these tests are about (T28.5); it is a no-op here. */
const noClock = {
  wake: async () => undefined,
  sleep: async () => undefined,
} as unknown as TorrentWatchdogClock;
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { QueueItem, QueueState } from '../db/types.js';
import type { ImporterPort } from './importer.port.js';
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
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

interface Harness {
  service: QueueService;
  transmission: {
    listFiles: ReturnType<typeof vi.fn>;
    selectFiles: ReturnType<typeof vi.fn>;
    removeTorrent: ReturnType<typeof vi.fn>;
  };
  marked: { id: string; at: string }[];
}

const build = (item: QueueItem | null, importMode = 'copy'): Harness => {
  const transmission = {
    listFiles: vi.fn(async () => []),
    selectFiles: vi.fn(async () => undefined),
    removeTorrent: vi.fn(async () => undefined),
  };
  const marked: { id: string; at: string }[] = [];
  const queue = {
    findById: vi.fn(async (id: string) => (item !== null && item.id === id ? item : null)),
    markDownloadRemoved: vi.fn(async (id: string, at: string) => {
      marked.push({ id, at });
      return item === null ? null : { ...item, downloadRemovedAt: at };
    }),
  } as unknown as QueueRepository;
  const service = new QueueService(
    queue,
    {} as unknown as ReleaseRepository,
    {} as unknown as SeriesRepository,
    { publish: vi.fn() } as unknown as EventPublisherPort,
    {} as unknown as ImporterPort,
    transmission as unknown as TransmissionPort,
    { hubUrl: 'http://127.0.0.1:8495/', importMode } as unknown as AppConfig,
    noClock,
  );
  return { service, transmission, marked };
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
