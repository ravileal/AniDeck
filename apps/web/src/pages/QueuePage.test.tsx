import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueuePage } from './QueuePage';
import { formatBytes } from '../api/releases';
import {
  FakeEventSource,
  lastSource,
  resetFakeEventSource,
  sourceCount,
} from '../test/fakeEventSource';
import type { PlaybackDTO, QueueItemDTO, QueuePhase, QueueState } from '../api/types';

/**
 * The player is mounted from the library, and the library is replaced by a recorder: the assertions
 * below are about *what the modal hands it* (base, token, target) and what it does with the keys,
 * which is the whole integration (T38).
 */
vi.mock('../player/playerMount', () => import('../test/fakePlayer'));

// The same module instance the mock returns, so the assertions read what the modal mounted.
import { lastPlayerMount, resetPlayerMounts } from '../test/fakePlayer';
import type { PlayerMountRecord } from '../test/fakePlayer';

/**
 * T7.3 acceptance for the queue screen, reworked for T29.1: the rows arrive on the stream (there is
 * no `GET /api/v1/queue` at all), a pushed change repaints the row, a backgrounded tab is quiet and
 * a returning tab reopens the stream, retry/cancel hit the right endpoints and stay disabled for the
 * states the api would reject, and the pack/swap modals keep their independent reads.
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
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'queued'];

const TIMESTAMP = '2026-10-30T03:00:00.000Z';

const queueItem = (overrides: Partial<QueueItemDTO>): QueueItemDTO => ({
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1],
  state: 'queued',
  attempts: 0,
  lastError: null,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p)',
    pageUrl: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_234_567_890,
    category: 'Anime - English-translated',
  },
  timeline: [{ state: 'queued', at: TIMESTAMP }],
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

/** One `event: queue` body, the same shape the api writes (T29.1). */
const queueFrame = (revision: number, items: QueueItemDTO[]): Record<string, unknown> => ({
  revision,
  generatedAt: TIMESTAMP,
  count: items.length,
  items,
});

interface FakeResponseInit {
  status?: number;
  body?: unknown;
}

const jsonResponse = ({ status = 200, body }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

type ApiHandler = (url: string, init?: RequestInit) => Response | Promise<Response>;

const stubApi = (handler: ApiHandler): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const setVisibility = (value: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => value,
  });
};

const renderPage = (): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <QueuePage />
    </ToastProvider>,
  );

/** Delivers the api's greeting plus one list, which is what a connect looks like. */
const deliverRows = (items: QueueItemDTO[], revision = 1): void => {
  const source = lastSource();
  act(() => {
    source.emit('ready', { subscription: ['download.progress'], hint: 'live rows and numbers' });
    source.emit('queue', queueFrame(revision, items));
  });
};

/** Every request the page made to the queue REST route — which must stay empty (T29.1). */
const queueListRequests = (mock: ReturnType<typeof vi.fn>): unknown[] =>
  mock.mock.calls.filter(([input]) => {
    const url = String(input);
    return url === '/api/v1/queue' || url.startsWith('/api/v1/queue?');
  });

