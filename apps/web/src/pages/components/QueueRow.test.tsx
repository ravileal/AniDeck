import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queueTimelineTime } from '../../api/queue';
import { queueSwapTitle } from '../../api/queueSwap';
import { formatBytes } from '../../api/releases';
import type {
  QueueItemDTO,
  QueuePhase,
  QueueState,
  QueueTranslationDTO,
  TorrentProgressDTO,
} from '../../api/types';
import { QueueRow } from './QueueRow';

/**
 * Acceptance for the queue row: the anime is a name linked to its series page, the release
 * provenance names the indexer and the torrent page, the size is humanised and the timeline shows
 * only the states the item walked. T26.2 made the row read as one download: the episode leads, the
 * placed files are named with their own sizes, the subtitle verdict is a chip in the history line,
 * and the actions are icons on the right that exist only while the state allows them.
 */

/** The phase the api derives from a row's state (`queuePhaseOf`): `published` still waits as `queued`. */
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

/** The phase the api derives from a row's state: `published` still waits as `queued`. */
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'importing'];

const RELEASE_TITLE = '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234].mkv';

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
    title: RELEASE_TITLE,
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
  phase: phaseOf(overrides.state),
  ...overrides,
  // The api derives the phase from the state; a case that overrides one must move the other too.
});

/**
 * A torrent the client is really fetching. The badge says "Baixando" only with a sample like this
 * one; the state alone (`downloading` is never written by the api) proves nothing.
 */
const MOVING: TorrentProgressDTO = {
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
};

