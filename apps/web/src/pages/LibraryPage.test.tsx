import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ToastProvider } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryPage } from './LibraryPage';
import { AppSidebar } from './components/AppSidebar';
import type {
  AnimeMetadataDTO,
  EpisodeDTO,
  PlaybackDTO,
  QueueItemDTO,
  ReleaseDTO,
  SeriesDTO,
} from '../api/types';

/**
 * T7.2 acceptance, end to end through the page and the real client, updated by T20.2, T21.1,
 * T26.4, T42 and T-H7: the AniList search sits in the library header, a result **opens the
 * preview** and creates nothing, the layout switcher and the card's monitor marker are untouched,
 * and the desktop page carries one list — the library itself, without the airing cour.
 */

const yagateSeries: SeriesDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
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
};

/** A library row with its own identity: the status is the only thing these tests vary. */
const seriesFixture = (id: number, overrides: Partial<SeriesDTO> = {}): SeriesDTO => ({
  ...yagateSeries,
  id,
  anilistId: 10_000 + id,
  titleRomaji: `Série ${id}`,
  airingStatus: 'FINISHED',
  ...overrides,
});

/** The 14-series shelf the mockup counts: 1 em exibição, 11 finalizadas, 2 anunciadas. */
const shelf = (): SeriesDTO[] => [
  seriesFixture(7, {
    anilistId: 104103,
    titleRomaji: 'Yagate Kimi ni Naru',
    airingStatus: 'RELEASING',
  }),
  ...Array.from({ length: 11 }, (_, index) =>
    seriesFixture(100 + index, {
      titleRomaji: `Finalizada ${index + 1}`,
      airingStatus: 'FINISHED',
    }),
  ),
  ...Array.from({ length: 2 }, (_, index) =>
    seriesFixture(300 + index, {
      titleRomaji: `Anunciada ${index + 1}`,
      airingStatus: 'NOT_YET_RELEASED',
    }),
  ),
];

const yagateMetadata: AnimeMetadataDTO = {
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
};

const episode = (
  number: number,
  { aired, hasFile }: { aired: boolean; hasFile: boolean },
): EpisodeDTO => ({
  id: number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired,
  file: null,
  status: hasFile ? 'imported' : aired ? 'ready' : 'upcoming',
  download: null,
  pack: null,
  synthetic: false,
});

/** The detail read the mode dialog makes when it opens. */
const yagateDetail = {
  ...yagateSeries,
  episodes: [
    episode(1, { aired: true, hasFile: false }),
    episode(2, { aired: false, hasFile: false }),
  ],
  relations: [],
};

/** One accepted release, as the episode options read answers it (T49). */
const releaseFixture = (id: number, title: string): ReleaseDTO => ({
  id,
  seriesId: 7,
  indexer: 'nyaa',
  title,
  guid: `https://nyaa.test/view/${id}`,
  infoHash: 'abc123',
  size: 1_400_000_000,
  seeders: 20,
  category: 'Anime',
  parsed: {
    resolution: '1080p',
    source: 'WEB',
    codec: 'h264',
    audio: ['jpn'],
    group: 'SubsPlease',
    season: 1,
    episodes: [3],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
  },
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-11-01T00:00:00.000Z',
});

const queueItemFixture = (): QueueItemDTO =>
  ({
    id: 'c0ffee00-0000-4000-8000-000000000000',
    seriesId: 7,
    releaseId: 44,
    season: 1,
    episodes: [3],
    state: 'queued',
    queuePriority: 0,
    jumpedAt: null,
  }) as unknown as QueueItemDTO;

