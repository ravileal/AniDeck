import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReleaseTable } from './ReleaseTable';
import type { ParsedReleaseDTO, ReleaseDTO } from '../../api/types';

/**
 * T7.3 acceptance for the release table: rejected rows stay visible with their reason and a muted
 * style, the grab posts exactly `{releaseId}`, the success toast links to `/queue`, and a 409
 * `release_blocked` surfaces the api's reason instead of a generic toast.
 */

const parsed: ParsedReleaseDTO = {
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [1],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.94,
};

const release = (overrides: Partial<ReleaseDTO>): ReleaseDTO => ({
  id: 42,
  seriesId: 7,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
  guid: 'guid-42',
  infoHash: 'abc123',
  size: 1_500_000_000,
  seeders: 18,
  category: '1_2',
  parsed,
  score: 87,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['ptbr_signal'],
  publishedAt: null,
  fetchedAt: '2026-10-30T03:00:00.000Z',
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

const renderTable = (
  releases: ReleaseDTO[],
  options: { episodeHasFile?: boolean } = {},
): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/series/7']}>
        <ReleaseTable releases={releases} episodeHasFile={options.episodeHasFile ?? false} />
      </MemoryRouter>
    </ToastProvider>,
  );

/** One queued item as `POST /api/v1/queue` answers it. */
const queueItem = {
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1],
  state: 'queued',
  attempts: 0,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
};

/** Handler that accepts every `POST /api/v1/queue`, so a test can count the grabs. */
const acceptingHandler =
  () =>
  (url: string, init?: RequestInit): Response => {
    if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
      return jsonResponse({ status: 202, body: queueItem });
    }
    throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
  };

/** Every `POST /api/v1/queue` the table made, with its parsed body. */
const grabs = (fetchMock: ReturnType<typeof vi.fn>): { releaseId: number }[] =>
  fetchMock.mock.calls
    .filter(([input, init]) => String(input) === '/api/v1/queue' && methodOf(init) === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)) as { releaseId: number });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ReleaseTable', () => {
  it('renders rejected rows with the reason and a muted title', () => {
    const rejected = release({
      id: 43,
      title: 'Yagate Kimi ni Naru - 01 [CAMRip]',
      verdict: 'rejected',
      score: -10,
      rejectedReason: 'rejected_term:camrip',
    });

    renderTable([release({}), rejected]);

    const rejectedTitle = screen.getByText('Yagate Kimi ni Naru - 01 [CAMRip]');
    expect(rejectedTitle).toBeTruthy();
    expect(screen.getByText('Contém termo descartado: camrip')).toBeTruthy();
    expect(screen.getByText('Rejeitado')).toBeTruthy();
    expect((rejectedTitle as HTMLElement).style.opacity).toBe('0.72');

    // Only the accepted row is grabbable; the rejected one stays visible but has no action.
    expect(screen.getAllByRole('button', { name: 'Baixar' })).toHaveLength(1);
  });

  it('renders the PT-BR sentence for a known rejected reason code', () => {
    const pack = release({
      id: 45,
      title: 'Yagate Kimi ni Naru S01 Complete [1080p][PT-BR]',
      verdict: 'rejected',
      rejectedReason: 'episode_pack',
    });

    renderTable([pack]);

    expect(screen.getByText('Pacote completo, não é este episódio')).toBeTruthy();
  });

  it('falls back to the raw code for an unknown rejected reason', () => {
    const unknown = release({
      id: 46,
      title: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      verdict: 'unsure',
      rejectedReason: 'some_future_code',
    });

    renderTable([unknown]);

    expect(screen.getByText('some_future_code')).toBeTruthy();
  });

  it('posts {releaseId} and toasts a link to the queue', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
        return jsonResponse({
          status: 202,
          body: {
            id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
            seriesId: 7,
            releaseId: 42,
            season: 1,
            episodes: [1],
            state: 'queued',
            attempts: 0,
            lastError: null,
            createdAt: '2026-10-30T03:00:00.000Z',
            updatedAt: '2026-10-30T03:00:00.000Z',
          },
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderTable([release({})]);
    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));

    expect(await screen.findByText('Download na fila')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Ver fila' });
    expect(link.getAttribute('href')).toBe('/queue');

    const post = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/queue' && methodOf(init) === 'POST',
    );
    expect(post).toBeTruthy();
    expect(post?.[1]?.body).toBe(JSON.stringify({ releaseId: 42 }));
  });

  it('shows the reason on a 409 release_blocked without a success toast', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/queue' && methodOf(init) === 'POST') {
        return jsonResponse({
          status: 409,
          body: {
            statusCode: 409,
            error: 'release_blocked',
            message: 'info_hash bloqueado: target_exists',
          },
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderTable([release({})]);
    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));

    expect(await screen.findByText('Release bloqueado')).toBeTruthy();
    expect(screen.getByText('info_hash bloqueado: target_exists')).toBeTruthy();
    expect(screen.queryByText('Download na fila')).toBeNull();
  });

  it('formats sizes and subtitle/verdict metadata from the API payload', () => {
    renderTable([
      release({}),
      release({
        id: 44,
        indexer: 'tokyotosho',
        title: 'Yagate Kimi ni Naru - 01 [720p][Multi-Subs]',
        size: 1024,
        seeders: 3,
        parsed: { ...parsed, resolution: '720p', group: null, subs: 'multi' },
        verdict: 'unsure',
        score: 20,
      }),
    ]);

    expect(screen.getByText('1.4 GB')).toBeTruthy();
    expect(screen.getByText('1.0 KB')).toBeTruthy();
    expect(screen.getByText('PT-BR')).toBeTruthy();
    expect(screen.getByText('Multi')).toBeTruthy();
    expect(screen.getByText('Em dúvida')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Lançamentos' })).toBeTruthy();
  });

  it('shows the scorer points in the Pontos column without re-sorting rows', () => {
    renderTable([
      release({ id: 42, score: 87 }),
      release({
        id: 43,
        title: 'Yagate Kimi ni Naru - 01 [CAMRip]',
        score: -10,
        verdict: 'rejected',
        rejectedReason: 'rejected_term:camrip',
      }),
    ]);

    expect(screen.getByText('Pontos')).toBeTruthy();

    const table = screen.getByRole('table', { name: 'Lançamentos' });
    const rows = within(table).getAllByRole('row');
    // Header first, then the API order: accepted 87 stays above the rejected -10.
    expect(within(rows[1] as HTMLElement).getByText('87')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('-10')).toBeTruthy();
  });
});

