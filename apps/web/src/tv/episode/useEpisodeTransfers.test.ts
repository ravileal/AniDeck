import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueStreamHandlers } from '../../api/queueStream';
import type {
  PlaybackDTO,
  ProgressEnvelopeDTO,
  QueueItemDTO,
  QueuePhase,
  QueueState,
} from '../../api/types';
import type { TvEpisode } from '../tvSeriesApi';
import { episodeRow } from './row';
import { statusTagOf } from './statusTag';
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

const progress = (percent: number, leftBytes = 800): ProgressEnvelopeDTO => ({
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
        leftBytes,
        totalBytes: 1400,
        downloadedBytes: 1400 - leftBytes,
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
  playback: { state: 'no_file', reason: null },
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

/**
 * Spec 36: the terminal frame arrives before the season is re-read. The episode still says
 * `downloading` and has no file, so the first frame that stops proving the transfer used to drop
 * the card back to `preparing`/`downloading` with no percent — "Iniciando download" over a season
 * the viewer had just watched reach 99 %.
 */
describe('useEpisodeTransfers — the terminal transition keeps the last proven download', () => {
  const NOW = Date.parse('2026-11-14T12:00:00.000Z');

  const downloadRef = (
    queueItemId = 'q-1',
    state: QueueState = 'downloading',
    phase: QueuePhase = 'downloading',
    infoHash = HASH.toLowerCase(),
  ): NonNullable<TvEpisode['download']> => ({
    queueItemId,
    state,
    phase,
    infoHash,
    prepareError: null,
    lastError: null,
    jumpedAt: null,
  });

  const inFlight = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
    const hasFile = overrides.hasFile === true;
    return {
      ...episode,
      status: 'downloading',
      download: downloadRef(),
      ...overrides,
      playback: overrides.playback ?? {
        state: hasFile ? 'ready' : 'no_file',
        reason: null,
      },
    };
  };

  const file = (number: number) => ({
    episode: number,
    name: `S04E0${number}.mkv`,
    size: 1400,
    path: `/animes/S04E0${number}.mkv`,
  });

  const playable: PlaybackDTO = {
    enabled: true,
    mode: 'file',
    hash: null,
    file_index: null,
    title: 'Tokyo Revengers',
    hls_url: null,
    subtitle: { state: 'none', source: 'none', translated: false, track: null },
    playerUrl: null,
    playerBaseUrl: '',
    playerToken: '',
  };

  const open = (
    read: () => readonly TvEpisode[],
    playback: () => PlaybackDTO | null = () => null,
  ) => {
    const hook = renderHook(() => useEpisodeTransfers(2, read(), true));
    const stream = streams[0]?.handlers;
    if (stream === undefined) throw new Error('the hook did not open the queue stream');
    const row = () => {
      const verdict = hook.result.current.get('4:1') ?? null;
      return episodeRow(read()[0]!, playback(), NOW, {
        downloadPercent: verdict?.percent ?? null,
        transfer: verdict,
      });
    };
    const tag = () => statusTagOf(row(), { removal: { active: false }, pending: null }).text;
    return { ...hook, stream, row, tag };
  };

  it('keeps baixando 99% until the season is re-read, then paints baixado', async () => {
    let read: readonly TvEpisode[] = [inFlight()];
    let playback: PlaybackDTO | null = null;
    const view = open(
      () => read,
      () => playback,
    );

    // ANTES: the client's own sample proves the transfer.
    await act(async () => {
      view.stream.onState?.('live');
      view.stream.onProgress?.(progress(99), 'progress');
      view.stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'moving', percent: 99 });
    expect(view.row().card).toMatchObject({ kind: 'downloading', percent: 99 });
    expect(view.row().downloadPercent).toBe(99);
    expect(view.tag()).toBe('baixando 99%');
    expect(view.tag()).not.toBe('Iniciando download');

    // DURANTE: the row imports, but the season has not been re-read — no `hasFile` yet, and the
    // episode still points at the same row. The last proof must survive this window.
    await act(async () => {
      view.stream.onQueue?.(frame([row({ state: 'imported', files: [file(1)] })], 2));
    });
    expect(view.tag()).toBe('baixando 99%');
    expect(view.tag()).not.toBe('Iniciando download');
    expect(view.row().card).toMatchObject({ kind: 'downloading', percent: 99 });
    expect(view.row().downloadPercent).toBe(99);
    expect(view.result.current.get('4:1')).toEqual({ kind: 'moving', percent: 99 });
    expect(view.row().card).not.toMatchObject({ kind: 'preparing' });

    // DEPOIS: the re-read lands with the file and the settled row; the ring and the percent vanish.
    playback = playable;
    read = [
      inFlight({
        status: 'imported',
        hasFile: true,
        download: downloadRef('q-1', 'imported', 'imported'),
      }),
    ];
    view.rerender();
    expect(view.result.current.get('4:1')).toEqual({ kind: 'settled', percent: null });
    expect(view.row().card).toMatchObject({ kind: 'downloaded' });
    expect(view.row().downloadPercent).toBeNull();
    expect(view.row().card).not.toMatchObject({ kind: 'downloading' });
    expect(view.tag()).toBe('baixado');
    expect(view.tag()).not.toBe('Iniciando download');
    view.unmount();
  });

  it('does not carry the share into a new download that has no sample yet', async () => {
    const NEW_HASH = 'fedcba9876543210fedcba9876543210fedcba98';
    let read: readonly TvEpisode[] = [inFlight()];
    const view = open(() => read);

    await act(async () => {
      view.stream.onState?.('live');
      view.stream.onProgress?.(progress(99), 'progress');
      view.stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
    });
    await act(async () => {
      view.stream.onQueue?.(frame([row({ state: 'imported', files: [file(1)] })], 2));
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'moving', percent: 99 });

    // A new attempt (new id and hash) with nothing sampled yet must start at the honest wait.
    read = [inFlight({ download: downloadRef('q-2', 'queued', 'preparing', NEW_HASH) })];
    view.rerender();
    await act(async () => {
      view.stream.onQueue?.(
        frame(
          [
            row({
              id: 'q-2',
              state: 'queued',
              source: { infoHash: NEW_HASH } as QueueItemDTO['source'],
            }),
          ],
          3,
        ),
      );
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'not_started', percent: null });
    expect(view.row().card).toMatchObject({ kind: 'preparing' });
    expect(view.row().downloadPercent).toBeNull();
    expect(view.tag()).toBe('Iniciando download');
    expect(view.tag()).not.toContain('99');
    view.unmount();
  });

  it.each(['cancelled', 'failed'] as const)(
    'drops the proof when the row ends %s instead of finishing',
    async (state) => {
      const read: readonly TvEpisode[] = [inFlight()];
      const view = open(() => read);

      await act(async () => {
        view.stream.onState?.('live');
        view.stream.onProgress?.(progress(99), 'progress');
        view.stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
      });
      expect(view.tag()).toBe('baixando 99%');

      await act(async () => {
        view.stream.onQueue?.(frame([row({ state })], 2));
      });
      expect(view.result.current.get('4:1')).not.toEqual({ kind: 'moving', percent: 99 });
      expect(view.tag()).not.toBe('baixando 99%');
      expect(view.row().downloadPercent).toBeNull();
      view.unmount();
    },
  );
});

/**
 * Spec 39: the last frame before the terminal one can be `arrived` (percent 100, `leftBytes<=0`)
 * instead of `moving`. That proof was not in `EVIDENCE_KINDS`, so the terminal frame — or the row
 * leaving the snapshot — dropped the card back to `downloading` with no transfer and the tag printed
 * "Iniciando download" over a download that had already reached the last byte.
 */
describe('useEpisodeTransfers — the arrived frame keeps the terminal proof (S39)', () => {
  const NOW = Date.parse('2026-11-14T12:00:00.000Z');

  const downloadRef = (
    queueItemId = 'q-1',
    state: QueueState = 'downloading',
    phase: QueuePhase = 'downloading',
  ): NonNullable<TvEpisode['download']> => ({
    queueItemId,
    state,
    phase,
    infoHash: HASH.toLowerCase(),
    prepareError: null,
    lastError: null,
    jumpedAt: null,
  });

  const inFlight = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
    const hasFile = overrides.hasFile === true;
    return {
      ...episode,
      status: 'downloading',
      download: downloadRef(),
      ...overrides,
      playback: overrides.playback ?? {
        state: hasFile ? 'ready' : 'no_file',
        reason: null,
      },
    };
  };

  const file = (number: number) => ({
    episode: number,
    name: `S04E0${number}.mkv`,
    size: 1400,
    path: `/animes/S04E0${number}.mkv`,
  });

  const playable: PlaybackDTO = {
    enabled: true,
    mode: 'file',
    hash: null,
    file_index: null,
    title: 'Tokyo Revengers',
    hls_url: null,
    subtitle: { state: 'none', source: 'none', translated: false, track: null },
    playerUrl: null,
    playerBaseUrl: '',
    playerToken: '',
  };

  const open = (
    read: () => readonly TvEpisode[],
    playback: () => PlaybackDTO | null = () => null,
  ) => {
    const hook = renderHook(() => useEpisodeTransfers(2, read(), true));
    const stream = streams[0]?.handlers;
    if (stream === undefined) throw new Error('the hook did not open the queue stream');
    const row = () => {
      const verdict = hook.result.current.get('4:1') ?? null;
      return episodeRow(read()[0]!, playback(), NOW, {
        downloadPercent: verdict?.percent ?? null,
        transfer: verdict,
      });
    };
    const tag = () => statusTagOf(row(), { removal: { active: false }, pending: null }).text;
    return { ...hook, stream, row, tag };
  };

  /** The real sequence until the line is still `downloading` with every byte in the client. */
  const arrived = async (view: ReturnType<typeof open>) => {
    // ANTES: the client's own sample proves a moving transfer at 99%.
    await act(async () => {
      view.stream.onState?.('live');
      view.stream.onProgress?.(progress(99), 'progress');
      view.stream.onQueue?.(frame([row({ state: 'downloading' })], 1));
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'moving', percent: 99 });

    // The last frame before the terminal one: no bytes left, still on a `downloading` line.
    await act(async () => {
      view.stream.onProgress?.(progress(100, 0), 'progress');
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'arrived', percent: 100 });
    expect(view.tag()).toBe('baixando 100%');
    expect(view.tag()).not.toBe('Iniciando download');
  };

  it.each([
    {
      name: 'settles',
      next: () => frame([row({ state: 'imported', files: [file(1)] })], 2),
    },
    { name: 'leaves the snapshot', next: () => frame([], 2) },
  ])('keeps baixando 100% when the row $name before the re-read', async ({ next }) => {
    let read: readonly TvEpisode[] = [inFlight()];
    let playback: PlaybackDTO | null = null;
    const view = open(
      () => read,
      () => playback,
    );
    await arrived(view);

    // DURANTE: the row settles/leaves but the season has not been re-read — the episode still
    // points at the same row and has no file. The arrived proof must hold the card at 100%, and the
    // `percent` it keeps is what the cancel corner's ring reads (`service/state.ts`).
    await act(async () => {
      view.stream.onQueue?.(next());
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'arrived', percent: 100 });
    expect(view.row().card).toMatchObject({ kind: 'downloading', percent: 100 });
    expect(view.row().card).not.toMatchObject({ kind: 'preparing' });
    expect(view.tag()).toBe('baixando 100%');
    expect(view.tag()).not.toBe('Iniciando download');

    // DEPOIS: the re-read lands with the file; no percent, no ring, no second retention.
    playback = playable;
    read = [
      inFlight({
        status: 'imported',
        hasFile: true,
        download: downloadRef('q-1', 'imported', 'imported'),
      }),
    ];
    view.rerender();
    expect(view.row().card).toMatchObject({ kind: 'downloaded' });
    expect(view.row().downloadPercent).toBeNull();
    expect(view.tag()).toBe('baixado');
    expect(view.result.current.get('4:1') ?? null).not.toEqual({ kind: 'arrived', percent: 100 });
    view.unmount();
  });

  it('does not carry the arrived proof into a new download that has no sample yet', async () => {
    const NEW_HASH = 'fedcba9876543210fedcba9876543210fedcba98';
    let read: readonly TvEpisode[] = [inFlight()];
    const view = open(() => read);
    await arrived(view);

    await act(async () => {
      view.stream.onQueue?.(frame([row({ state: 'imported', files: [file(1)] })], 2));
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'arrived', percent: 100 });

    // A new attempt (new id) with nothing sampled yet must start at the honest wait, never at 100.
    read = [inFlight({ download: downloadRef('q-2', 'queued', 'preparing') })];
    view.rerender();
    await act(async () => {
      view.stream.onQueue?.(
        frame(
          [
            row({
              id: 'q-2',
              state: 'queued',
              source: { infoHash: NEW_HASH } as QueueItemDTO['source'],
            }),
          ],
          3,
        ),
      );
    });
    expect(view.result.current.get('4:1')).toEqual({ kind: 'not_started', percent: null });
    expect(view.row().card).toMatchObject({ kind: 'preparing' });
    expect(view.row().downloadPercent).toBeNull();
    expect(view.tag()).toBe('Iniciando download');
    expect(view.tag()).not.toContain('100');
    view.unmount();
  });

  it.each(['cancelled', 'failed'] as const)(
    'drops the arrived proof when the row ends %s instead of finishing',
    async (state) => {
      const read: readonly TvEpisode[] = [inFlight()];
      const view = open(() => read);
      await arrived(view);

      await act(async () => {
        view.stream.onQueue?.(frame([row({ state })], 2));
      });
      expect(view.result.current.get('4:1') ?? null).not.toEqual({ kind: 'arrived', percent: 100 });
      expect(view.row().downloadPercent).toBeNull();
      expect(view.tag()).not.toBe('baixando 100%');
      view.unmount();
    },
  );
});
