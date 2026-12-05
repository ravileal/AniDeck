import { readFileSync } from 'node:fs';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDTO, TorrentFileDTO, TorrentProgressDTO } from '../../api/types';
import { queueSwapReasonLabel } from '../../api/queueSwap';
import { QueueRow } from '../components/QueueRow';
import { swapBannerFacts } from './swapBanner';
import { useQueueFiles } from './useQueueFiles';
import { downloadRef, episodeFactory as episode, episodeRow } from '../../test/episodeRowHarness';

/**
 * The words on the row: PT-BR that reads like Portuguese.
 *
 * A percent is `12%` and never `12 %`; a fraction keeps the comma the language uses; a count agrees
 * with its noun; and no payload token (`info_hash`, `phase`, `published`) reaches the screen — those
 * are for logs, not for the person watching.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

vi.mock('../../api/queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/queue')>();
  return {
    ...actual,
    fetchQueueFiles: vi
      .fn()
      .mockResolvedValue([
        { index: 0, name: 'Yagate - 02.mkv', size: 1_000, bytesCompleted: 1_000, wanted: true },
      ] satisfies TorrentFileDTO[]),
    selectQueueFiles: vi.fn().mockResolvedValue({ downloadId: 'x', files: [0] }),
  };
});

afterEach(cleanup);

const queueItem = (): QueueItemDTO => ({
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [2],
  state: 'published',
  attempts: 1,
  lastError: null,
  createdAt: '2026-11-27T00:00:00.000Z',
  updatedAt: '2026-11-27T00:10:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate - 02 (1080p)',
    pageUrl: null,
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_000,
    category: 'Anime',
  },
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: '11111111-2222-3333-4444-555555555555',
  swap: null,
  phase: 'downloading',
});

const sample = (percent: number): TorrentProgressDTO => ({
  infoHash: '0123456789abcdef0123456789abcdef01234567',
  name: 'Yagate - 02.mkv',
  percent,
  rateDownload: 0,
  rateUpload: 0,
  etaSeconds: null,
  status: 4,
  leftBytes: 10,
  totalBytes: 1_000,
  downloadedBytes: 10,
  downloadDir: '/downloads',
  error: 0,
  errorString: '',
});

describe('the percent', () => {
  it('is written without a space and with two digits at most', () => {
    const { container } = render(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef() }),
        transfer: { kind: 'moving', percent: 12 },
        percent: 12,
      }).element,
    );
    const button = container.querySelector<HTMLElement>('.episode-download');

    expect(button?.textContent).toBe('12%');
    expect(button?.textContent).not.toContain('12 %');
    expect(button?.getAttribute('aria-label')).toBe('Opções de download de E02, 12% baixado');
  });

  it('keeps the comma when the client reports a fraction', () => {
    render(
      <QueueRow item={queueItem()} progress={sample(42.7)} onRetry={vi.fn()} onCancel={vi.fn()} />,
    );

    expect(screen.getByText(/^42,7% ·/)).toBeTruthy();
    expect(screen.queryByText(/42\.7%/)).toBeNull();
  });
});

describe('the count agrees with its noun', () => {
  it('one swap is "1 download trocou"; more than one "N downloads trocaram"', () => {
    const newest = {
      id: 'swap-1',
      at: '2026-11-27T00:00:00.000Z',
      reason: 'no_peers',
      seriesId: 7,
      seriesTitle: 'Yagate Kimi ni Naru',
      season: 1,
      episodes: [2],
      chainId: 'chain-1',
      downloadId: 'a',
      from: { infoHash: 'aaa', title: 'old', indexer: 'nyaa' },
      to: { infoHash: 'bbb', title: 'new', indexer: 'nyaa' },
    };
    const one = swapBannerFacts({
      sinceHours: 24,
      count: 1,
      swaps: [{ ...newest, reason: 'no_peers' }],
    });
    const many = swapBannerFacts({
      sinceHours: 24,
      count: 3,
      swaps: [
        { ...newest, reason: 'no_peers' },
        { ...newest, reason: 'no_peers' },
      ],
    });

    expect(one?.text).toBe(
      `1 download trocou de torrent nas últimas 24 h — ${queueSwapReasonLabel('no_peers')}`,
    );
    expect(many?.text).toContain('3 downloads trocaram de torrent');
  });

  it('selecting one file toasts "1 arquivo marcado", not "1 arquivos"', async () => {
    const showToast = vi.fn();
    const toast = { showToast } as unknown as Parameters<typeof useQueueFiles>[0];
    const { result } = renderHook(() => useQueueFiles(toast));

    act(() => result.current.open(queueItem()));
    await waitFor(() => expect(result.current.files).not.toBeNull());

    act(() => result.current.apply());

    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
    expect(showToast.mock.calls[0]?.[0]).toMatchObject({
      description: '1 arquivo marcado',
    });
  });
});

describe('no payload token reaches the screen', () => {
  it('the episode row speaks PT-BR only', () => {
    const { container } = render(
      episodeRow({
        episode: episode({
          status: 'failed',
          download: downloadRef({
            state: 'failed',
            phase: 'failed',
            lastError: 'no_healthy_peers',
          }),
        }),
      }).element,
    );
    const text = container.textContent ?? '';

    for (const token of [
      'info_hash',
      'infoHash',
      'phase',
      'published',
      'downloading',
      'no_healthy_peers',
      'failed',
    ]) {
      expect(text).not.toContain(token);
    }
    expect(text).toContain('Falhou');
  });

  it('the recorded queue row speaks PT-BR only', () => {
    const recorded = JSON.parse(
      readFileSync(`${process.cwd()}/src/test/fixtures/queue.json`, 'utf8'),
    ) as QueueItemDTO[];

    for (const entry of recorded.slice(0, 1)) {
      const { container } = render(
        <QueueRow item={entry} onRetry={vi.fn()} onCancel={vi.fn()} onDismiss={vi.fn()} />,
      );
      const text = container.textContent ?? '';
      for (const token of ['info_hash', 'phase', 'published', 'downloading']) {
        expect(text).not.toContain(token);
      }
      expect(text).toContain('Falhou');
      cleanup();
    }
  });
});
