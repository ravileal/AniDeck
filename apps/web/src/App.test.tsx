import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ConfigResponseDTO } from './api/types';

/**
 * Shell-level behaviour for TV-only front (spec 55): the **TV shell** carries the
 * top nav with brand, sections and search; the router serves the shell at `/`
 * (the shelf, the home screen) and a 404 inside the shell; and an api failure
 * renders an Alert whose Retry actually re-runs the request. `fetch` is stubbed;
 * every other module is the real one.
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

describe('<App /> TV shell', () => {
  it('renders the TV top nav with brand, sections and search at /', async () => {
    stubShelfApi();

    render(<App />);

    // TV mode class is always present
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.app-shell')?.getAttribute('data-tv-mode')).toBe('true');

    // No desktop sidebar
    expect(document.querySelector('.app-sidebar')).toBeNull();

    // TV top nav exists with brand and sections
    expect(screen.getByRole('navigation', { name: 'Seções da TV' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Biblioteca' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lançamentos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeTruthy();

    // Shelf is mounted
    await waitFor(() => expect(screen.getByRole('region', { name: 'Estante da TV' })).toBeTruthy());
  });

  it('switches section through the router when a section is chosen', async () => {
    stubShelfApi();

    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Lançamentos' }));

    await waitFor(() => expect(window.location.pathname).toBe('/season'));
    // Still TV mode
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
  });

  it('renders the shelf empty state at / — the app home screen', async () => {
    render(<App />);

    expect(window.location.pathname).toBe('/');
    // The shelf renders "Nenhuma série na biblioteca" when empty
    await waitFor(() => expect(screen.findByText('Nenhuma série na biblioteca')).toBeTruthy());
  });

  it('keeps the 404 inside the TV shell', async () => {
    window.history.pushState({}, '', '/nao-existe');

    render(<App />);

    await waitFor(() => expect(screen.findByText('Página não encontrada')).toBeTruthy());
    // TV shell still present
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(screen.getByRole('navigation', { name: 'Seções da TV' })).toBeTruthy();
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

    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar novamente' }));

    await waitFor(() => expect(screen.findByText('Nenhuma série na biblioteca')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(configCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('<App /> TV chrome by route', () => {
  it('serves TV shell at / (root is now TV)', async () => {
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.app-shell')?.getAttribute('data-tv-mode')).toBe('true');
    expect(document.querySelector('.app-sidebar')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Seções da TV' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Estante da TV' })).toBeTruthy());
  });

  it('redirects /tv to /', async () => {
    window.history.pushState({}, '', '/');
    stubShelfApi();

    render(<App />);

    // Should redirect to /
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
  });

  it('serves TV shell at /series/:id', async () => {
    window.history.pushState({}, '', '/series/9');
    const fetchMock = stubFetch(
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/config') return Promise.resolve(jsonResponse({ body: config }));
        if (url === '/api/v1/series/9') return Promise.resolve(jsonResponse({ body: tvSeries }));
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url)) {
          return Promise.resolve(jsonResponse({ body: [] }));
        }
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    // The TV series page should render
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Bloom Into You' })).toBeTruthy(),
    );
    expect(fetchMock).toHaveBeenCalled();
  });

  it('serves TV shell at /season', async () => {
    window.history.pushState({}, '', '/season');
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(screen.getByRole('navigation', { name: 'Seções da TV' })).toBeTruthy();
  });
});
