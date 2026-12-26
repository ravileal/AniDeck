import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../routes';
import { TvDetailShell } from './TvDetailShell';
import { TvSeasonPage } from './TvSeasonPage';
import { TvShelfPage } from './TvShelfPage';
import { resetTvSplashForTests, TvShellPage } from './TvShellPage';

/**
 * Spec 74 — the settings backdrop on the TV shell screens.
 *
 * The layer is decorative and single: one fixed div inside `.tv-shell`, after the splash, outside
 * the masked scroller and above nothing (z-index -1). `/logs` is the canonical screen and keeps its
 * own unblurred shell background, so it must never mount this layer. The anime detail/preview/play
 * screens own their backdrops and are pinned as negatives.
 */

const BACKDROP = '[data-testid="tv-settings-backdrop"]';
const DYNAMIC_BACKDROP =
  '.tv-focus-backdrop, .tv-shelf-backdrop, .tv-season-backdrop, ' +
  '[data-testid="tv-focus-backdrop"], [data-testid="tv-season-focus-backdrop"]';
const backdrops = (): NodeListOf<HTMLElement> => document.querySelectorAll<HTMLElement>(BACKDROP);
const dynamicBackdrops = (): NodeListOf<HTMLElement> =>
  document.querySelectorAll<HTMLElement>(DYNAMIC_BACKDROP);

const readLocal = (candidates: string[]): string => {
  const found = candidates
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return found === undefined ? '' : readFileSync(found, 'utf8');
};

const jsonResponse = (body: unknown, headers: Record<string, string> = {}): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    text: async () => JSON.stringify(body),
    json: async () => body,
  }) as unknown as Response;

/**
 * The fixed settings backdrop is the effective background on the shell screens: one layer, visible
 * (no hiding style), and no dynamic per-anime backdrop node in the DOM — neither visible with
 * `opacity > 0`/`data-visible=true` nor hidden behind a z-index workaround.
 */
const expectFixedBackdropOnly = (): HTMLElement => {
  expect(backdrops()).toHaveLength(1);
  const backdrop = backdrops()[0]!;
  expect(backdrop.hidden).toBe(false);
  expect(backdrop.getAttribute('aria-hidden')).toBe('true');
  expect(backdrop.style.display).not.toBe('none');
  expect(backdrop.style.visibility).not.toBe('hidden');
  expect(backdrop.style.opacity === '' ? '1' : backdrop.style.opacity).not.toBe('0');
  expect(backdrop.style.backgroundImage).toBe('');
  expect(dynamicBackdrops()).toHaveLength(0);
  return backdrop;
};

const renderAt = (route: string): void => {
  render(
    <MemoryRouter initialEntries={[route]}>
      <AppRoutes />
    </MemoryRouter>,
  );
};

