import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueuePage } from './QueuePage';
import { formatBytes } from '../api/releases';
import type { QueueItemDTO } from '../api/types';

/**
 * T7.3 acceptance for the queue screen: the 3 s poll advances a row through the state machine and
 * stops on unmount, polling pauses while the tab is hidden, and retry/cancel hit the right
 * endpoints and are disabled for the states the api would reject.
 */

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
  translation: null,
  ...overrides,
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

const flush = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

beforeEach(() => {
  setVisibility('visible');
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setVisibility('visible');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('QueuePage', () => {
  it('advances a state on the 3 s poll and stops polling on unmount', async () => {
    let queueCalls = 0;
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'GET') {
        queueCalls += 1;
        return jsonResponse({
          body: [
            queueItem({
              state: queueCalls === 1 ? 'queued' : 'downloading',
              attempts: queueCalls === 1 ? 0 : 1,
            }),
          ],
        });
      }
      // T28.4: the swap banner has its own read; it must not disturb the poll's cadence.
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ body: { sinceHours: 24, count: 0, swaps: [] } });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const view = renderPage();
    await flush();

    expect(screen.getByText('Na fila')).toBeTruthy();
    expect(queueCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(screen.getByText('Baixando')).toBeTruthy();
    expect(queueCalls).toBe(2);
    const queueFetches = fetchMock.mock.calls.filter(
      ([input, init]) => String(input) === '/api/v1/queue' && methodOf(init) === 'GET',
    );
    expect(queueFetches).toHaveLength(2);

    view.unmount();
    const callsAtUnmount = queueCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(queueCalls).toBe(callsAtUnmount);
  });

  it('pauses polling while the tab is hidden and refreshes when it becomes visible', async () => {
    setVisibility('hidden');
    let queueCalls = 0;
    stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'GET') {
        queueCalls += 1;
        return jsonResponse({ body: [queueItem({})] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    await flush();
    expect(queueCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(queueCalls).toBe(1);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(queueCalls).toBe(2);
  });

  it('states the missing translation pipeline once, above the list', async () => {
    vi.useRealTimers();
    stubApi(() =>
      jsonResponse({
        body: [
          queueItem({
            id: '11111111-2222-3333-4444-555555555551',
            translation: { status: 'skipped', at: TIMESTAMP, reason: 'not_ptbr', progress: null },
          }),
          queueItem({ id: '11111111-2222-3333-4444-555555555552' }),
        ],
      }),
    );

    renderPage();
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

  it('calls retry/cancel on the right endpoints and disables them for wrong states', async () => {
    vi.useRealTimers();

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
      if (url === '/api/v1/queue' && method === 'GET') {
        return jsonResponse({ body: [failed, downloading, imported, cancelled] });
      }
      if (url === '/api/v1/queue/aaaaaaaa-0000-0000-0000-000000000001/retry' && method === 'POST') {
        return jsonResponse({
          status: 202,
          body: { ...failed, state: 'queued', attempts: 3, lastError: null },
        });
      }
      if (
        url === '/api/v1/queue/bbbbbbbb-0000-0000-0000-000000000002/cancel' &&
        method === 'POST'
      ) {
        return jsonResponse({
          status: 202,
          body: { ...downloading, state: 'cancelled', lastError: 'cancelled_by_user' },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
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

    fireEvent.click(downloadingRow.getByRole('button', { name: 'Cancelar' }));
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
    vi.useRealTimers();
    const row = queueItem({
      state: 'imported',
      episodes: [1, 2, 3],
      files: [
        { episode: 1, name: 'Ep 01.mkv', size: 1_000, path: '/library/Ep 01.mkv' },
        { episode: 2, name: 'Ep 02.mkv', size: 2_000, path: '/library/Ep 02.mkv' },
        { episode: 3, name: 'Ep 03.mkv', size: 3_000, path: '/library/Ep 03.mkv' },
      ],
    });
    stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [row] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    const list = await screen.findByRole('list', { name: 'Itens da fila' });

    expect(within(list).getByText('S01E01-E03')).toBeTruthy();
    expect(within(list).getByText('Ep 01.mkv')).toBeTruthy();
    expect(within(list).getByText('Ep 03.mkv')).toBeTruthy();
    // Three placed files read as 6 kB, not as the 1.2 GB the pack was announced at.
    expect(within(list).getByText(formatBytes(6_000))).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });

  it('lists the pack files, toggles a switch and publishes the selection', async () => {
    vi.useRealTimers();

    const row = queueItem({ state: 'downloading' });
    const fetchMock = stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue' && method === 'GET') return jsonResponse({ body: [row] });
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
    vi.useRealTimers();
    stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [queueItem({})] });
      }
      if (url === '/api/v1/queue/swaps?sinceHours=24') {
        return jsonResponse({ status: 500, body: { error: 'boom', message: 'boom' } });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    expect(await screen.findByRole('list', { name: 'Itens da fila' })).toBeTruthy();
    expect(screen.queryByText('Troca de torrent')).toBeNull();
  });

  it('shows the empty state when the GET answers before Transmission has the metadata', async () => {
    vi.useRealTimers();

    const row = queueItem({ state: 'downloading' });
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/queue' && method === 'GET') return jsonResponse({ body: [row] });
      if (url === `/api/v1/queue/${row.id}/files` && method === 'GET') {
        return jsonResponse({ body: [] });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    const list = await screen.findByRole('list', { name: 'Itens da fila' });
    fireEvent.click(within(list).getByRole('button', { name: 'Arquivos' }));

    expect(await screen.findByText('Nenhum arquivo no torrent')).toBeTruthy();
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
      if (url === '/api/v1/queue' && method === 'GET') {
        return jsonResponse({ body: [swappedRow()] });
      }
      if (url === '/api/v1/queue/swaps?sinceHours=24' && method === 'GET') {
        return jsonResponse({ body: report });
      }
      if (url === `/api/v1/queue/${ROW_ID}/history` && method === 'GET') {
        return jsonResponse({ body: historyBody() });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

  it('announces one swap and opens the newest chain from the banner', async () => {
    vi.useRealTimers();
    stubQueueWithSwaps({ sinceHours: 24, count: 1, swaps: [swapEntry()] });

    renderPage();

    expect(
      await screen.findByText('1 download trocou de torrent nas últimas 24 h — sem peers'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Ver histórico' }));

    expect(await screen.findByText('Histórico de torrents')).toBeTruthy();
    expect(await screen.findByText('New torrent')).toBeTruthy();
  });

  it('summarises N swaps with the dominant reason', async () => {
    vi.useRealTimers();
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

    expect(
      await screen.findByText('3 downloads trocaram de torrent nas últimas 24 h — sem peers'),
    ).toBeTruthy();
  });

  it('renders nothing at zero swaps', async () => {
    vi.useRealTimers();
    stubQueueWithSwaps({ sinceHours: 24, count: 0, swaps: [] });

    renderPage();
    await screen.findByRole('list', { name: 'Itens da fila' });

    expect(screen.queryByText('Troca de torrent')).toBeNull();
    expect(screen.queryByText(/trocou de torrent/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver histórico' })).toBeNull();
  });

  it('dismisses the banner for the session', async () => {
    vi.useRealTimers();
    stubQueueWithSwaps({ sinceHours: 24, count: 1, swaps: [swapEntry()] });

    renderPage();
    expect(await screen.findByText('Troca de torrent')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }));

    expect(screen.queryByText('Troca de torrent')).toBeNull();
    expect(screen.queryByText(/trocou de torrent/)).toBeNull();
  });
});
