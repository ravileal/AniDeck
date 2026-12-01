import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ConfigResponseDTO } from './api/types';

/**
 * Shell-level behaviour from the T7.1 acceptance, reshelled by T48: the **sidebar** carries the
 * brand, the sections and the anime search; the router serves the shell at `/` (the library, the
 * home screen) and a 404 inside the shell; and an api failure renders an Alert whose Retry actually
 * re-runs the request. `fetch` is stubbed; every other module is the real one.
 *
 * T48 replaced the sticky `AppHeader`/`SegmentedControl` pair with the rail, so the section
 * assertions are links (`aria-current="page"`) instead of radios, and the search is inside the rail
 * — collapsed until the mouse or the keyboard opens it.
 */

const config: ConfigResponseDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa', 'tokyotosho'],
};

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

const stubFetch = (mock: ReturnType<typeof vi.fn>): ReturnType<typeof vi.fn> => {
  vi.stubGlobal('fetch', mock);
  return mock;
};

const current = (name: string): string | null =>
  screen.getByRole('link', { name }).getAttribute('aria-current');

/** The desktop chrome, as the DOM presents it: the rail is the shell's own element (T48). */
const hasSidebar = (): boolean => document.querySelector('.app-sidebar') !== null;

/** Opens the collapsed rail with its toggle so the labels, search and footer join the DOM. */
const expandSidebar = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Expandir menu lateral' }));
};

/**
 * A shelf-sized series summary and the four requests `/tv` makes. The TV screens are rendered by
 * the real routers here; only the api is stubbed, exactly like the desktop cases above.
 */
const tvSeries = {
  id: 9,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Bloom Into You',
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
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  genres: [],
  description: null,
  studios: [],
  averageScore: null,
  bannerImage: null,
  descriptionPt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const stubShelfApi = (): ReturnType<typeof vi.fn> =>
  stubFetch(
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/config') return Promise.resolve(jsonResponse({ body: config }));
      if (url === '/api/v1/series') return Promise.resolve(jsonResponse({ body: [tvSeries] }));
      if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url)) {
        return Promise.resolve(jsonResponse({ body: [] }));
      }
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }),
  );

