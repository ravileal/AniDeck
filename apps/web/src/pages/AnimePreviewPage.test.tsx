import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnimePreviewPage } from './AnimePreviewPage';
import type { AnimePreviewDTO, AnimeRelationDTO, SeriesDTO } from '../api/types';

/**
 * T9.16 acceptance for the AniList preview screen: an untracked entry offers "add" (never
 * "delete"), a tracked one opens the library, every relation stays inside the app, and the 404/502
 * states are distinct screens. The api is stubbed at `fetch`, exactly like `SeriesPage.test.tsx`.
 */

const relation = (overrides: Partial<AnimeRelationDTO>): AnimeRelationDTO => ({
  relationType: 'SEQUEL',
  anilistId: 2001,
  malId: null,
  titleRomaji: 'Bloom Into You',
  titleEnglish: null,
  format: 'TV',
  year: 2018,
  status: 'FINISHED',
  coverImage: null,
  ...overrides,
});

const preview = (overrides: Partial<AnimePreviewDTO> = {}): AnimePreviewDTO => ({
  anilistId: 2002,
  malId: 114417,
  titleRomaji: 'Bloom Into You 0',
  titleEnglish: 'Bloom Into You Zero',
  titleNative: 'やがて君になる 0',
  synonyms: ['Yagate 0', 'Bloom Zero'],
  format: 'TV',
  year: 2020,
  episodesTotal: 12,
  status: 'FINISHED',
  coverImage: 'https://cdn.example/2002.jpg',
  bannerImage: null,
  airDates: {},
  trackedSeriesId: null,
  relations: [
    relation({ relationType: 'SEQUEL', anilistId: 2001, titleRomaji: 'Bloom Into You' }),
    relation({
      relationType: 'PREQUEL',
      anilistId: 2003,
      titleRomaji: 'Bloom Into You -1',
      year: 2019,
    }),
  ],
  ...overrides,
});