describe('ReleaseTable — replacing a file (T9.19)', () => {
  it('Baixar grabs immediately while the episode has no file', async () => {
    const fetchMock = stubApi(acceptingHandler());

    renderTable([release({})], { episodeHasFile: false });
    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));

    expect(await screen.findByText('Download na fila')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(grabs(fetchMock)).toEqual([{ releaseId: 42 }]);
  });

  it('Baixar on an episode with a file asks first, and Cancelar grabs nothing', async () => {
    const fetchMock = stubApi(acceptingHandler());

    renderTable([release({})], { episodeHasFile: true });

    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Substituir arquivo')).toBeTruthy();
    expect(
      screen.getByText(
        'O episódio já tem um arquivo importado. Baixar "Yagate Kimi ni Naru - 01 [1080p][PT-BR]" e deixar o importador substituir o arquivo atual?',
      ),
    ).toBeTruthy();
    expect(grabs(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(grabs(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Baixar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Substituir' }));

    expect(await screen.findByText('Download na fila')).toBeTruthy();
    expect(grabs(fetchMock)).toEqual([{ releaseId: 42 }]);
  });

  it('Baixar melhor lançamento grabs the first accepted row of the API order', async () => {
    const fetchMock = stubApi(acceptingHandler());

    renderTable([
      release({ id: 42, score: 87 }),
      release({
        id: 43,
        title: 'Yagate Kimi ni Naru - 01 [720p][PT-BR]',
        score: 51,
        parsed: { ...parsed, resolution: '720p' },
        seeders: 4,
      }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Baixar melhor lançamento' }));

    expect(await screen.findByText('Download na fila')).toBeTruthy();
    expect(grabs(fetchMock)).toEqual([{ releaseId: 42 }]);
  });

  it('disables Baixar melhor lançamento when every row is rejected', () => {
    stubApi(acceptingHandler());

    renderTable([
      release({
        id: 43,
        title: 'Yagate Kimi ni Naru - 01 [CAMRip]',
        verdict: 'rejected',
        score: -10,
        rejectedReason: 'rejected_term:camrip',
      }),
      release({ id: 44, verdict: 'rejected', score: -3, rejectedReason: 'episode_pack' }),
    ]);

    const best = screen.getByRole('button', {
      name: 'Baixar melhor lançamento',
    }) as HTMLButtonElement;
    expect(best.disabled).toBe(true);
  });

  it('Baixar melhor lançamento also asks before replacing a file', async () => {
    const fetchMock = stubApi(acceptingHandler());

    renderTable([release({})], { episodeHasFile: true });

    fireEvent.click(screen.getByRole('button', { name: 'Baixar melhor lançamento' }));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Substituir arquivo')).toBeTruthy();
    expect(grabs(fetchMock)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Substituir' }));

    expect(await screen.findByText('Download na fila')).toBeTruthy();
    expect(grabs(fetchMock)).toEqual([{ releaseId: 42 }]);
  });
});