beforeEach(() => {
  resetTvSplashForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the settings backdrop on the shell screens', () => {
  it('paints one decorative layer on / before, during and after the library answer', async () => {
    let resolveFetch: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolvePromise) => {
            resolveFetch = resolvePromise;
          }),
      ),
    );
    renderAt('/');

    // ANTES (loading): the layer is there before any data, right after the splash.
    const backdrop = expectFixedBackdropOnly();
    const shell = document.querySelector('.tv-shell')!;
    expect(backdrop.parentElement).toBe(shell);
    expect(shell.firstElementChild?.hasAttribute('data-tv-splash')).toBe(true);
    expect(shell.firstElementChild?.nextElementSibling).toBe(backdrop);
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');
    expect(backdrop.getAttribute('role')).toBeNull();
    expect(backdrop.textContent).toBe('');
    expect(backdrop.querySelectorAll('a, button, input, [tabindex]')).toHaveLength(0);
    expect(backdrop.closest('.tv-home')).toBeNull();
    expect(backdrop.closest('.tv-topnav')).toBeNull();
    expect(document.querySelector('[data-tv-loading]')).not.toBeNull();
    expect(shell.classList.contains('tv-shell--logs')).toBe(false);

    // DURANTE → DEPOIS (resposta vazia): the empty state paints and the layer stays single.
    resolveFetch(jsonResponse([]));
    await screen.findByText(/Nada por aqui ainda/);
    expect(document.querySelector('[data-tv-loading]')).toBeNull();
    expectFixedBackdropOnly();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the layer on the library error state (degraded data)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('falha de rede'))),
    );
    renderAt('/');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Não foi possível carregar a biblioteca');
    expectFixedBackdropOnly();
    expect(document.querySelector('.tv-shell')!.classList.contains('tv-shell--logs')).toBe(false);
  });

  it('keeps the fixed backdrop as the effective background on / with data and a focused banner card', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/series') {
          return Promise.resolve(
            jsonResponse([
              {
                id: 1,
                anilistId: 101,
                malId: null,
                titleRomaji: 'Anime com capa',
                titleEnglish: null,
                titleNative: null,
                synonyms: [],
                format: 'TV',
                year: 2020,
                episodesTotal: 12,
                season: 1,
                rootFolder: '/animes',
                monitored: true,
                autoDownload: true,
                airingStatus: 'FINISHED',
                nextEpisodeNumber: null,
                nextEpisodeAt: null,
                coverImage: 'http://art.local/cover-anime.jpg',
                bannerImage: 'http://art.local/banner-anime.jpg',
                genres: [],
                description: null,
                studios: [],
                averageScore: null,
                descriptionPt: null,
                createdAt: '2026-10-30T03:00:00.000Z',
              },
            ]),
          );
        }
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );
    render(
      <MemoryRouter initialEntries={['/']}>
        <TvShellPage>
          <TvShelfPage gridColumns={2} />
        </TvShellPage>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(document.querySelectorAll('[data-tv-card]').length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-tv-card][data-focused="true"]')).not.toBeNull(),
    );
    expectFixedBackdropOnly();
    // Negative: no anime art became a background layer on the shell screen.
    expect(
      document.querySelector('[style*="banner-anime.jpg"], [style*="cover-anime.jpg"]'),
    ).toBeNull();
  });

  it('keeps the layer on /season while loading and after the season read fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('falha de rede'))),
    );
    renderAt('/season');

    // ANTES: loading state of the season screen.
    await waitFor(() => expect(document.querySelector('[data-tv-loading]')).not.toBeNull());
    const backdrop = expectFixedBackdropOnly();
    expect(backdrop.closest('.tv-home')).toBeNull();
    expect(backdrop.parentElement).toBe(document.querySelector('.tv-shell'));

    // DEPOIS: the failed read paints a status/alert and the backdrop is still the same single layer.
    await waitFor(() => expect(document.querySelector('[data-tv-loading]')).toBeNull());
    expect(document.querySelector('[role="alert"], .tv-home-status')).not.toBeNull();
    expectFixedBackdropOnly();
    expect(backdrops()[0]!.closest('.tv-home')).toBeNull();
  });

  it('keeps the layer on /season before, during and after an empty season answer', async () => {
    let resolveSeason: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metadata/season')) {
          return new Promise<Response>((resolvePromise) => {
            resolveSeason = resolvePromise;
          });
        }
        if (url === '/api/v1/series') return Promise.resolve(jsonResponse([]));
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );
    renderAt('/season');

    // ANTES: loading of the season screen, still the single fixed layer.
    await waitFor(() => expect(document.querySelector('[data-tv-loading]')).not.toBeNull());
    expectFixedBackdropOnly();
    expect(screen.queryByText('Nenhum anime nesta temporada.')).toBeNull();

    // DURANTE/DEPOIS: the empty answer paints the status and keeps the fixed layer only.
    resolveSeason(jsonResponse([], { 'x-season-has-next': 'false' }));
    const status = await screen.findByText('Nenhum anime nesta temporada.');
    expect(status.getAttribute('role')).toBe('status');
    expect(document.querySelector('[data-tv-loading]')).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expectFixedBackdropOnly();
  });

  it('keeps the fixed backdrop as the effective background on /season with posters and ring focus', async () => {
    const entries = [
      {
        anilistId: 1001,
        malId: null,
        titleRomaji: 'Anime 0',
        titleEnglish: null,
        titleNative: null,
        synonyms: [],
        format: 'TV',
        year: 2026,
        episodesTotal: 12,
        status: 'RELEASING',
        coverImage: 'http://art.local/season-c1.jpg',
        bannerImage: 'http://art.local/season-b1.jpg',
        airDates: {},
        relations: [],
      },
      {
        anilistId: 1002,
        malId: null,
        titleRomaji: 'Anime 1',
        titleEnglish: null,
        titleNative: null,
        synonyms: [],
        format: 'TV',
        year: 2026,
        episodesTotal: 12,
        status: 'RELEASING',
        coverImage: 'http://art.local/season-c2.jpg',
        bannerImage: 'http://art.local/season-b2.jpg',
        airDates: {},
        relations: [],
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/metadata/season')) {
          return Promise.resolve(jsonResponse(entries, { 'x-season-has-next': 'false' }));
        }
        if (url === '/api/v1/series') return Promise.resolve(jsonResponse([]));
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );
    render(
      <MemoryRouter initialEntries={['/season']}>
        <TvShellPage>
          <TvSeasonPage gridColumns={2} />
        </TvShellPage>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(document.querySelectorAll('[data-tv-card]').length).toBeGreaterThan(0),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-tv-card][data-focused="true"]')).not.toBeNull(),
    );
    expectFixedBackdropOnly();
    // Moving the ring keeps the fixed backdrop and never mounts the poster's art as a layer.
    fireEvent.keyDown(document.activeElement ?? window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(
        document.querySelector('[data-tv-card][data-focused="true"]')?.getAttribute('data-card-id'),
      ).toBe('season:1002'),
    );
    expectFixedBackdropOnly();
    expect(document.querySelector('[style*="season-b1.jpg"], [style*="season-b2.jpg"]')).toBeNull();
  });

  it('paints the layer on the 404 page inside the shell', async () => {
    renderAt('/nao-existe');

    expect(await screen.findByText('Página não encontrada')).toBeTruthy();
    expect(backdrops()).toHaveLength(1);
    expect(backdrops()[0]!.closest('.ui-empty-state')).toBeNull();
    expect(document.querySelector('.tv-shell')!.classList.contains('tv-shell--logs')).toBe(false);
    expect(screen.getByRole('link', { name: 'Voltar para a estante' })).toBeTruthy();
  });

  it('keeps the canonical /logs screen without the extra layer', async () => {
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(): void {}
        close(): void {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/logs/status')) {
          return Promise.resolve(
            jsonResponse({ live: true, uptime_s: 60, version: '1', checked_at: '' }),
          );
        }
        return Promise.resolve(
          jsonResponse({ logs: [], next_cursor: null, total: 0, order: 'asc', modules: [] }),
        );
      }),
    );
    renderAt('/logs');
    await screen.findByRole('heading', { level: 1, name: 'Logs do Sistema' });

    expect(document.querySelector('.tv-shell')!.classList.contains('tv-shell--logs')).toBe(true);
    // Negative: the unblurred canonical screen keeps its shell background and no base layer.
    expect(backdrops()).toHaveLength(0);
    expect(document.querySelector('.tv-settings-backdrop')).toBeNull();
  });

  it('never mounts the layer on the detail shell (anime detail and AniList preview)', () => {
    for (const route of ['/series/2', '/anilist/16498']) {
      render(
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route
              path="/series/:id"
              element={
                <TvDetailShell>
                  <p data-testid="detail-screen">detalhe</p>
                </TvDetailShell>
              }
            />
            <Route
              path="/anilist/:anilistId"
              element={
                <TvDetailShell>
                  <p data-testid="detail-screen">prévia</p>
                </TvDetailShell>
              }
            />
          </Routes>
        </MemoryRouter>,
      );
      expect(screen.getByTestId('detail-screen')).toBeTruthy();
      expect(backdrops()).toHaveLength(0);
      cleanup();
    }
  });

  it('preserves the anime backdrop on /series/:id and /anilist/:id without the fixed layer', async () => {
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(): void {}
        close(): void {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/metadata/anilist/16498') {
          return Promise.resolve(
            jsonResponse({
              anilistId: 16498,
              malId: 16498,
              titleRomaji: 'Shingeki no Kyojin',
              titleEnglish: 'Attack on Titan',
              titleNative: null,
              synonyms: [],
              format: 'TV',
              year: 2013,
              episodesTotal: 25,
              status: 'FINISHED',
              coverImage: 'http://art.local/preview-cover.jpg',
              bannerImage: 'http://art.local/preview-banner.jpg',
              airDates: {},
              description: 'Humanidade.',
              relations: [],
              trackedSeriesId: null,
            }),
          );
        }
        if (url === '/api/v1/series/2') {
          return Promise.resolve(
            jsonResponse({
              id: 2,
              anilistId: 178083,
              malId: 59088,
              titleRomaji: 'Tokyo Revengers',
              titleEnglish: 'Tokyo Revengers',
              titleNative: null,
              synonyms: [],
              format: 'TV',
              year: 2026,
              episodesTotal: 12,
              season: 4,
              rootFolder: '/animes/Tokyo Revengers',
              monitored: true,
              autoDownload: true,
              airingStatus: 'RELEASING',
              nextEpisodeNumber: 8,
              nextEpisodeAt: null,
              coverImage: 'http://art.local/series-cover.jpg',
              description: null,
              bannerImage: 'http://art.local/series-banner.jpg',
              descriptionPt: null,
              genres: [],
              studios: [],
              averageScore: null,
              createdAt: '2026-11-07T22:28:08.956Z',
              relations: [],
              episodes: [],
            }),
          );
        }
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );

    // /series/:id keeps the anime's own banner and never mounts the settings layer.
    renderAt('/series/2');
    await waitFor(() =>
      expect(document.querySelector('[data-tv-backdrop]')?.getAttribute('src')).toBe(
        'http://art.local/series-banner.jpg',
      ),
    );
    expect(backdrops()).toHaveLength(0);
    expect(document.querySelectorAll('.tv-series-backdrop')).toHaveLength(1);
    cleanup();

    // /anilist/:id keeps the preview's own banner and never mounts the settings layer.
    renderAt('/anilist/16498');
    await waitFor(() =>
      expect(document.querySelector('.tv-preview-backdrop-image')?.getAttribute('src')).toBe(
        'http://art.local/preview-banner.jpg',
      ),
    );
    expect(backdrops()).toHaveLength(0);
    expect(document.querySelector('.tv-preview-backdrop')).not.toBeNull();
  });

  it('never mounts the layer inside the player route', () => {
    renderAt('/play');
    expect(document.querySelector('.tv-play')).not.toBeNull();
    expect(backdrops()).toHaveLength(0);
  });

  it('renders the same single layer on repeated renders (determinism)', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const view = render(
      <MemoryRouter initialEntries={['/season']}>
        <TvShellPage>
          <p>temporada</p>
        </TvShellPage>
      </MemoryRouter>,
    );
    expect(backdrops()).toHaveLength(1);
    view.rerender(
      <MemoryRouter initialEntries={['/season']}>
        <TvShellPage>
          <p>temporada de novo</p>
        </TvShellPage>
      </MemoryRouter>,
    );
    expect(backdrops()).toHaveLength(1);
    expect(backdrops()[0]!.className).toBe('tv-settings-backdrop');
  });
});