const trackedSeries = (overrides: Partial<SeriesDTO> = {}): SeriesDTO => ({
  id: 9,
  anilistId: 2001,
  malId: null,
  titleRomaji: 'Bloom Into You',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes/Bloom Into You',
  monitored: true,
  autoDownload: false,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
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

/** Route target that proves the page navigated after a successful add. */
function SeriesTarget(): ReactElement {
  const params = useParams<{ id: string }>();
  return <div>Série {params.id} na biblioteca</div>;
}

const renderPage = (anilistId = '2002'): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/anilist/${anilistId}`]}>
        <Routes>
          <Route path="/anilist/:anilistId" element={<AnimePreviewPage />} />
          <Route path="/series/:id" element={<SeriesTarget />} />
          <Route path="/" element={<div>Biblioteca</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

/** Default handler: one preview payload plus the library read the relation edges need. */
const pageHandler =
  (entry: AnimePreviewDTO, library: SeriesDTO[] = []) =>
  (url: string, init?: RequestInit): Response => {
    const method = methodOf(init);
    if (url === '/api/v1/metadata/anilist/2002' && method === 'GET') {
      return jsonResponse({ body: entry });
    }
    if (url === '/api/v1/series' && method === 'GET') return jsonResponse({ body: library });
    throw new Error(`unexpected request: ${method} ${url}`);
  };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AnimePreviewPage', () => {
  it('renders an untracked entry with its cover, titles, synonyms and in-app relations', async () => {
    const fetchMock = stubApi(pageHandler(preview(), [trackedSeries()]));
    const { container } = renderPage();

    expect(await screen.findByRole('heading', { name: 'Bloom Into You 0' })).toBeTruthy();
    expect(screen.getByText('2020 · TV · 12 episódios')).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://cdn.example/2002.jpg',
    );
    expect(screen.getByText('やがて君になる 0')).toBeTruthy();
    expect(screen.getByText('Bloom Into You Zero')).toBeTruthy();
    expect(screen.getByText('Yagate 0')).toBeTruthy();
    expect(screen.getByText('Bloom Zero')).toBeTruthy();

    // The tracked sequel opens the local page; the untracked prequel opens another preview.
    expect(screen.getByRole('link', { name: 'Bloom Into You' }).getAttribute('href')).toBe(
      '/series/9',
    );
    expect(screen.getByRole('link', { name: 'Bloom Into You -1' }).getAttribute('href')).toBe(
      '/anilist/2003',
    );
    expect(screen.getByText('Sequência:')).toBeTruthy();
    expect(screen.getByText('Predecessora:')).toBeTruthy();

    // The one action is "add": no delete/exclude anywhere on this screen.
    expect(screen.getByRole('button', { name: 'Adicionar à biblioteca' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Excluir|Remover/ })).toBeNull();
    expect(screen.queryByText(/Excluir|Remover da biblioteca/)).toBeNull();

    // No link leaves the tracker.
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')?.startsWith('/')).toBe(true);
    }

    const previewCall = fetchMock.mock.calls.find(([input]) =>
      String(input).startsWith('/api/v1/metadata/anilist/'),
    );
    expect(previewCall?.[0]).toBe('/api/v1/metadata/anilist/2002');
  });

  it('opens the mode dialog without creating anything, and closing creates nothing (T42)', async () => {
    const fetchMock = stubApi((url, init) => pageHandler(preview())(url, init));

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Adicionar à biblioteca' }));

    // The click only opens the decision: nothing was created yet.
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar Bloom Into You 0' });
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input) === '/api/v1/series' && methodOf(init) === 'POST',
      ),
    ).toBe(false);
    // A FINISHED entry has no next episode to follow: the sweep and the bookmark remain.
    expect(within(dialog).getByRole('button', { name: 'Baixar tudo' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Baixar e acompanhar' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(
      fetchMock.mock.calls.some(
        ([input, init]) => String(input) === '/api/v1/series' && methodOf(init) === 'POST',
      ),
    ).toBe(false);
  });

  it.each([
    ['Baixar tudo e acompanhar', 'all'],
    ['Baixar e acompanhar', 'future'],
    ['Apenas adicionar', 'none'],
  ])('posts {anilistId, mode: %s} after picking %s and navigates', async (label, mode) => {
    const fetchMock = stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'POST') {
        return jsonResponse({ status: 201, body: trackedSeries({ id: 8, anilistId: 2002 }) });
      }
      return pageHandler(preview({ status: 'RELEASING' }))(url, init);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Adicionar à biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar Bloom Into You 0' });
    fireEvent.click(within(dialog).getByRole('button', { name: label }));

    expect(await screen.findByText('Série 8 na biblioteca')).toBeTruthy();
    const post = fetchMock.mock.calls.find(
      ([input, init]) => String(input) === '/api/v1/series' && methodOf(init) === 'POST',
    );
    expect(post?.[1]?.body).toBe(JSON.stringify({ anilistId: 2002, mode }));
  });

  it('waits for the picked mode to resolve before leaving, showing Adicionando…', async () => {
    let releasePost: () => void = () => undefined;
    const postGate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });

    stubApi(async (url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'POST') {
        await postGate;
        return jsonResponse({ status: 201, body: trackedSeries({ id: 8, anilistId: 2002 }) });
      }
      return pageHandler(preview())(url, init);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Adicionar à biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar Bloom Into You 0' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apenas adicionar' }));

    const pending = (await screen.findByRole('button', {
      name: 'Adicionando…',
    })) as HTMLButtonElement;
    expect(pending.disabled).toBe(true);

    releasePost();

    expect(await screen.findByText('Série 8 na biblioteca')).toBeTruthy();
  });

  it('opens a tracked entry in the library and offers no add button', async () => {
    stubApi(pageHandler(preview({ trackedSeriesId: 9 }), [trackedSeries()]));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Bloom Into You 0' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir na biblioteca' }).getAttribute('href')).toBe(
      '/series/9',
    );
    expect(screen.queryByRole('button', { name: 'Adicionar à biblioteca' })).toBeNull();
  });

  it('shows Anime não encontrado for a 404', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/metadata/anilist/2002' && method === 'GET') {
        return jsonResponse({ status: 404, body: { error: 'anilist_not_found' } });
      }
      if (url === '/api/v1/series' && method === 'GET') return jsonResponse({ body: [] });
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    expect(await screen.findByText('Anime não encontrado')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adicionar à biblioteca' })).toBeNull();
  });

  it('shows the AniList outage alert and retries with the same id', async () => {
    let attempts = 0;
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/metadata/anilist/2002' && method === 'GET') {
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ status: 502, body: { error: 'anilist_unavailable' } })
          : jsonResponse({ body: preview() });
      }
      if (url === '/api/v1/series' && method === 'GET') return jsonResponse({ body: [] });
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    expect(await screen.findByText('Não foi possível carregar o anime')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByRole('heading', { name: 'Bloom Into You 0' })).toBeTruthy();
    await waitFor(() => expect(attempts).toBe(2));
  });

  it('keeps the add button usable and shows the api message when the add fails', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'POST') {
        return jsonResponse({
          status: 409,
          body: { error: 'already_tracked', message: 'Já está na biblioteca' },
        });
      }
      return pageHandler(preview())(url, init);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Adicionar à biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adicionar Bloom Into You 0' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apenas adicionar' }));

    expect(await screen.findByText('Já está na biblioteca')).toBeTruthy();
    const button = screen.getByRole('button', {
      name: 'Adicionar à biblioteca',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(screen.queryByText('Série 8 na biblioteca')).toBeNull();
  });

  it('prints the AniList synopsis on the preview (T41)', async () => {
    stubApi(
      pageHandler(preview({ description: 'Sequel to Tokyo Revengers: Tenjiku-hen.' }), [
        trackedSeries(),
      ]),
    );

    renderPage();

    expect((await screen.findByTestId('preview-synopsis')).textContent).toBe(
      'Sequel to Tokyo Revengers: Tenjiku-hen.',
    );
  });

  it('omits missing header parts instead of printing null', async () => {
    stubApi(
      pageHandler(preview({ year: null, format: null, episodesTotal: 1 }), [trackedSeries()]),
    );

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Bloom Into You 0' })).toBeTruthy();
    expect(screen.getByText('1 episódio')).toBeTruthy();
    expect(screen.queryByText(/null/)).toBeNull();
  });
});
