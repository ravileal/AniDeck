import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import type { QueueStreamHandlers } from '../../api/queueStream';
import type { ProgressEnvelopeDTO, QueueItemDTO, QueuePhase, QueueState } from '../../api/types';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import type { SeriesRemoval } from './useSeriesRemoval';
import { useSeriesScreen } from './useSeriesScreen';

/**
 * Spec 14 — the screen owns the one SSE subscription that carries a download's percent to its row.
 * The gate that used to open it only when a cancelable row was already on the mount lost every frame
 * of a download started while the page was already open. This suite pins the subscription itself.
 */

const spies = vi.hoisted(() => ({ openQueueStream: vi.fn() }));

vi.mock('../../api/queueStream', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/queueStream')>();
  return { ...actual, openQueueStream: spies.openQueueStream };
});

vi.mock('./useSeriesRing', () => ({
  useSeriesRing: () => ({
    ring: { focused: null },
    subfocus: {},
    stopIndex: new Map(),
    focusedChip: null,
    ringRow: -1,
    ringKey: null,
    removeStopFocused: false,
    press: vi.fn(),
    focusByPointer: vi.fn(),
    activateByPointer: vi.fn(),
    activateFromBanner: vi.fn(),
  }),
}));

vi.mock('./useSeriesActivate', () => ({ useSeriesActivate: () => vi.fn() }));

const series = (): TvSeriesDetail =>
  ({ ...seriesFixture({ season: 1, format: 'TV' }), bannerImage: null, genres: [] }) as never;

const episode = (number: number, overrides: Partial<TvEpisode> = {}): TvEpisode =>
  ({
    ...episodeFixture({ season: 1, number }),
    progress: null,
    thumbUrl: null,
    ...overrides,
  }) as TvEpisode;

const removal = (overrides: Partial<SeriesRemoval> = {}): SeriesRemoval =>
  ({
    undo: {
      notice: null,
      phase: null,
      error: null,
      isPending: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
      undo: vi.fn(),
    },
    armedDelete: null,
    removingDelete: null,
    removalKey: null,
    noticeKey: null,
    removingRef: { current: null },
    noticeKeyRef: { current: null },
    disarmDelete: vi.fn(),
    armDelete: vi.fn(),
    deleteRow: vi.fn(),
    removeSeriesNow: vi.fn(),
    removingSeries: false,
    ...overrides,
  }) as SeriesRemoval;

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

const queueRow = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: 'q-1',
  seriesId: 7,
  releaseId: 41,
  season: 1,
  episodes: [1],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-11-14T12:00:00.000Z',
  updatedAt: '2026-11-14T12:00:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: { infoHash: HASH } as QueueItemDTO['source'],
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

const queueFrame = (items: QueueItemDTO[], revision: number) => ({
  revision,
  generatedAt: '2026-11-14T12:00:00.000Z',
  count: items.length,
  items,
});

/** A real `download.progress` frame, joined to the row above by its lowercase infohash. */
const progressFrame = (percent: number): ProgressEnvelopeDTO => ({
  topic: 'download.progress',
  seq: 1,
  receivedAt: '2026-11-14T12:00:00.000Z',
  payload: {
    source: 'transmission',
    sampledAt: new Date().toISOString(),
    count: 1,
    torrents: [
      {
        infoHash: HASH,
        name: 'S01E01',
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

interface StreamRecord {
  handlers: QueueStreamHandlers;
  closed: boolean;
}

describe('useSeriesScreen — assinatura com o download começando depois do mount (spec 14)', () => {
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

  it('abre um stream sem download no mount e leva o progresso da linha nova até o botão', async () => {
    const reload = vi.fn();
    const options = (episodes: readonly TvEpisode[]) => ({
      seriesId: 7,
      series: series(),
      episodes,
      playbackOf: () => null,
      loading: false,
      error: null as never,
      answered: true,
      reload,
      situation: {
        liveTracking: { monitored: true, autoDownload: true },
        toggleMonitoring: vi.fn(),
      } as never,
      actions: {
        openPlayer: vi.fn(),
        startWatch: vi.fn(),
        downloadOnly: vi.fn(),
        cancelRow: vi.fn(),
        retryRow: vi.fn(),
        activateRow: vi.fn(),
        monitorRow: vi.fn(),
        stopPolling: vi.fn(),
      },
      removal: removal(),
      subfocusRef: { current: null },
      pageRef: { current: null },
      leaveToLibrary: vi.fn(),
    });

    // O mount lê a temporada sem nenhuma linha cancelável — era exatamente a porta fechada.
    let read = [episode(1)];
    expect(read[0]!.download).toBeNull();
    const screen = renderHook(() => useSeriesScreen(options(read)));
    const row = () => screen.result.current.rows[0]!;

    // ANTES: sem assinatura e sem percentual. Positivo (nenhum anel) e negativo (nenhum stream).
    expect(streams).toHaveLength(1);
    expect(row().downloadPercent).toBeNull();
    expect(row().card).not.toMatchObject({ kind: 'downloading' });

    const handlers = streams[0]!.handlers;

    // DURANTE: a fila cria a linha e o cliente amostra 42%, sem remontar a página.
    await act(async () => {
      handlers.onState?.('live');
      handlers.onQueue?.(queueFrame([queueRow()], 1));
      handlers.onProgress?.(progressFrame(42), 'progress');
    });
    expect(row().downloadPercent).toBe(42);

    // A temporada alcança a linha nova sem remontar: o mesmo hook, só a DTO atualizada.
    read = [
      episode(1, {
        hasFile: false,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          phase: 'downloading',
          infoHash: HASH,
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ];
    screen.rerender(() => useSeriesScreen(options(read)));
    expect(row().card).toMatchObject({ kind: 'downloading', percent: 42 });
    expect(row().downloadPercent).toBe(42);
    expect(streams).toHaveLength(1);

    // DURANTE: a linha terminal chega antes da releitura; o anel segue até a temporada responder.
    await act(async () => {
      handlers.onQueue?.(
        queueFrame(
          [
            queueRow({
              state: 'imported',
              files: [{ episode: 1, name: 'S01E01.mkv', size: 1400, path: '/animes/S01E01.mkv' }],
            }),
          ],
          2,
        ),
      );
    });
    // Spec 36: the terminal frame lands before the re-read, and the last proven share stays on the
    // row until the season answers — the card must not flash "Iniciando download" in that window.
    expect(row().downloadPercent).toBe(42);
    expect(reload).toHaveBeenCalledTimes(1);

    // DEPOIS: a temporada volta com o arquivo e o anel determinado some.
    read = [episode(1, { hasFile: true, download: null })];
    screen.rerender(() => useSeriesScreen(options(read)));
    expect(row().card).not.toMatchObject({ kind: 'downloading' });
    expect(row().downloadPercent).toBeNull();
    expect(streams).toHaveLength(1);

    screen.unmount();
    expect(streams[0]!.closed).toBe(true);
  });
});