beforeEach(() => {
  window.history.pushState({}, '', '/');
  stubFetch(
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/config') return Promise.resolve(jsonResponse({ body: config }));
      if (url === '/api/v1/series') return Promise.resolve(jsonResponse({ body: [] }));
      return Promise.reject(new Error(`unexpected request: ${url}`));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('<App /> shell', () => {
  it('renders the sidebar collapsed, with the four sections and Biblioteca current at /', async () => {
    render(<App />);

    expect(hasSidebar()).toBe(true);
    expect(screen.getByRole('link', { name: 'anime-tracker' })).toBeTruthy();
    const sections = screen.getByRole('navigation', { name: 'Seções' });
    expect(within(sections).getAllByRole('link')).toHaveLength(4);
    expect(within(sections).getByRole('link', { name: 'Temporada' })).toBeTruthy();
    // `/` is the library section, so that is the one marked on arrival.
    expect(current('Biblioteca')).toBe('page');
    expect(current('Fila')).toBeNull();

    // Collapsed by default: the search waits for the rail to open.
    expect(screen.queryByRole('combobox', { name: 'Buscar anime no AniList' })).toBeNull();
    expandSidebar();
    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();

    // the config chips are part of the shell, not of a screen
    await waitFor(() => expect(document.body.textContent).toContain('/animes'));
    expect(document.body.textContent).toContain('nyaa');
  });

  it('switches section through the router when a section is chosen', async () => {
    render(<App />);

    fireEvent.click(screen.getByRole('link', { name: 'Fila' }));

    await waitFor(() => expect(window.location.pathname).toBe('/queue'));
    await waitFor(() => expect(current('Fila')).toBe('page'));
    expect(current('Biblioteca')).toBeNull();
  });

  it('renders the library empty state at / — the app home screen', async () => {
    render(<App />);

    expect(window.location.pathname).toBe('/');
    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
    expect(current('Biblioteca')).toBe('page');
  });

  it('keeps the 404 inside the shell', async () => {
    window.history.pushState({}, '', '/nao-existe');

    render(<App />);

    expect(await screen.findByText('Página não encontrada')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'anime-tracker' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Seções' })).toBeTruthy();
  });

  it('renders an api failure with a Retry that reloads the data', async () => {
    let configCalls = 0;
    const fetchMock = stubFetch(
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/series') return Promise.resolve(jsonResponse({ body: [] }));
        if (url !== '/config') return Promise.reject(new Error(`unexpected request: ${url}`));

        configCalls += 1;
        if (configCalls === 1) {
          return Promise.resolve(
            jsonResponse({
              status: 500,
              body: {
                statusCode: 500,
                error: 'Internal Server Error',
                message: 'banco indisponível',
              },
            }),
          );
        }
        return Promise.resolve(jsonResponse({ body: config }));
      }),
    );

    render(<App />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('banco indisponível');

    // The chips live in the rail's footer: it has to be open for the successful retry to show.
    expandSidebar();

    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar novamente' }));

    await waitFor(() => expect(document.body.textContent).toContain('/animes'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(configCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalled();
  });
});

/**
 * The 10-foot chrome belongs to the locator, not to a query string. `/tv` is the shelf: opening it
 * in a browser must be enough to see what the television sees, and walking from the shelf into a
 * series keeps it. The desktop routes keep the header they always had.
 */
describe('<App /> TV chrome by route', () => {
  it('drops the desktop sidebar on /tv even without ?tv=1', async () => {
    window.history.pushState({}, '', '/tv');
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.app-shell')?.getAttribute('data-tv-mode')).toBe('true');
    expect(hasSidebar()).toBe(false);
    expect(screen.queryByRole('link', { name: 'anime-tracker' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Seções' })).toBeNull();
    // the shelf itself is mounted — the mode did not eat the screen
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('drops it on /tv?tv=1 as well', async () => {
    window.history.pushState({}, '', '/tv?tv=1');
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(hasSidebar()).toBe(false);
    expect(screen.queryByRole('link', { name: 'anime-tracker' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('keeps the sidebar on the desktop library at / with no query', async () => {
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(false);
    expect(hasSidebar()).toBe(true);
    expect(screen.getByRole('link', { name: 'anime-tracker' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Seções' })).toBeTruthy();
    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
  });

  it('stays in TV mode when opening a series from /tv', async () => {
    window.history.pushState({}, '', '/tv');
    stubShelfApi();

    render(<App />);

    const card = await waitFor(() => {
      const found = document.querySelector('[data-card-id="library:series:9"]');
      if (found === null) throw new Error('shelf card not rendered yet');
      return found;
    });

    fireEvent.click(card);

    await waitFor(() => expect(window.location.pathname).toBe('/tv/series/9'));
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(hasSidebar()).toBe(false);
    expect(screen.queryByRole('link', { name: 'anime-tracker' })).toBeNull();
  });
});

/**
 * T48 §6 — the series page keeps a still shell and a free scroll region.
 *
 * The old sticky header was the only thing pinned on this screen; now the rail is the only sticky
 * box, the search bar inside it is ordinary flow, and nothing sets `overflow: hidden` on the body
 * or a fixed height on the content column (which is what "a página rola até o fim" needs).
 */
describe('<App /> on the series page', () => {
  const detail = {
    ...tvSeries,
    episodes: [],
    relations: [],
  };

  const stubSeriesPage = (): ReturnType<typeof vi.fn> =>
    stubFetch(
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/config') return Promise.resolve(jsonResponse({ body: config }));
        if (url === '/api/v1/series/9') return Promise.resolve(jsonResponse({ body: detail }));
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );

  it('keeps the search bar out of the sticky layer and never locks the scroll', async () => {
    window.history.pushState({}, '', '/series/9');
    stubSeriesPage();

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Bloom Into You' })).toBeTruthy();
    expandSidebar();

    const input = screen.getByRole('combobox', { name: 'Buscar anime no AniList' });
    const searchPosition = getComputedStyle(input).position;
    expect(searchPosition).not.toBe('sticky');
    expect(searchPosition).not.toBe('fixed');
    // The bar itself carries no sticky/fixed style; only the rail is pinned.
    expect(input.style.position).toBe('');
    expect(getComputedStyle(screen.getByTestId('sidebar-search')).position).toBe('static');

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    expect(getComputedStyle(rail).position).toBe('sticky');

    // Nothing ate the scroll: the body is not locked and the content column is not a pinned box.
    expect(document.body.style.overflow).toBe('');
    expect(document.documentElement.style.overflow).toBe('');
    const main = document.querySelector('main.app-main') as HTMLElement;
    expect(main.style.position).toBe('');
    expect(main.style.overflow).toBe('');
    expect(main.style.height).toBe('');
  });
});
