import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatBytes } from '../../api/releases';
import type { QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { QueueRow } from './QueueRow';

/**
 * T9.12 acceptance for the queue row: the anime is a name linked to its series page, the release
 * provenance names the indexer and the torrent page, the size is humanised and the timeline shows
 * only the states the item walked. The translation line is absent while `translation` is `null`.
 */

const item = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1],
  state: 'importing',
  attempts: 1,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:20:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv',
    pageUrl: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_234_567_890,
    category: 'Anime - English-translated',
  },
  timeline: [
    { state: 'queued', at: '2026-10-30T03:00:00.000Z' },
    { state: 'published', at: '2026-10-30T03:05:00.000Z' },
    { state: 'importing', at: '2026-10-30T03:15:00.000Z' },
  ],
  translation: null,
  ...overrides,
});

const renderRow = (overrides: Partial<QueueItemDTO> = {}): void => {
  render(<QueueRow item={item(overrides)} onRetry={vi.fn()} onCancel={vi.fn()} />);
};

afterEach(() => {
  cleanup();
});

describe('QueueRow context', () => {
  it('links the romaji title to the series page', () => {
    renderRow();

    const link = screen.getByRole('link', { name: 'Yagate Kimi ni Naru' });
    expect(link.getAttribute('href')).toBe('/series/7');
    // The database id is no longer the row's name; the short id stays in the metadata line.
    expect(screen.getByText('11111111')).toBeTruthy();
  });

  it('shows the indexer, release title, torrent page, infohash and size', () => {
    renderRow({ translation: null });

    expect(screen.getByText('Nyaa')).toBeTruthy();
    expect(
      screen.getByText('[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv'),
    ).toBeTruthy();

    const pageLink = screen.getByRole('link', { name: 'Página do torrent' });
    expect(pageLink.getAttribute('href')).toBe('https://nyaa.si/view/1998395');
    expect(pageLink.getAttribute('target')).toBe('_blank');
    expect(pageLink.getAttribute('rel')).toBe('noopener noreferrer');

    expect(screen.getByTitle('0123456789abcdef0123456789abcdef01234567').textContent).toBe(
      '0123456789ab',
    );
    expect(screen.getByText(formatBytes(1_234_567_890))).toBeTruthy();
  });

  it('renders the three timeline entries in order with their local time and ISO title', () => {
    renderRow();

    const timeline = screen.getByLabelText('Linha do tempo');
    const entries = Array.from(timeline.children).map((child) => child.textContent ?? '');

    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatch(/^Na fila \d{2}:\d{2}$/);
    expect(entries[1]).toMatch(/^Baixando \d{2}:\d{2}$/);
    expect(entries[2]).toMatch(/^Importando \d{2}:\d{2}$/);
    expect((timeline.children[0] as HTMLElement).title).toBe('2026-10-30T03:00:00.000Z');
    expect((timeline.children[1] as HTMLElement).title).toBe('2026-10-30T03:05:00.000Z');
    expect((timeline.children[2] as HTMLElement).title).toBe('2026-10-30T03:15:00.000Z');
  });

  it('omits the translation line while translation is null and shows it when present', () => {
    renderRow({ translation: null });
    expect(screen.queryByText(/Tradução:/)).toBeNull();

    cleanup();
    renderRow({ translation: { status: 'traduzido' } });
    expect(screen.getByText('Tradução: traduzido')).toBeTruthy();
  });

  it('omits the torrent page link when pageUrl is null', () => {
    renderRow({
      source: {
        indexer: 'tokyotosho',
        title: 'Yagate Kimi ni Naru - 01',
        pageUrl: null,
        infoHash: null,
        size: 1024,
        category: null,
      },
    });

    expect(screen.getByText('Tokyotosho')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Página do torrent' })).toBeNull();
  });
});

describe('QueueRow cancelled state', () => {
  it('labels a cancelled row and disables retry and cancel', () => {
    renderRow({ state: 'cancelled', lastError: 'cancelled_by_user' });

    expect(screen.getByText('Cancelado')).toBeTruthy();
    expect(screen.getByText('cancelled_by_user')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Tentar novamente' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancelar' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('QueueRow pack files (T9.20)', () => {
  it('renders no Arquivos button when the page does not pass onFiles', () => {
    renderRow();

    expect(screen.queryByRole('button', { name: 'Arquivos' })).toBeNull();
  });

  it('renders Arquivos before Cancelar and calls onFiles with the item', () => {
    const onFiles = vi.fn();
    const row = item();
    render(<QueueRow item={row} onRetry={vi.fn()} onCancel={vi.fn()} onFiles={onFiles} />);

    const button = screen.getByRole('button', { name: 'Arquivos' });
    expect(button).toBeTruthy();

    const labels = screen.getAllByRole('button').map((entry) => entry.textContent);
    expect(labels.indexOf('Arquivos')).toBeLessThan(labels.indexOf('Cancelar'));

    fireEvent.click(button);
    expect(onFiles).toHaveBeenCalledWith(row);
  });

  it('disables Arquivos while busy and when the row has no infohash', () => {
    render(<QueueRow item={item()} busy onRetry={vi.fn()} onCancel={vi.fn()} onFiles={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Arquivos' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    cleanup();
    render(
      <QueueRow
        item={item({
          source: {
            indexer: 'tokyotosho',
            title: 'Yagate Kimi ni Naru - 01',
            pageUrl: null,
            infoHash: null,
            size: 1024,
            category: null,
          },
        })}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onFiles={vi.fn()}
      />,
    );
    expect((screen.getByRole('button', { name: 'Arquivos' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe('QueueRow live progress (T24.1)', () => {
  const progress = (overrides: Partial<TorrentProgressDTO> = {}): TorrentProgressDTO => ({
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    name: 'Yagate Kimi ni Naru - 01.mkv',
    percent: 42.7,
    rateDownload: 1_250_000,
    rateUpload: 0,
    etaSeconds: 300,
    status: 4,
    leftBytes: 1,
    totalBytes: 2,
    downloadedBytes: 1,
    downloadDir: '/downloads/anime',
    error: 0,
    errorString: '',
    ...overrides,
  });

  it('renders the bar and the pt-BR label for a downloading row with a sample', () => {
    render(
      <QueueRow
        item={item({ state: 'downloading' })}
        progress={progress()}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const bar = screen.getByRole('progressbar', { name: 'Progresso do download' });
    expect(bar.getAttribute('aria-valuenow')).toBe('42.7');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(bar.className).toContain('ui-progress--accent');
    expect(screen.getByText('42,7% · 1,2 MB/s · faltam 5 min')).toBeTruthy();
    expect(screen.queryByText('aguardando amostra')).toBeNull();
  });

  it('shows an indeterminate bar and aguardando amostra when the sample is missing', () => {
    render(<QueueRow item={item({ state: 'downloading' })} onRetry={vi.fn()} onCancel={vi.fn()} />);

    const bar = screen.getByRole('progressbar', { name: 'Progresso do download' });
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
    expect(bar.className).toContain('is-indeterminate');
    expect(bar.className).toContain('ui-progress--accent');
    expect(screen.getByText('aguardando amostra')).toBeTruthy();
  });

  it('paints the bar warning when the page judged the sample stale', () => {
    render(
      <QueueRow
        item={item({ state: 'downloading' })}
        progress={progress()}
        progressStale
        onRetry={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const bar = screen.getByRole('progressbar', { name: 'Progresso do download' });
    expect(bar.className).toContain('ui-progress--warning');
    expect(screen.getByText('42,7% · 1,2 MB/s · faltam 5 min')).toBeTruthy();
  });

  it('renders the bar for a published row, the state a real download actually holds', () => {
    render(
      <QueueRow
        item={item({ state: 'published' })}
        progress={progress()}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const bar = screen.getByRole('progressbar', { name: 'Progresso do download' });
    expect(bar.getAttribute('aria-valuenow')).toBe('42.7');
    expect(screen.getByText('42,7% · 1,2 MB/s · faltam 5 min')).toBeTruthy();
    expect(screen.getByText('Baixando')).toBeTruthy();
  });

  it('renders no bar and no placeholder for a row that is not downloading', () => {
    render(
      <QueueRow
        item={item({ state: 'importing' })}
        progress={progress()}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText('aguardando amostra')).toBeNull();
  });
});