beforeEach(() => {
  setVisibility('visible');
  resetFakeEventSource();
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  cleanup();
  setVisibility('visible');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('QueuePage', () => {
  it('paints the rows the stream pushes and never asks for the list', async () => {
    const fetchMock = stubApi((url) => {
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      throw new Error(`unexpected request: ${url}`);
    });

    renderPage();

    expect(lastSource().url).toBe('/api/v1/queue/stream');
    deliverRows([queueItem({ state: 'queued' })]);
    expect(await screen.findByText('Na fila')).toBeTruthy();

    act(() => {
      lastSource().emit('queue', queueFrame(2, [queueItem({ state: 'downloading' })]));
    });
    // The state alone says "handed to the client": without the client's sample it cannot claim a
    // transfer, so the badge says exactly that.
    expect(await screen.findByText('Sem confirmação')).toBeTruthy();
    expect(screen.queryByText('Na fila')).toBeNull();

    expect(queueListRequests(fetchMock)).toHaveLength(0);
  });

  it('stays quiet while the tab is hidden and resyncs the stream when it comes back', async () => {
    stubApi((url) => {
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      throw new Error(`unexpected request: ${url}`);
    });

    renderPage();
    deliverRows([queueItem({})]);
    expect(await screen.findByText('Na fila')).toBeTruthy();
    expect(sourceCount()).toBe(1);

    setVisibility('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(sourceCount()).toBe(1);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(sourceCount()).toBe(2);

    // The reopened stream repaints from the api's fresh list instead of keeping the old one.
    deliverRows([queueItem({ state: 'imported' })], 3);
    expect(await screen.findByText('Importado')).toBeTruthy();
  });

  it('offers a retry when the connection drops before any list arrived', async () => {
    stubApi((url) => {
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      throw new Error(`unexpected request: ${url}`);
    });

    renderPage();

    act(() => lastSource().emit('error'));
    expect(await screen.findByText('Não foi possível carregar a fila')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(sourceCount()).toBe(2));
  });

  it('states the missing translation pipeline once, above the list', async () => {
    stubApi(() => jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } }));

    renderPage();
    deliverRows([
      queueItem({
        id: '11111111-2222-3333-4444-555555555551',
        translation: { status: 'skipped', at: TIMESTAMP, reason: 'not_ptbr' },
      }),
      queueItem({ id: '11111111-2222-3333-4444-555555555552' }),
    ]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });

    /*
     * T26.2: the screen-wide "not tracked yet" paragraph was a lie once the api reported the
     * verdict per row, so it is gone. The truth now lives in the row that has one and stays absent
     * in the row that does not — nothing above the list claims anything about translation.
     */
    expect(screen.queryByText(/Tradução automática/)).toBeNull();
    const rows = within(list).getAllByRole('listitem');
    expect(within(rows[0] as HTMLElement).getByText('Tradução pulada')).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByText(/Tradução pulada/)).toBeNull();
  });

  it('calls retry/cancel on the right endpoints, disables them for wrong states and waits for the push', async () => {
    const failed = queueItem({
      id: 'aaaaaaaa-0000-0000-0000-000000000001',
      state: 'failed',
      attempts: 2,
      lastError: 'target_exists',
    });
    const downloading = queueItem({
      id: 'bbbbbbbb-0000-0000-0000-000000000002',
      state: 'downloading',
    });
    const imported = queueItem({
      id: 'cccccccc-0000-0000-0000-000000000003',
      state: 'imported',
    });
    const cancelled = queueItem({
      id: 'dddddddd-0000-0000-0000-000000000004',
      state: 'cancelled',
      lastError: 'cancelled_by_user',
    });

    const fetchMock = stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      if (url === '/api/v1/queue/aaaaaaaa-0000-0000-0000-000000000001/retry' && method === 'POST') {
        return jsonResponse({
          status: 202,
          body: { ...failed, state: 'queued', phase: 'queued', attempts: 3, lastError: null },
        });
      }
      if (
        url === '/api/v1/queue/bbbbbbbb-0000-0000-0000-000000000002/cancel' &&
        method === 'POST'
      ) {
        return jsonResponse({
          status: 202,
          body: {
            ...downloading,
            state: 'cancelled',
            phase: 'cancelled',
            lastError: 'cancelled_by_user',
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    deliverRows([failed, downloading, imported, cancelled]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    const rows = within(list).getAllByRole('listitem');

    const failedRow = within(rows[0] as HTMLElement);
    const downloadingRow = within(rows[1] as HTMLElement);
    const importedRow = within(rows[2] as HTMLElement);
    const cancelledRow = within(rows[3] as HTMLElement);

    expect(failedRow.getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(failedRow.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(downloadingRow.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(downloadingRow.getByRole('button', { name: 'Cancelar' })).toBeTruthy();
    // T26.2: a settled row does not draw the action at all instead of drawing it disabled.
    expect(importedRow.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(importedRow.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    // The file list stays reachable: it is information, not an action.
    expect(importedRow.getByRole('button', { name: 'Arquivos' })).toBeTruthy();
    expect(cancelledRow.getByText('Cancelado')).toBeTruthy();
    expect(cancelledRow.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(cancelledRow.queryByRole('button', { name: 'Cancelar' })).toBeNull();
    expect(failedRow.getByText('target_exists')).toBeTruthy();
    expect(cancelledRow.getByText('cancelled_by_user')).toBeTruthy();

    fireEvent.click(failedRow.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/queue/aaaaaaaa-0000-0000-0000-000000000001/retry' &&
            methodOf(init) === 'POST',
        ),
      ).toBe(true),
    );
    expect(await screen.findByText('Tentativa reiniciada')).toBeTruthy();

    // T29.1: the POST answer does not repaint the row by hand — the api pushes the new list.
    expect(screen.getByText('Falhou')).toBeTruthy();
    act(() => {
      lastSource().emit(
        'queue',
        queueFrame(2, [
          { ...failed, state: 'queued', phase: 'queued', attempts: 3, lastError: null },
          downloading,
          imported,
          cancelled,
        ]),
      );
    });
    expect(await screen.findByText('Na fila')).toBeTruthy();

    // Two rows are cancellable now (the retried one is `queued`), so the click is scoped to the row
    // that says it is downloading.
    const refreshing = within(screen.getByRole('list', { name: 'Itens da fila' })).getAllByRole(
      'listitem',
    );
    fireEvent.click(within(refreshing[1] as HTMLElement).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === '/api/v1/queue/bbbbbbbb-0000-0000-0000-000000000002/cancel' &&
            methodOf(init) === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('renders the episode chip and the saved file names from the payload (T26.2)', async () => {
    const row = queueItem({
      state: 'imported',
      episodes: [1, 2, 3],
      files: [
        { episode: 1, name: 'Ep 01.mkv', size: 1_000, path: '/library/Ep 01.mkv' },
        { episode: 2, name: 'Ep 02.mkv', size: 2_000, path: '/library/Ep 02.mkv' },
        { episode: 3, name: 'Ep 03.mkv', size: 3_000, path: '/library/Ep 03.mkv' },
      ],
    });
    stubApi(() => jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } }));

    renderPage();
    deliverRows([row]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });

    expect(within(list).getByText('S01E01-E03')).toBeTruthy();
    expect(within(list).getByText('Ep 01.mkv')).toBeTruthy();
    expect(within(list).getByText('Ep 03.mkv')).toBeTruthy();
    // Three placed files read as 6 kB, not as the 1.2 GB the pack was announced at.
    expect(within(list).getByText(formatBytes(6_000))).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });

  it('lists the pack files, toggles a switch and publishes the selection', async () => {
    const row = queueItem({ state: 'downloading' });
    const fetchMock = stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      if (url === `/api/v1/queue/${row.id}/files` && method === 'GET') {
        return jsonResponse({
          body: [
            {
              index: 0,
              name: 'Pack/Ep 01.mkv',
              size: 100,
              bytesCompleted: 0,
              wanted: true,
            },
            {
              index: 1,
              name: 'Pack/Ep 02.mkv',
              size: 200,
              bytesCompleted: 0,
              wanted: false,
            },
          ],
        });
      }
      if (url === `/api/v1/queue/${row.id}/files` && method === 'POST') {
        return jsonResponse({ status: 202, body: { downloadId: row.id, files: [0, 1] } });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    deliverRows([row]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(within(list).getByRole('button', { name: 'Arquivos' }));

    const first = await screen.findByRole('switch', {
      name: 'Ep 01.mkv · 100 B',
    });
    const second = screen.getByRole('switch', { name: 'Ep 02.mkv · 200 B' });
    expect(first.getAttribute('aria-checked')).toBe('true');
    expect(second.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(second);
    expect(second.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar seleção' }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === `/api/v1/queue/${row.id}/files` && methodOf(init) === 'POST',
        ),
      ).toBe(true),
    );

    const posted = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input) === `/api/v1/queue/${row.id}/files` && methodOf(init) === 'POST',
    );
    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ wanted: [0, 1] });

    expect(await screen.findByText('Seleção enviada')).toBeTruthy();
    expect(screen.getByText('2 arquivos marcados')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Arquivos do torrent')).toBeNull());
  });

  it('keeps the list on screen when the swap read fails (T28.4)', async () => {
    stubApi((url) => {
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ status: 500, body: { error: 'boom', message: 'boom' } });
      }
      throw new Error(`unexpected request: ${url}`);
    });

    renderPage();
    deliverRows([queueItem({})]);

    expect(await screen.findByRole('list', { name: 'Itens da fila' })).toBeTruthy();
    expect(screen.queryByText('Troca de torrent')).toBeNull();
  });

  it('shows the empty state when the files GET answers before Transmission has the metadata', async () => {
    const row = queueItem({ state: 'downloading' });
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      if (url === `/api/v1/queue/${row.id}/files` && method === 'GET') {
        return jsonResponse({ body: [] });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    deliverRows([row]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(within(list).getByRole('button', { name: 'Arquivos' }));

    expect(await screen.findByText('Nenhum arquivo no torrent')).toBeTruthy();
  });

  it('shows the empty state when the api pushes an empty queue', async () => {
    stubApi(() => jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } }));

    renderPage();
    deliverRows([]);

    expect(await screen.findByText('Fila vazia')).toBeTruthy();
  });
});

