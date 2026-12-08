import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueStreamHandlers } from '../../api/queueStream';
import type { ProgressEnvelopeDTO, QueueItemDTO, QueuePhase, QueueState } from '../../api/types';
import type { TvEpisode } from '../tvSeriesApi';
import { useEpisodeTransfers } from './useEpisodeTransfers';

/**
 * The stream guard of spec 10 item 2: the queue frame carries its own `revision`, and the caller
 * must keep the verdict of the highest one. A frame that arrives late describes the past; accepting
 * it put a "Baixando 42%" ring back over an already imported row.
 */

const spies = vi.hoisted(() => ({ openQueueStream: vi.fn() }));

vi.mock('../../api/queueStream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/queueStream')>();
  return { ...actual, openQueueStream: spies.openQueueStream };
});

const HASH = '0123456789abcdef0123456789abcdef01234567';

const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

const row = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: 'q-1',
  seriesId: 2,
  releaseId: 41,
  season: 4,
  episodes: [1],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-11-14T12:00:00.000Z',
  updatedAt: '2026-11-14T12:00:00.000Z',
  series: { id: 2, title: 'Tokyo Revengers' },
  source: { infoHash: HASH.toLowerCase() } as QueueItemDTO['source'],
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: 'q-1',
  swap: null,
  phase: PHASE_OF[overrides.state ?? 'downloading'],
  ...overrides,
});

const frame = (items: QueueItemDTO[], revision: number) => ({
  revision,
  generatedAt: new Date().toISOString(),
  count: items.length,
  items,
});

const progress = (percent: number): ProgressEnvelopeDTO => ({
  topic: 'download.progress',
  seq: 1,
  receivedAt: new Date().toISOString(),
  payload: {
    source: 'transmission',
    sampledAt: new Date().toISOString(),
    count: 1,
    torrents: [
      {
        infoHash: HASH.toLowerCase(),
        name: 'S04E01',
        percent,
        rateDownload: 2_000_000,
        rateUpload: 0,
        etaSeconds: 30,
        status: 4,
        leftBytes: 800,
        totalBytes: 1400,
        downloadedBytes: 600,
        downloadDir: '/downloads/anime',
        error: 0,
        errorString: '',
      },
    ],
  },
});

const episode: TvEpisode = {
  id: 14,
  seriesId: 2,
  season: 4,
  number: 1,
  title: 'Episódio 1',
  airDate: '2026-10-02T16:53:00.000Z',
  monitored: true,
  hasFile: false,
  aired: true,
  file: null,
  status: 'downloading',
  watched: false,
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
};

interface StreamRecord {
  handlers: QueueStreamHandlers;
  closed: boolean;
}

let streams: StreamRecord[] = [];

beforeEach(() => {
  streams = [];
  spies.openQueueStream.mockReset().mockImplementation((handlers: QueueStreamHandlers) => {
    const record: StreamRecord = { handlers, closed: false };
    streams.push(record);
    return () => {
      record.closed = true;
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useEpisodeTransfers — the highest queue revision wins', () => {
  it('keeps a settled verdict when an older in-flight frame arrives after it', async () => {
    const { result, unmount } = renderHook(() => useEpisodeTransfers(2, [episode], true));
    expect(streams).toHaveLength(1);
    const stream = streams[0]?.handlers;
    if (stream === undefined) throw new Error('the hook did not open the queue stream');

    // ANTES: the live client's sample and the in-flight row give a moving verdict with a percent.
    await act(async () => {
      stream.onState?.('live');
      stream.onProgress?.(progress(42), 'progress');
      stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
    });
    expect(result.current.get('4:1')).toEqual({ kind: 'moving', percent: 42 });
    expect(result.current.get('4:1')?.percent).not.toBeNull();

    // DURANTE: revision 2 imports the row: the verdict is settled, with no percent to paint.
    await act(async () => {
      stream.onQueue?.(
        frame(
          [
            row({
              state: 'imported',
              files: [
                {
                  episode: 1,
                  name: 'S04E01.mkv',
                  size: 1400,
                  path: '/animes/S04E01.mkv',
                },
              ],
            }),
          ],
          2,
        ),
      );
    });
    expect(result.current.get('4:1')).toEqual({ kind: 'settled', percent: null });

    // DEPOIS: an older frame for the same row cannot bring the ring back, and neither can a frame
    // with the same revision. Positive: settled is still there. Negative: no percent, no moving.
    await act(async () => {
      stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
      stream.onQueue?.(frame([row({ state: 'downloading' })], 2));
    });
    expect(result.current.get('4:1')).toEqual({ kind: 'settled', percent: null });
    expect(result.current.get('4:1')).not.toEqual({ kind: 'moving', percent: 42 });

    // A genuinely newer revision is still allowed to change the verdict.
    await act(async () => {
      stream.onQueue?.(frame([row({ state: 'failed', lastError: 'import_failed' })], 3));
    });
    expect(result.current.get('4:1')).toEqual({ kind: 'settled', percent: null });
    unmount();
    expect(streams[0]?.closed).toBe(true);
  });
});