/** A playable answer the player's own read repeats (T49). */
const playbackFixture = (): PlaybackDTO => ({
  enabled: true,
  mode: 'live',
  hash: 'abc123',
  file_index: 0,
  title: 'Yagate Kimi ni Naru - 03',
  hls_url: null,
  playerUrl: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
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

const methodOf = (init?: RequestInit): string => (init?.method ?? 'GET').toUpperCase();

const stubApi = (
  handler: ApiHandler,
  seasonal: AnimeMetadataDTO[] = [],
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    // The side column is its own read; every test that is not about it answers an empty cour.
    if (url.startsWith('/api/v1/metadata/season'))
      return Promise.resolve(jsonResponse({ body: seasonal }));
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

/** Reports where the router currently is, so a pill's URL write can be read as a string. */
const LocationProbe = (): ReactElement => <div data-testid="location">{useLocation().search}</div>;

/**
 * The page, with the term it reads from the URL: the search field is the header's (T-H7), so the
 * tests drive the same input a reader does; the status filter travels the same way.
 */
const renderPage = (initialEntries: string[] = ['/']): ReturnType<typeof render> =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={initialEntries}>
        <LocationProbe />
        <Routes>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/anilist/:id" element={<div>prévia do anime</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

/** Answers the library read and the per-series detail that "Continuar assistindo" asks for. */
const shelfHandler =
  (library: SeriesDTO[]): ApiHandler =>
  (url, init) => {
    const method = methodOf(init);
    if (url === '/api/v1/series' && method === 'GET') return jsonResponse({ body: library });
    const detail = /^\/api\/v1\/series\/(\d+)$/u.exec(url);
    if (detail !== null && method === 'GET') {
      const match = library.find((item) => item.id === Number(detail[1]));
      return jsonResponse({
        body: { ...(match ?? yagateSeries), episodes: [], relations: [] },
      });
    }
    throw new Error(`unexpected request: ${method} ${url}`);
  };

const searchBox = (): HTMLInputElement =>
  screen.getByRole('searchbox', { name: 'Buscar na biblioteca' }) as HTMLInputElement;

const searchFor = (value: string): void => {
  fireEvent.change(searchBox(), { target: { value } });
};

const searchInput = (): HTMLInputElement => searchBox();

/** Clicks the card's marker and waits for the mode dialog with its rows. */
const openModeDialog = async (): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }));
  const dialog = await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' });
  await within(dialog).findByRole('button', { name: 'Apenas adicionar' });
  return dialog;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
/**
 * The search, the preview route and the page's own chrome: T7.2, T20.2, T42, T48.
 */