/**
 * T28.4 — the screen announces a recent swap without blocking on that read. The banner is quiet,
 * says the count and the dominant reason, is dismissible for the session and opens the chain of
 * the newest swap.
 */
describe('QueuePage swap banner (T28.4)', () => {
  const ROW_ID = 'eeeeeeee-0000-0000-0000-000000000001';
  const SWAP_AT = '2026-10-31T18:10:00.000Z';

  const swappedRow = (): QueueItemDTO =>
    queueItem({
      id: ROW_ID,
      state: 'downloading',
      chainId: 'chain-1',
      swap: { count: 1, reason: 'no_peers', at: SWAP_AT },
    });

  const swapEntry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'swap-1',
    at: SWAP_AT,
    reason: 'no_peers',
    seriesId: 7,
    seriesTitle: 'Yagate Kimi ni Naru',
    season: 1,
    episodes: [3],
    chainId: 'chain-1',
    downloadId: ROW_ID,
    from: { infoHash: 'aaaaaaaaaaaaaaaaaaaa', title: 'Old torrent', indexer: 'nyaa' },
    to: { infoHash: 'bbbbbbbbbbbbbbbbbbbb', title: 'New torrent', indexer: 'nyaa' },
    ...overrides,
  });

  const historyBody = (): Record<string, unknown> => ({
    chainId: 'chain-1',
    items: [
      {
        id: ROW_ID,
        state: 'downloading',
        infoHash: 'bbbbbbbbbbbbbbbbbbbb',
        title: 'New torrent',
        indexer: 'nyaa',
        season: 1,
        episodes: [3],
        swapIndex: 1,
        swapReason: null,
        createdAt: '2026-10-31T18:10:00.000Z',
        updatedAt: '2026-10-31T18:20:00.000Z',
        health: null,
      },
    ],
    swaps: [],
  });

  const stubQueueWithSwaps = (report: Record<string, unknown>): ReturnType<typeof vi.fn> =>
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue/swaps?sinceHours=24' && method === 'GET') {
        return jsonResponse({ body: report });
      }
      if (url === `/api/v1/queue/${ROW_ID}/history` && method === 'GET') {
        return jsonResponse({ body: historyBody() });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

  it('announces one swap and opens the newest chain from the banner', async () => {
    stubQueueWithSwaps({ sinceHours: 24, count: 1, swaps: [swapEntry()] });

    renderPage();
    deliverRows([swappedRow()]);

    expect(
      await screen.findByText('1 download trocou de torrent nas últimas 24 h — sem peers'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ver histórico' }));

    expect(await screen.findByText('Histórico de torrents')).toBeTruthy();
    expect(await screen.findByText('New torrent')).toBeTruthy();
  });

  it('summarises N swaps with the dominant reason', async () => {
    stubQueueWithSwaps({
      sinceHours: 24,
      count: 3,
      swaps: [
        swapEntry({ id: 'swap-3' }),
        swapEntry({ id: 'swap-2' }),
        swapEntry({ id: 'swap-1', reason: 'idle' }),
      ],
    });

    renderPage();
    deliverRows([swappedRow()]);

    expect(
      await screen.findByText('3 downloads trocaram de torrent nas últimas 24 h — sem peers'),
    ).toBeTruthy();
  });

  it('renders nothing at zero swaps', async () => {
    stubQueueWithSwaps({ sinceHours: 24, count: 0, swaps: [] });

    renderPage();
    deliverRows([swappedRow()]);
    await screen.findByRole('list', { name: 'Itens da fila' });

    expect(screen.queryByText('Troca de torrent')).toBeNull();
    expect(screen.queryByText(/trocou de torrent/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver histórico' })).toBeNull();
  });

  it('dismisses the banner for the session', async () => {
    stubQueueWithSwaps({ sinceHours: 24, count: 1, swaps: [swapEntry()] });

    renderPage();
    deliverRows([swappedRow()]);
    expect(await screen.findByText('Troca de torrent')).toBeTruthy();

    // The `×` closes the notice; "Dispensar" belongs to the failed row's own button.
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso' }));

    expect(screen.queryByText('Troca de torrent')).toBeNull();
    expect(screen.queryByText(/trocou de torrent/)).toBeNull();
  });
});

/**
 * T36/T38 — the player. Every row that names a torrent asks the api whether the player serves it;
 * the button only exists on `enabled:true`, the modal mounts the player *library* in a 16:9 box with
 * the answer's `{baseUrl, token, target}`, and the badge states which subtitle the api decided.
 *
 * `fetch` is the only stub here: the mount options are built from the `/playback` answer plus the
 * bundle's `VITE_PLAYER_*` fallbacks, and nothing in these tests reaches the network.
 */
describe('QueuePage — player (T36)', () => {
  const ROW_ID = 'ffffffff-0000-0000-0000-000000000001';
  const SWAPS = { sinceHours: 24, count: 0, swaps: [] };
  const PLAYBACK_URL = `/api/v1/queue/${ROW_ID}/playback`;

  const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
    enabled: true,
    mode: 'live',
    hash: 'abc123def456',
    file_index: 2,
    title: 'Yagate Kimi ni Naru - 04',
    hls_url: null,
    playerBaseUrl: '',
    playerToken: '',
    playerUrl: null,
    subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
    ...overrides,
  });

  const playingRow = (): QueueItemDTO => queueItem({ id: ROW_ID, state: 'downloading' });

  /** Serves the swaps banner (empty) and the playback route from `answers`. */
  const stubPlayer = (
    answers: (url: string) => Response | Promise<Response> | null,
  ): ReturnType<typeof vi.fn> =>
    stubApi((url, init) => {
      if (url === '/api/v1/queue/swaps?sinceHours=24') return jsonResponse({ body: SWAPS });
      // The player's reachability probe (`usePlayerLoad.ts`): these rows point at a live player.
      if (url.endsWith('/api/health')) return jsonResponse({ body: { ok: true } });
      if (url === PLAYBACK_URL && methodOf(init) === 'GET') {
        const answer = answers(url);
        if (answer !== null) return answer;
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

  /** The class list of a badge, where the kit encodes `soft`/`success`/`warning`/`neutral`. */
  const badgeClass = (label: string): string =>
    (screen.getByText(label).closest('.ui-badge') as HTMLElement | null)?.className ?? '';

  /** The mount the modal performed, once it lands (the read is asynchronous). */
  const mounted = async (): Promise<PlayerMountRecord> => {
    await waitFor(() => expect(lastPlayerMount()).not.toBeNull());
    const call = lastPlayerMount();
    if (call === null) throw new Error('the player was never mounted');
    return call;
  };

  beforeEach(() => {
    resetPlayerMounts();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('mounts the player library on the torrent, with the base and the token kept apart', async () => {
    vi.stubEnv('VITE_PLAYER_TOKEN', 'player-token-123');
    stubPlayer(() => jsonResponse({ body: playback({ playerUrl: 'https://player.lan/play' }) }));

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(await within(list).findByRole('button', { name: 'Assistir S01E01' }));

    const mount = await mounted();
    // A real box in the document, no frame: the player is this app's own subtree now.
    expect(mount.container.isConnected).toBe(true);
    expect(screen.getByRole('dialog').querySelector('iframe')).toBeNull();
    // The token never rides in the base: `mount({baseUrl, token})` takes the two apart.
    expect(mount.options.baseUrl).toBe('https://player.lan/play');
    expect(mount.options.token).toBe('player-token-123');
    expect(mount.options.target).toEqual({ kind: 'torrent', hash: 'abc123def456', index: 2 });
    expect(mount.options.autoplay).toBe(true);
    // No subtitle option: the library plays the pt-BR track the api found in the file and never
    // translates over it. The host passes nothing to turn on.
    expect('translate' in mount.options).toBe(false);

    // The subtitle the api decided for this play is the modal's headline.
    expect(badgeClass('PT-BR')).toContain('ui-badge--success');
    expect(screen.getByText('assistindo enquanto baixa')).toBeTruthy();

    // Esc closes it: the kit's modal owns the key, the page owns nothing.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('falls back to VITE_PLAYER_URL when the answer carries no player URL', async () => {
    vi.stubEnv('VITE_PLAYER_URL', 'https://player.lan/bundled');
    vi.stubEnv('VITE_PLAYER_TOKEN', 'bundle-token');
    stubPlayer(() => jsonResponse({ body: playback() }));

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(await within(list).findByRole('button', { name: 'Assistir S01E01' }));

    const mount = await mounted();
    expect(mount.options.baseUrl).toBe('https://player.lan/bundled');
    expect(mount.options.token).toBe('bundle-token');
  });

  it.each([
    ['ptbr', 'PT-BR', 'ui-badge--success'],
    ['live', 'tradução ao vivo', 'ui-badge--warning'],
    ['none', 'sem legenda', 'ui-badge--neutral'],
  ] as const)('wears the %s subtitle badge', async (state, label, tone) => {
    stubPlayer(() =>
      jsonResponse({
        body: playback({
          playerUrl: 'https://player.lan/play',
          mode: 'file',
          subtitle: {
            state,
            source: state === 'none' ? 'none' : 'embedded',
            translated: false,
            track: null,
          },
        }),
      }),
    );

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(await within(list).findByRole('button', { name: 'Assistir S01E01' }));

    await mounted();
    expect(badgeClass(label)).toContain(tone);
    expect(screen.getByText('arquivo completo')).toBeTruthy();
  });

  it('draws no button when the player is off on this stack', async () => {
    stubPlayer(() =>
      jsonResponse({ status: 503, body: { error: 'player_disabled', message: 'player disabled' } }),
    );

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    // The row is still fully rendered: the optional feature is absent, not an error banner.
    expect(within(list).getByRole('button', { name: 'Cancelar' })).toBeTruthy();
    await waitFor(() =>
      expect(within(list).queryByRole('button', { name: 'Assistir S01E01' })).toBeNull(),
    );
  });

  it('draws no button when the answer is enabled:false', async () => {
    stubPlayer(() =>
      jsonResponse({ body: playback({ enabled: false, reason: 'player desligado' }) }),
    );

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    await waitFor(() =>
      expect(within(list).queryByRole('button', { name: 'Assistir S01E01' })).toBeNull(),
    );
  });

  it('asks nothing for a row that has no video behind it yet', async () => {
    const fetchMock = stubPlayer(() => jsonResponse({ body: playback() }));

    renderPage();
    deliverRows([queueItem({ id: ROW_ID, state: 'queued' })]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    // A queued row names a torrent but the client has not started it: there is nothing to play, so
    // the row does not even ask (T36).
    expect(within(list).queryByRole('button', { name: 'Assistir S01E01' })).toBeNull();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === PLAYBACK_URL)).toHaveLength(
      0,
    );
  });

  it('spins while the play-time read is in flight, then says why it cannot open', async () => {
    let calls = 0;
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    stubPlayer(async () => {
      calls += 1;
      if (calls === 1)
        return jsonResponse({ body: playback({ playerUrl: 'https://player.lan/play' }) });
      await gate;
      return jsonResponse({ status: 503, body: { error: 'player_disabled' } });
    });

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(await within(list).findByRole('button', { name: 'Assistir S01E01' }));

    // The modal is open and honest about the wait: nothing mounted, no empty box.
    expect(await screen.findByRole('status', { name: 'Carregando player' })).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();

    await act(async () => {
      release?.();
      await gate;
    });

    expect(await screen.findByText('player não configurado neste stack')).toBeTruthy();
    expect(lastPlayerMount()).toBeNull();
  });

  it('prints the mount the modal performed (T38 evidence)', async () => {
    vi.stubEnv('VITE_PLAYER_TOKEN', 'player-token-123');
    stubPlayer(() => jsonResponse({ body: playback({ playerUrl: 'https://player.lan/play' }) }));

    renderPage();
    deliverRows([playingRow()]);

    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(await within(list).findByRole('button', { name: 'Assistir S01E01' }));
    const mount = await mounted();

    const dialog = screen.getByRole('dialog');
    console.log(`[T38] badge: ${dialog.querySelector('.ui-badge')?.textContent ?? ''}`);
    console.log(`[T38] mount: ${JSON.stringify(mount.options.target)}`);
    console.log(`[T38] host: ${mount.container.outerHTML}`);
  });
});
