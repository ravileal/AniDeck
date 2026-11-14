import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ConfigDTO } from './api/types';

/**
 * Shell-level behaviour from the T7.1 acceptance: the header renders the brand and the section
 * switcher, the router serves the shell at `/` and a 404 inside the shell, and an api failure
 * renders an Alert whose Retry actually re-runs the request. `fetch` is stubbed; every other module
 * is the real one.
 *
 * The sections are the kit's `SegmentedControl`, so they are annotated as a `radiogroup` with radios
 * rather than as a `<nav>` full of links — the assertions moved with the markup, the behaviour did
 * not.
 */

const config: ConfigDTO = {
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

const checked = (name: string): string | null =>
  within(screen.getByRole('radiogroup', { name: 'Seções' }))
    .getByRole('radio', { name })
    .getAttribute('aria-checked');

/** The desktop chrome, as the DOM presents it: the kit annotates the bar with its own class. */
const hasDesktopHeader = (): boolean => document.querySelector('.ui-app-header') !== null;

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
  bannerImage: null,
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
  it('renders the brand and the section switcher in the header', async () => {
    render(<App />);

    expect(screen.getByText('anime-tracker')).toBeTruthy();
    const sections = screen.getByRole('radiogroup', { name: 'Seções' });
    expect(within(sections).getAllByRole('radio')).toHaveLength(3);
    expect(within(sections).getByRole('radio', { name: 'Biblioteca' })).toBeTruthy();
    expect(within(sections).getByRole('radio', { name: 'Fila' })).toBeTruthy();
    expect(within(sections).getByRole('radio', { name: 'Regras' })).toBeTruthy();
    // `/` is the library section, so that is the one marked on arrival.
    expect(checked('Biblioteca')).toBe('true');

    // the config chips are part of the shell, not of a screen
    await waitFor(() => expect(document.body.textContent).toContain('/animes'));
    expect(document.body.textContent).toContain('nyaa');
  });

  it('switches section through the router when a section is chosen', async () => {
    render(<App />);

    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Seções' })).getByRole('radio', {
        name: 'Fila',
      }),
    );

    await waitFor(() => expect(window.location.pathname).toBe('/queue'));
    await waitFor(() => expect(checked('Fila')).toBe('true'));
    expect(checked('Biblioteca')).toBe('false');
  });

  it('renders the library empty state at /', async () => {
    render(<App />);

    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
  });

  it('keeps the 404 inside the shell', async () => {
    window.history.pushState({}, '', '/nao-existe');

    render(<App />);

    expect(await screen.findByText('Página não encontrada')).toBeTruthy();
    expect(screen.getByText('anime-tracker')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Seções' })).toBeTruthy();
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
  it('drops the desktop header on /tv even without ?tv=1', async () => {
    window.history.pushState({}, '', '/tv');
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(document.querySelector('.app-shell')?.getAttribute('data-tv-mode')).toBe('true');
    expect(hasDesktopHeader()).toBe(false);
    expect(screen.queryByText('anime-tracker')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Seções' })).toBeNull();
    // the shelf itself is mounted — the mode did not eat the screen
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('drops it on /tv?tv=1 as well', async () => {
    window.history.pushState({}, '', '/tv?tv=1');
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(true);
    expect(hasDesktopHeader()).toBe(false);
    expect(screen.queryByText('anime-tracker')).toBeNull();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Biblioteca' })).toBeTruthy());
  });

  it('keeps the header on the desktop library at / with no query', async () => {
    stubShelfApi();

    render(<App />);

    expect(document.querySelector('.app-shell')?.classList.contains('tv-mode')).toBe(false);
    expect(hasDesktopHeader()).toBe(true);
    expect(screen.getByText('anime-tracker')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Seções' })).toBeTruthy();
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
    expect(hasDesktopHeader()).toBe(false);
    expect(screen.queryByText('anime-tracker')).toBeNull();
  });
});