describe('LibraryPage search and shell', () => {
  it('renders AniList search results from the mocked api without opening anything', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    // The search box is part of the header toolbar: no dialog, no click.
    expect(searchBox()).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    searchFor('yagate');

    expect(await screen.findByText('Yagate Kimi ni Naru')).toBeTruthy();
    // Wait for the grid itself: the text above can also be the combobox's suggestion option.
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());
    expect(screen.getByText('Bloom Into You')).toBeTruthy();
    // The subtitle is one line: English wins over the native title when AniList has both.
    expect(screen.queryByText('やがて君になる')).toBeNull();
    // The kit splits the meta line on `·` into its own spans, so compare the cell's text.
    expect(document.querySelector('.ui-item--poster .ui-item-meta')?.textContent).toBe(
      'TV · 2018 · 13 episódios',
    );
    // T42: the result carries no add control; the verb lives on the preview page.
    expect(screen.queryByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeNull();

    const searchCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes('/api/v1/metadata/search'),
    );
    expect(searchCall?.[0]).toBe('/api/v1/metadata/search?q=yagate');
  });

  it('takes the screen with the search results instead of stacking them over the library (bug c)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage(['/?q=yagate']);

    const panel = await screen.findByText('Busca no AniList');
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());

    // The results are the screen now: the library is not painted underneath them.
    expect(panel.closest('.library-page')).not.toBeNull();
    expect(screen.queryByRole('group', { name: 'Séries acompanhadas' })).toBeNull();
    expect(screen.queryByText('Sua estante')).toBeNull();
    expect(document.querySelector('.library-main')).toBeNull();
    expect(document.querySelector('.library-season-strip')).toBeNull();
  });

  it('opens the preview when a result is clicked and never creates a series (T42)', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');

    const link = await screen.findByRole('link', { name: /Yagate Kimi ni Naru/ });
    fireEvent.click(link);

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
    // The result is "open", not "add": no dialog and no POST reached the api.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => methodOf(init) === 'POST')).toBe(false);
  });

  it('keeps the search out of the rail: the library term never leaks into the sidebar (bug b)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/?q=yagate']}>
          <AppSidebar />
          <Routes>
            <Route path="/" element={<LibraryPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expandir menu lateral' }));

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    // One search field, in the screen's own header: opening the menu must not mirror it inside.
    expect(within(rail).queryByRole('searchbox')).toBeNull();
    expect(within(rail).queryByRole('combobox')).toBeNull();
    expect(document.querySelector('[data-testid="sidebar-search"]')).toBeNull();

    const field = searchBox();
    expect(field.closest('.app-sidebar')).toBeNull();
    expect(field.value).toBe('yagate');
  });

  it('shows the header search, the layout switcher and no add control on the page', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    expect(searchBox()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adicionar anime' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adicionar à biblioteca' })).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Formato da biblioteca' })).toBeTruthy();

    // The library's own control still lives on the poster's top-right corner.
    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
  });

  it('leaves the add flow to the preview: the search has no mode rows at all (T42)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');

    await screen.findByText('Yagate Kimi ni Naru');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /Baixar tudo/ })).toBeNull();
    expect(screen.queryByText('Apenas adicionar')).toBeNull();
  });

  it('keeps exactly one loading status announced while the skeleton cells stay decorative', async () => {
    let resolveList: (response: Response) => void = () => undefined;
    const listResponse = new Promise<Response>((resolve) => {
      resolveList = resolve;
    });

    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') return listResponse;
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    const status = screen.getByRole('status', { name: 'Carregando biblioteca' });
    expect(status.querySelectorAll('li[aria-hidden="true"]').length).toBeGreaterThan(0);
    // The side column has its own load; the library announces exactly one status for its grid.
    expect(screen.getAllByRole('status', { name: 'Carregando biblioteca' })).toHaveLength(1);

    resolveList(jsonResponse({ body: [yagateSeries] }));

    expect(await screen.findByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Carregando biblioteca' })).toBeNull();
  });

  it('clears the term and the results with Escape, back to the unfiltered library', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/metadata/search')) {
        return jsonResponse({ body: [yagateMetadata] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    await screen.findByRole('group', { name: 'Séries acompanhadas' });
    searchFor('yagate');

    expect(await screen.findByText('Busca no AniList')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());

    fireEvent.keyDown(searchInput(), { key: 'Escape' });

    expect(searchInput().value).toBe('');
    expect(screen.queryByText('Busca no AniList')).toBeNull();
    // The library never left: clearing is the unfiltered state, not an empty screen.
    expect(screen.getByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
  });

  it('keeps the query and previous results when the search api fails', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [] });
      }
      if (url === '/api/v1/metadata/search?q=yagate') {
        return jsonResponse({ body: [yagateMetadata] });
      }
      if (url === '/api/v1/metadata/search?q=yagate+kimi') {
        return jsonResponse({
          status: 503,
          body: {
            statusCode: 503,
            error: 'Service Unavailable',
            message: 'AniList indisponível',
          },
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    searchFor('yagate');

    expect(await screen.findByText('Yagate Kimi ni Naru')).toBeTruthy();
    // Let the 400 ms panel search land before changing the term, so "previous results" is a real
    // grid the failing search must preserve (the 250 ms suggestion alone would not prove it).
    await waitFor(() => expect(document.querySelector('.ui-item--poster')).not.toBeNull());

    searchFor('yagate kimi');

    expect(await screen.findByText('AniList indisponível')).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(searchInput().value).toBe('yagate kimi');
  });
});

/**
 * What the shelf says about itself: the census in the header and the pills, the ?status= filter
 * and the grid's layout (T-H1, T-H2), plus the rule that the library screen carries one list.
 */