describe('the settings backdrop layer style and component contract', () => {
  it('ships the logs asset with blur, scale, scrim tokens and no pointer capture', () => {
    const css = readLocal(['apps/web/src/tv/tvBackdrop.css', 'src/tv/tvBackdrop.css']);
    expect(css).toContain('.tv-settings-backdrop');
    expect(css).toContain("url('/brand/logs-backdrop.svg')");
    expect(css).toContain('pointer-events: none');
    expect(css).toContain('position: fixed');
    expect(css).toContain('inset: 0');
    expect(css).toContain('z-index: -1');
    expect(css).toContain('filter: blur(');
    expect(css).toContain('transform: scale(');
    expect(css).toContain('::after');
    expect(css).toContain('color-mix(in srgb');
    expect(css).toContain('var(--bg)');
    // Visible by default: the fixed layer must not hide itself behind display/visibility/opacity.
    expect(css).not.toMatch(/\bdisplay:\s*none/);
    expect(css).not.toMatch(/\bvisibility:\s*hidden/);
    expect(css).not.toMatch(/\bopacity:\s*0\b/);
    // No new literal colours: the scrim derives from --bg through color-mix.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgba?\(/i);
  });

  it('removes the per-anime dynamic backdrop from the shelf and season shell screens', () => {
    const shelfPage = readLocal(['apps/web/src/tv/TvShelfPage.tsx', 'src/tv/TvShelfPage.tsx']);
    const seasonView = readLocal([
      'apps/web/src/tv/season-screen/SeasonView.tsx',
      'src/tv/season-screen/SeasonView.tsx',
    ]);
    const shelfCss = readLocal([
      'apps/web/src/tv/shelf-screen/shelf.css',
      'src/tv/shelf-screen/shelf.css',
    ]);
    const seasonCss = readLocal(['apps/web/src/tv/tvSeason.css', 'src/tv/tvSeason.css']);

    expect(shelfPage).not.toContain('tv-focus-backdrop');
    expect(shelfPage).not.toContain('tv-shelf-backdrop');
    expect(shelfPage).not.toContain('useShelfBackdrop');
    expect(seasonView).not.toContain('tv-focus-backdrop');
    expect(seasonView).not.toContain('tv-season-backdrop');
    expect(seasonView).not.toContain('usePosterBackdrop');
    expect(shelfCss).not.toContain('.tv-shelf-backdrop');
    expect(seasonCss).not.toContain('.tv-season-backdrop');
  });

  it('declares the layer as decoration only and imports its stylesheet', () => {
    const component = readLocal(['apps/web/src/tv/TvBackdrop.tsx', 'src/tv/TvBackdrop.tsx']);
    expect(component).toContain('tv-settings-backdrop');
    expect(component).toContain('data-testid="tv-settings-backdrop"');
    expect(component).toContain('aria-hidden="true"');
    expect(component).toContain("import './tvBackdrop.css'");
    expect(component).not.toMatch(/onClick|onKeyDown|tabIndex|<button|<a\b/);
  });
});