const renderRow = (overrides: Partial<QueueItemDTO> = {}, progress?: TorrentProgressDTO): void => {
  render(
    <QueueRow item={item(overrides)} progress={progress} onRetry={vi.fn()} onCancel={vi.fn()} />,
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('QueueRow context', () => {
  it('links the romaji title to the series page', () => {
    renderRow();

    const link = screen.getByRole('link', { name: 'Yagate Kimi ni Naru' });
    expect(link.getAttribute('href')).toBe('/series/7');
    // The database id is no longer the row's name; the short id stays in the metadata line.
    expect(screen.getByText('11111111')).toBeTruthy();
  });

  it('leads with the episode chip before the series title', () => {
    renderRow();

    const chip = screen.getByText('S01E01');
    const title = screen.getByRole('link', { name: 'Yagate Kimi ni Naru' });
    expect(chip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the indexer, release title, torrent page, infohash and size', () => {
    renderRow({ translation: null });

    expect(screen.getByText('Nyaa')).toBeTruthy();
    expect(screen.getByText(RELEASE_TITLE)).toBeTruthy();

    // T26.2: the release title itself is the link now; the separate `Página do torrent` is gone.
    const pageLink = screen.getByRole('link', { name: RELEASE_TITLE });
    expect(pageLink.getAttribute('href')).toBe('https://nyaa.si/view/1998395');
    expect(pageLink.getAttribute('target')).toBe('_blank');
    expect(pageLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByText('Página do torrent')).toBeNull();

    expect(screen.getByTitle('0123456789abcdef0123456789abcdef01234567').textContent).toBe(
      '0123456789ab',
    );
    // No file placed yet, so the number is the whole torrent and says so.
    expect(screen.getByText(`${formatBytes(1_234_567_890)} (pacote)`)).toBeTruthy();
  });

  it('renders the three timeline entries in order with their local time and ISO title', () => {
    renderRow();

    const timeline = screen.getByLabelText('Linha do tempo');
    const entries = Array.from(timeline.children).map((child) => child.textContent ?? '');

    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatch(/^Na fila \d{2}:\d{2}$/);
    // A timeline entry names the state the row walked: `published` is "handed to the client".
    expect(entries[1]).toMatch(/^Aguardando \d{2}:\d{2}$/);
    expect(entries[2]).toMatch(/^Importando \d{2}:\d{2}$/);
    expect((timeline.children[0] as HTMLElement).title).toBe('2026-10-30T03:00:00.000Z');
    expect((timeline.children[1] as HTMLElement).title).toBe('2026-10-30T03:05:00.000Z');
    expect((timeline.children[2] as HTMLElement).title).toBe('2026-10-30T03:15:00.000Z');
  });

  it('omits the translation line while translation is null and shows it when present', () => {
    renderRow({ translation: null });
    expect(screen.queryByText(/Traduzid/)).toBeNull();
    expect(screen.queryByText(/Tradução/)).toBeNull();

    cleanup();
    renderRow({
      translation: { status: 'ok', at: '2026-10-30T03:25:00.000Z', reason: null },
    });
    expect(
      screen.getByText(`Traduzido ${queueTimelineTime('2026-10-30T03:25:00.000Z')}`),
    ).toBeTruthy();
  });

  it('shows only the facts the api sent: no share, and no status it cannot emit (T27)', () => {
    // `queue-item.dto.ts` sends `{status, at, reason}` — no `progress`, no `translating`.
    renderRow({
      translation: {
        status: 'ok',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
      },
    });

    const chip = screen.getByText(`Traduzido ${queueTimelineTime('2026-10-30T03:25:00.000Z')}`);
    expect(chip.getAttribute('title')).toBe('2026-10-30T03:25:00.000Z');

    cleanup();
    renderRow({
      translation: {
        status: 'translating',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
      } as unknown as QueueTranslationDTO,
    });
    expect(screen.queryByText(/Traduzid/)).toBeNull();
  });

  it('sits the translation verdict beside the state chips, not in its own line', () => {
    renderRow({
      translation: { status: 'ok', at: '2026-10-30T03:25:00.000Z', reason: null },
    });

    const chip = screen.getByText(/^Traduzido \d{2}:\d{2}$/);
    const timeline = screen.getByLabelText('Linha do tempo');
    const line = timeline.parentElement;

    if (line === null) throw new Error('translation chip rendered outside the history line');
    expect(line.contains(chip)).toBe(true);
    // The chip carries the moment; the api sends no measured share, so the hover carries only what
    // arrived (contracts §QueueItemDTO: "the api never sends `progress` or `translating`").
    expect(chip.getAttribute('title')).toBe('2026-10-30T03:25:00.000Z');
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
    expect(screen.getByText('Yagate Kimi ni Naru - 01')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Yagate Kimi ni Naru - 01' })).toBeNull();
  });
});

describe('QueueRow files and size (T26.2)', () => {
  it('names the file the importer saved with its own size', () => {
    renderRow({
      files: [
        {
          episode: 1,
          name: 'Yagate Kimi ni Naru - 01.mkv',
          size: 1_300_000_000,
          path: '/library/Yagate Kimi ni Naru/Season 1/Yagate Kimi ni Naru - 01.mkv',
        },
      ],
    });

    // The line carries the full library path as its tooltip, which makes it addressable while the
    // row's own size prints the same number.
    const line = screen.getByTitle(
      '/library/Yagate Kimi ni Naru/Season 1/Yagate Kimi ni Naru - 01.mkv',
    );
    expect(line.textContent).toContain('Yagate Kimi ni Naru - 01.mkv');
    expect(line.textContent).toContain(formatBytes(1_300_000_000));
  });

  it('sums the size of every placed file and drops the pack label', () => {
    renderRow({
      files: [
        { episode: 1, name: 'Ep 01.mkv', size: 1_000, path: '/library/Ep 01.mkv' },
        { episode: 2, name: 'Ep 02.mkv', size: 2_000, path: '/library/Ep 02.mkv' },
      ],
    });

    expect(screen.getByText(formatBytes(3_000))).toBeTruthy();
    expect(screen.queryByText(/\(pacote\)/)).toBeNull();
  });

  it('falls back to the torrent size, labelled as the pack, while nothing is placed', () => {
    renderRow();

    expect(screen.getByText(`${formatBytes(1_234_567_890)} (pacote)`)).toBeTruthy();
    expect(screen.queryByText(formatBytes(1_234_567_890))).toBeNull();
  });
});

describe('QueueRow retry count (T26.2)', () => {
  it('counts retries, not attempts', () => {
    renderRow({ attempts: 3 });

    expect(screen.getByText('Retentativas: 2')).toBeTruthy();
  });

  it('says nothing before the first retry', () => {
    renderRow({ attempts: 1 });

    expect(screen.queryByText(/Retentativas/)).toBeNull();
    expect(screen.queryByText(/Tentativas/)).toBeNull();
  });
});

describe('QueueRow cancelled state', () => {
  it('labels a cancelled row and disables retry and cancel', () => {
    renderRow({ state: 'cancelled', lastError: 'cancelled_by_user' });

    expect(screen.getByText('Cancelado')).toBeTruthy();
    expect(screen.getByText('cancelled_by_user')).toBeTruthy();
    // Nothing can move a cancelled row, so neither action is rendered — a disabled button would
    // only invite the click.
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
  });

  it('renders neither retry nor cancel for an imported row', () => {
    renderRow({ state: 'imported' });

    expect(screen.getByText('Importado')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
  });
});

describe('QueueRow removed library files (T0.3)', () => {
  it('says the file was deleted instead of reading as a complete import', () => {
    renderRow({ state: 'imported', removedEpisodes: [1] });

    const badge = screen.getByText('1 arquivo excluído').closest('.ui-badge') as HTMLElement;
    expect(badge.className).toContain('ui-badge--warning');
    expect(screen.queryByText('Importado')).toBeNull();
  });
});

describe('QueueRow action icons (T26.2)', () => {
  it('exposes each icon-only action by aria-label and title', () => {
    render(<QueueRow item={item({ state: 'failed' })} onRetry={vi.fn()} onCancel={vi.fn()} />);

    // A failed row can only be retried, so that is the only action it draws.
    const retry = screen.getByRole('button', { name: 'Tentar novamente' });
    expect(retry.getAttribute('title')).toBe('Tentar novamente');
    expect(retry.textContent).toBe('');

    cleanup();
    render(
      <QueueRow
        item={item({ state: 'downloading' })}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onFiles={vi.fn()}
      />,
    );

    const labels = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(labels).toEqual(['Arquivos', 'Cancelar']);
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('title')).toBe(button.getAttribute('aria-label'));
      expect(button.textContent).toBe('');
    }
  });
});

describe('QueueRow pack files (T9.20)', () => {
  it('renders no Arquivos button when the page does not pass onFiles', () => {
    renderRow();

    expect(screen.queryByRole('button', { name: 'Arquivos' })).toBeNull();
  });

  it('renders Arquivos before Cancelar and calls onFiles with the item', () => {
    const onFiles = vi.fn();
    const row = item({ state: 'downloading' });
    render(<QueueRow item={row} onRetry={vi.fn()} onCancel={vi.fn()} onFiles={onFiles} />);

    const button = screen.getByRole('button', { name: 'Arquivos' });
    expect(button).toBeTruthy();

    const cancel = screen.getByRole('button', { name: 'Cancelar' });
    expect(button.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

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

/**
 * T28.4 — the row keeps saying what is downloading now, and when the tracker dropped a previous
 * torrent it adds the reason and a history button. Both only exist for a row that actually swapped.
 */
describe('QueueRow swap (T28.4)', () => {
  const SWAP_AT = '2026-10-31T18:10:00.000Z';

  const swappedItem = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO =>
    item({
      state: 'downloading',
      chainId: 'chain-1',
      swap: { count: 1, reason: 'no_peers', at: SWAP_AT },
      ...overrides,
    });

  it('shows the reason chip with its explanation and the history button', async () => {
    renderRow(
      {
        state: 'downloading',
        chainId: 'chain-1',
        swap: { count: 1, reason: 'no_peers', at: SWAP_AT },
      },
      MOVING,
    );

    const chip = screen.getByText('sem peers');
    expect(screen.getByRole('button', { name: 'Histórico de torrents' })).toBeTruthy();

    fireEvent.mouseEnter(chip.parentElement as HTMLElement);
    expect(await screen.findByText(queueSwapTitle('no_peers', SWAP_AT))).toBeTruthy();

    // The reason does not replace the download state or its bar.
    expect(screen.getByText('Baixando')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Progresso do download' })).toBeTruthy();
  });

  it('renders neither chip nor button when the row never swapped', () => {
    renderRow({ state: 'downloading', swap: null });

    expect(screen.queryByText('sem peers')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Histórico de torrents' })).toBeNull();
  });

  it('treats a zero count as no swap at all', () => {
    renderRow({
      state: 'downloading',
      swap: { count: 0, reason: 'idle', at: SWAP_AT },
    });

    expect(screen.queryByText('parado')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Histórico de torrents' })).toBeNull();
  });

  it('reads a swapped row as history, muted and without the failure styling', () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    render(
      <QueueRow
        item={swappedItem({ state: 'swapped' })}
        onRetry={onRetry}
        onCancel={onCancel}
        onFiles={vi.fn()}
      />,
    );

    expect(screen.getByText('Trocado')).toBeTruthy();
    expect(screen.queryByText('Falhou')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();

    // Muted styling: neutral badge and the row's own `swapped` class, never the active tone.
    const badge = screen.getByText('Trocado').closest('.ui-badge');
    expect(badge?.className).toContain('ui-badge--neutral');
    expect(screen.getByText('Trocado').closest('.queue-row--swapped')).not.toBeNull();

    // It still names its own torrent and the reason the previous one was dropped.
    expect(screen.getByText(RELEASE_TITLE)).toBeTruthy();
    expect(screen.getByText('sem peers')).toBeTruthy();
    expect(screen.getByText('Nyaa')).toBeTruthy();
  });

  it('opens the history modal from the row button', async () => {
    const history = {
      chainId: 'chain-1',
      items: [
        {
          id: '11111111-2222-3333-4444-555555555555',
          state: 'downloading',
          infoHash: '0123456789abcdef0123456789abcdef01234567',
          title: RELEASE_TITLE,
          indexer: 'nyaa',
          season: 1,
          episodes: [1],
          swapIndex: 1,
          swapReason: null,
          createdAt: '2026-10-31T18:10:00.000Z',
          updatedAt: '2026-10-31T18:20:00.000Z',
          health: null,
        },
      ],
      swaps: [],
    };
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify(history),
      } as unknown as Response),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<QueueRow item={swappedItem()} onRetry={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Histórico de torrents' }));

    expect(await screen.findByText('Histórico de torrents')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/queue/11111111-2222-3333-4444-555555555555/history',
      expect.anything(),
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

  it('renders the bar for a published row the client is really fetching', () => {
    render(
      // The sandbox's measured shape: `published` with the derived phase `downloading` (the player
      // accepted the torrent). Only the sample makes the badge say "Baixando".
      <QueueRow
        item={item({ state: 'published', phase: 'downloading' })}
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