describe('LibraryPage shelf', () => {
  it('keeps the library as its own list: the airing cour is not part of the library screen (bug a)', async () => {
    const fetchMock = stubApi(shelfHandler([yagateSeries]), [yagateMetadata]);

    renderPage();

    expect(await screen.findByRole('group', { name: 'Séries acompanhadas' })).toBeTruthy();

    // "Lançando agora" belongs to /season; the library screen shows one list, its own.
    expect(screen.queryByRole('complementary', { name: 'Lançando agora' })).toBeNull();
    expect(screen.queryByText('Lançando agora')).toBeNull();
    expect(document.querySelector('.library-season-strip')).toBeNull();
    // And the library no longer reads the cour it does not paint.
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).startsWith('/api/v1/metadata/season')),
    ).toBe(false);
  });

  it('counts each status in the header and in the filter pills (T-H1, T-H2)', async () => {
    stubApi(shelfHandler(shelf()));

    renderPage();

    expect(await screen.findByRole('heading', { name: 'Biblioteca' })).toBeTruthy();
    expect(screen.getByText('1 em exibição · 11 finalizadas · 2 anunciadas')).toBeTruthy();

    const filters = await screen.findByRole('group', { name: 'Filtrar a biblioteca' });
    expect(within(filters).getAllByRole('button')).toHaveLength(4);
    expect(within(filters).getByRole('button', { name: /^Todas 14$/u })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: /^Em exibição 1$/u })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: /^Finalizadas 11$/u })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: /^Anunciadas 2$/u })).toBeTruthy();
    // No filter is applied on arrival: "Todas" is the shelf's own state.
    expect(
      within(filters)
        .getByRole('button', { name: /^Todas/u })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('spells the header counts in the singular for a one-series status (T-H1)', async () => {
    stubApi(shelfHandler([seriesFixture(101, { airingStatus: 'FINISHED' })]));

    renderPage();

    expect(await screen.findByText('0 em exibição · 1 finalizada · 0 anunciadas')).toBeTruthy();
  });

  it('shows only the chosen status in the grid when a pill is pressed (T-H2)', async () => {
    stubApi(shelfHandler(shelf()));

    renderPage();

    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Monitorar Finalizada 1' })).toBeTruthy();

    const filters = screen.getByRole('group', { name: 'Filtrar a biblioteca' });
    fireEvent.click(within(filters).getByRole('button', { name: /^Em exibição/u }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Monitorar Finalizada 1' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeTruthy();
    expect(
      within(filters)
        .getByRole('button', { name: /^Em exibição/u })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(filters)
        .getByRole('button', { name: /^Todas/u })
        .getAttribute('aria-pressed'),
    ).toBe('false');

    // "Todas" is the way back to the whole shelf.
    fireEvent.click(within(filters).getByRole('button', { name: /^Todas/u }));

    expect(await screen.findByRole('button', { name: 'Monitorar Finalizada 1' })).toBeTruthy();
  });

  it('reads ?status= on arrival and writes the pill back to the URL (T-H2)', async () => {
    stubApi(shelfHandler(shelf()));

    renderPage(['/?status=finished']);

    expect(await screen.findByRole('button', { name: 'Monitorar Finalizada 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeNull();
    const filters = screen.getByRole('group', { name: 'Filtrar a biblioteca' });
    expect(
      within(filters)
        .getByRole('button', { name: /^Finalizadas/u })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    // A new pill is a new history entry, so back/forward walks the filters.
    fireEvent.click(within(filters).getByRole('button', { name: /^Anunciadas/u }));

    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('?status=announced'),
    );
    expect(await screen.findByRole('button', { name: 'Monitorar Anunciada 1' })).toBeTruthy();

    // The unfiltered shelf is the absence of the parameter, not `status=all`.
    fireEvent.click(within(filters).getByRole('button', { name: /^Todas/u }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(''));
    expect(
      await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }),
    ).toBeTruthy();
  });

  it('names the empty filter instead of claiming the shelf is empty (T-H2)', async () => {
    stubApi(shelfHandler([seriesFixture(101, { airingStatus: 'FINISHED' })]));

    renderPage(['/?status=releasing']);

    expect(await screen.findByText('Nenhuma série em exibição')).toBeTruthy();
    expect(screen.queryByText('Nenhuma série na biblioteca')).toBeNull();
    // The way out is one click, and it is the same URL write the pills make.
    fireEvent.click(screen.getByRole('button', { name: 'Ver todas' }));

    expect(await screen.findByRole('button', { name: 'Monitorar Série 101' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(''));
  });

  it('shows the next-episode countdown on an airing card, from the page clock', async () => {
    // The countdown is genuinely relative, so the fixture and the page must share one clock: the
    // page's is frozen two hours before the episode airs, whatever day this runs on.
    const now = Date.parse('2026-11-30T12:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const nextEpisodeAt = new Date(now + 2 * 60 * 60 * 1000 + 30_000).toISOString();

    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({
          body: [
            {
              ...yagateSeries,
              airingStatus: 'RELEASING',
              nextEpisodeNumber: 5,
              nextEpisodeAt,
            },
          ],
        });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const { container } = renderPage();

    await screen.findByRole('group', { name: 'Séries acompanhadas' });
    const countdown = container.querySelector('.series-card-countdown');
    expect(countdown).not.toBeNull();
    expect(countdown?.textContent).toMatch(/^E05 em 2h( \d+min)?$/);
    expect(countdown?.getAttribute('title')).toBe(nextEpisodeAt);
  });

  it('offers Grade and Lista and applies the chosen layout to the grid', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    const { container } = renderPage();

    const switcher = await screen.findByRole('radiogroup', { name: 'Formato da biblioteca' });
    expect(within(switcher).getAllByRole('radio')).toHaveLength(2);
    expect(within(switcher).getByRole('radio', { name: 'Grade' })).toBeTruthy();
    expect(within(switcher).getByRole('radio', { name: 'Lista' })).toBeTruthy();
    // The segments are icons: the words survive only as the accessible name and the tooltip.
    expect(screen.queryByText('Grade')).toBeNull();
    expect(screen.queryByText('Lista')).toBeNull();
    // Grade is the gallery: the kit resolves its columns from the minimum width (T-H5), so the
    // class is `adaptive`, and the cover leads the cell in the poster variant.
    expect(container.querySelector('.ui-item-grid--adaptive')).not.toBeNull();
    expect(container.querySelector('.ui-item--poster')).not.toBeNull();

    // The card line keeps the three facts and spells the count short ("13 eps"), with the kit
    // drawing a real dot between the parts instead of the middot glyph alone.
    const meta = container.querySelector('.ui-item--poster .ui-item-meta');
    expect(meta?.textContent).toBe('TV · 2018 · 13 eps');
    expect(meta?.querySelectorAll('.ui-item-meta-sep')).toHaveLength(2);

    fireEvent.click(within(switcher).getByRole('radio', { name: 'Lista' }));
    expect(container.querySelector('.ui-item-grid--list')).not.toBeNull();
    expect(container.querySelector('.ui-item--poster')).toBeNull();
  });
});

/**
 * The verbs a card opens — the mode dialog, the episode grab and the removal — and the resume
 * strip above the grid (T44, T49, T53).
 */
describe('LibraryPage card actions', () => {
  it('opens the mode dialog from the card marker in both shapes, without navigating', async () => {
    const detailCalls: string[] = [];
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        detailCalls.push(url);
        return jsonResponse({ body: yagateDetail });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();

    const marker = await screen.findByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    // The marker reports the state before the dialog opens; it no longer writes on click.
    expect(marker.getAttribute('aria-pressed')).toBe('true');
    expect(marker.closest('a')).toBeNull();

    fireEvent.click(marker);
    const gridDialog = await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' });
    expect(await within(gridDialog).findByRole('button', { name: 'Baixar tudo' })).toBeTruthy();
    // T49's continue section also reads the detail on mount, so the dialog's own read is proven by
    // the dialog's content rather than by a total count of `/series/7` calls.
    expect(detailCalls.length).toBeGreaterThan(0);

    fireEvent.click(within(gridDialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The same marker, now in the list row's action slot.
    const switcher = screen.getByRole('radiogroup', { name: 'Formato da biblioteca' });
    fireEvent.click(within(switcher).getByRole('radio', { name: 'Lista' }));
    await waitFor(() => expect(document.querySelector('.ui-item-grid--list')).not.toBeNull());

    const listMarker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(listMarker.closest('.ui-item-actions')).not.toBeNull();
    fireEvent.click(listMarker);

    expect(await screen.findByRole('dialog', { name: 'Yagate Kimi ni Naru' })).toBeTruthy();
    // Still on the library: the dialog is the whole click, and neither marker navigated.
    expect(screen.getByRole('heading', { name: 'Biblioteca' })).toBeTruthy();
  });

  it('removes a series from the card menu, keeps the files and empties the grid (T49)', async () => {
    let library: SeriesDTO[] = [yagateSeries];
    const deletes: string[] = [];

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: library });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [
              {
                ...episode(1, { aired: true, hasFile: true }),
                file: {
                  id: 1,
                  episodeId: 1,
                  path: '/animes/1.mkv',
                  size: 1_500_000_000,
                  quality: null,
                  releaseGroup: null,
                  importedAt: '2026-11-01T00:00:00.000Z',
                },
              },
              {
                ...episode(2, { aired: true, hasFile: true }),
                file: {
                  id: 2,
                  episodeId: 2,
                  path: '/animes/2.mkv',
                  size: 500_000_000,
                  quality: null,
                  releaseGroup: null,
                  importedAt: '2026-11-01T00:00:00.000Z',
                },
              },
            ],
            relations: [],
          },
        });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        deletes.push(url);
        library = [];
        return jsonResponse({ body: { deletedFiles: 0 } });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    // The verb is its own menu, next to the marker — not behind it.
    const menuTrigger = await screen.findByRole('button', {
      name: 'Ações de Yagate Kimi ni Naru',
    });
    expect(menuTrigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menuTrigger);

    const menu = await screen.findByRole('menu', { name: 'Ações de Yagate Kimi ni Naru' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Remover da biblioteca' }));

    // The confirmation names the series and the two possible fates of the files before anything is
    // sent; the list-only choice is the one already selected.
    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    expect(within(dialog).getByText(/Remover "Yagate Kimi ni Naru" da biblioteca\?/)).toBeTruthy();
    expect(within(dialog).getByText(/13 episódios saem junto com a série/)).toBeTruthy();
    const keepFiles = within(dialog).getByRole('radio', {
      name: /Remover só da lista/,
    }) as HTMLInputElement;
    expect(keepFiles.checked).toBe(true);
    // The second choice carries the real count and size of what would be deleted.
    expect(within(dialog).getByText(/2 episódios, 1\.9 GB — apaga do disco/)).toBeTruthy();
    expect(deletes).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(await screen.findByText('Série removida')).toBeTruthy();
    // The disk is not part of the default: the contract's `deleteFiles=false` is spelled out, and
    // the toast says the files stayed.
    expect(deletes).toEqual(['/api/v1/series/7?deleteFiles=false']);
    expect(await screen.findByText('Yagate Kimi ni Naru · arquivos mantidos')).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeNull(),
    );
    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('unlinks the files only when the removal dialog chose the second item (T49)', async () => {
    const deletes: string[] = [];

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [
              {
                ...episode(1, { aired: true, hasFile: true }),
                file: {
                  id: 1,
                  episodeId: 1,
                  path: '/animes/1.mkv',
                  size: 1_500_000_000,
                  quality: null,
                  releaseGroup: null,
                  importedAt: '2026-11-01T00:00:00.000Z',
                },
              },
              {
                ...episode(2, { aired: true, hasFile: true }),
                file: {
                  id: 2,
                  episodeId: 2,
                  path: '/animes/2.mkv',
                  size: 500_000_000,
                  quality: null,
                  releaseGroup: null,
                  importedAt: '2026-11-01T00:00:00.000Z',
                },
              },
            ],
            relations: [],
          },
        });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        deletes.push(url);
        return jsonResponse({ body: { deletedFiles: 2 } });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remover da biblioteca' }));

    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Remover e apagar os episódios/ }));
    expect(
      (
        within(dialog).getByRole('radio', {
          name: /Remover e apagar os episódios/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    await waitFor(() => expect(deletes).toEqual(['/api/v1/series/7?deleteFiles=true']));
    // The api's answer is shown: the removal names the files it actually deleted.
    expect(await screen.findByText('Yagate Kimi ni Naru · 2 arquivos apagados')).toBeTruthy();
  });

  it('keeps the write on the page when the api refuses, with the dialog open (T44)', async () => {
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url.startsWith('/api/v1/series/7?') && method === 'DELETE') {
        return jsonResponse({
          status: 500,
          body: { statusCode: 500, error: 'internal_error', message: 'banco fora' },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remover da biblioteca' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remover da biblioteca' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover' }));

    expect(await within(dialog).findByText('banco fora')).toBeTruthy();
    // Nothing left the grid: a removal that failed must not look like one that worked.
    expect(screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' })).toBeTruthy();
  });

  it('keeps the marker on monitoring: its dialog offers no removal (T44)', async () => {
    stubApi((url, init) => {
      if (url === '/api/v1/series' && methodOf(init) === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && methodOf(init) === 'GET') {
        return jsonResponse({ body: yagateDetail });
      }
      throw new Error(`unexpected request: ${methodOf(init)} ${url}`);
    });

    renderPage();
    const dialog = await openModeDialog();

    expect(within(dialog).queryByRole('button', { name: 'Remover da lista' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Apenas adicionar' })).toBeTruthy();
  });

  it('downloads one episode from the library card with the narrowed grab (T49)', async () => {
    const queueBodies: string[] = [];
    const detail = {
      ...yagateSeries,
      episodes: [
        episode(1, { aired: true, hasFile: true }),
        episode(3, { aired: true, hasFile: false }),
      ],
      relations: [],
    };
    const release = releaseFixture(44, 'Yagate Kimi ni Naru - 03');

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({ body: detail });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        return jsonResponse({ body: [release] });
      }
      if (url === '/api/v1/queue' && method === 'POST') {
        queueBodies.push(String(init?.body));
        return jsonResponse({ body: queueItemFixture() });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Episódios' }));

    const dialog = await screen.findByRole('dialog', { name: 'Episódios de Yagate Kimi ni Naru' });
    // The episode the card offers is the one the api listed, labelled T{season} · EP{number}.
    expect(await within(dialog).findByText('T1 · EP03')).toBeTruthy();
    // An episode already in the library has nothing to download: its button is disabled.
    expect(
      (within(dialog).getByRole('button', { name: 'Baixar T1 · EP01' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Baixar T1 · EP03' }));

    expect(await within(dialog).findByText('Download na fila')).toBeTruthy();
    // The same chain the series page runs: the first approved row, narrowed to the clicked episode.
    expect(queueBodies).toEqual([JSON.stringify({ releaseId: 44, season: 1, episodes: [3] })]);
    expect(screen.queryByRole('dialog', { name: 'Yagate Kimi ni Naru' })).toBeNull();
  });

  it('names no_release and offers a fresh search instead of "não foi possível baixar" (T49)', async () => {
    let releaseReads = 0;
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [episode(3, { aired: true, hasFile: false })],
            relations: [],
          },
        });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        releaseReads += 1;
        return jsonResponse({ body: [] });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Episódios' }));
    const dialog = await screen.findByRole('dialog', { name: 'Episódios de Yagate Kimi ni Naru' });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Baixar T1 · EP03' }));

    expect(await within(dialog).findByText('Nenhum lançamento aprovado')).toBeTruthy();
    expect(within(dialog).queryByText(/não foi possível baixar/i)).toBeNull();
    const before = releaseReads;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Procurar de novo' }));
    await waitFor(() => expect(releaseReads).toBeGreaterThan(before));
    expect(await within(dialog).findByText('Nenhum lançamento aprovado')).toBeTruthy();
  });

  it('prints the api blocklist reason when the grab answers 409 release_blocked (T49)', async () => {
    const release = releaseFixture(44, 'Yagate Kimi ni Naru - 03');
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [episode(3, { aired: true, hasFile: false })],
            relations: [],
          },
        });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        return jsonResponse({ body: [release] });
      }
      if (url === '/api/v1/queue' && method === 'POST') {
        return jsonResponse({
          status: 409,
          body: { error: 'release_blocked', message: 'bloqueado por no_video_files' },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Episódios' }));
    const dialog = await screen.findByRole('dialog', { name: 'Episódios de Yagate Kimi ni Naru' });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Baixar T1 · EP03' }));

    expect(await within(dialog).findByText('Release bloqueado')).toBeTruthy();
    expect(within(dialog).getByText('bloqueado por no_video_files')).toBeTruthy();
    // A blocked hash is not a transient failure: pressing again is not offered.
    expect(within(dialog).queryByRole('button', { name: 'Procurar de novo' })).toBeNull();
  });

  it('names a download already in flight for that episode, not the queue in general (T53)', async () => {
    const release = releaseFixture(44, 'Yagate Kimi ni Naru - 03');
    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [episode(3, { aired: true, hasFile: false })],
            relations: [],
          },
        });
      }
      if (url.startsWith('/api/v1/series/7/releases')) {
        return jsonResponse({ body: [release] });
      }
      if (url === '/api/v1/queue' && method === 'POST') {
        return jsonResponse({
          status: 409,
          body: {
            error: 'already_active',
            downloadId: 'queue-live',
            state: 'downloading',
            episode: 3,
            message: 'episode 3 is already downloading',
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Episódios' }));
    const dialog = await screen.findByRole('dialog', { name: 'Episódios de Yagate Kimi ni Naru' });

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Baixar T1 · EP03' }));

    expect(await within(dialog).findByText('Este episódio já está baixando')).toBeTruthy();
    expect(within(dialog).queryByText(/não foi possível baixar/i)).toBeNull();
    // There is a download to wait for, so pressing again is not the next step.
    expect(within(dialog).queryByRole('button', { name: 'Procurar de novo' })).toBeNull();
  });

  it('opens the player of that episode from "Baixar e assistir" (T49)', async () => {
    const playback = playbackFixture();
    const watched: string[] = [];

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: {
            ...yagateSeries,
            episodes: [episode(3, { aired: true, hasFile: false })],
            relations: [],
          },
        });
      }
      if (url === '/api/v1/series/7/episodes/1/3/watch' && method === 'POST') {
        watched.push(url);
        return jsonResponse({ status: 202, body: { queueItemId: null, playback } });
      }
      if (url === '/api/v1/episodes/3/playback') {
        return jsonResponse({ body: playback });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Episódios' }));
    const dialog = await screen.findByRole('dialog', { name: 'Episódios de Yagate Kimi ni Naru' });

    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Baixar e assistir T1 · EP03' }),
    );

    expect(watched).toEqual(['/api/v1/series/7/episodes/1/3/watch']);
    // The player opens for episode 3 — not the series page and not the first episode.
    expect(await screen.findByText('Yagate Kimi ni Naru - 03')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Biblioteca' })).toBeTruthy();
  });

  it('shows the episode and progress in "Continuar assistindo" and opens that episode (T49)', async () => {
    const other: SeriesDTO = {
      ...yagateSeries,
      id: 9,
      anilistId: 9009,
      titleRomaji: 'Outra Série',
    };
    const detailFor = (id: number, episodes: EpisodeDTO[]) => ({
      ...(id === 7 ? yagateSeries : other),
      episodes,
      relations: [],
    });
    const playback = playbackFixture();

    stubApi((url, init) => {
      const method = methodOf(init);
      if (url === '/api/v1/series' && method === 'GET') {
        return jsonResponse({ body: [yagateSeries, other] });
      }
      if (url === '/api/v1/series/7' && method === 'GET') {
        return jsonResponse({
          body: detailFor(7, [
            {
              ...episode(3, { aired: true, hasFile: true }),
              progress: { positionSeconds: 420, durationSeconds: 1000, watched: false },
            },
            {
              ...episode(4, { aired: true, hasFile: true }),
              progress: { positionSeconds: 1000, durationSeconds: 1000, watched: true },
            },
          ]),
        });
      }
      if (url === '/api/v1/series/9' && method === 'GET') {
        // Progress on a file that no longer exists: it must never appear in the section.
        return jsonResponse({
          body: detailFor(9, [
            {
              ...episode(1, { aired: true, hasFile: false }),
              progress: { positionSeconds: 300, durationSeconds: 1000, watched: false },
            },
          ]),
        });
      }
      if (url === '/api/v1/episodes/3/playback') {
        return jsonResponse({ body: playback });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });

    renderPage();

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(section).getByText('Temporada 1 · Episódio 3')).toBeTruthy();
    expect(within(section).getByText('7:00 de 16:40')).toBeTruthy();
    expect(within(section).getByText('10 min restantes')).toBeTruthy();
    // The watched episode and the series whose file is gone stay out of the list.
    expect(within(section).queryByText('Temporada 1 · Episódio 4')).toBeNull();
    expect(within(section).queryByText('Outra Série')).toBeNull();

    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Continuar assistindo Yagate Kimi ni Naru Temporada 1 · Episódio 3',
      }),
    );

    expect(await screen.findByText('Yagate Kimi ni Naru - 03')).toBeTruthy();
    // The player is the episode's, and the click never navigated to the series page.
    expect(screen.getByRole('heading', { name: 'Biblioteca' })).toBeTruthy();
  });
});
