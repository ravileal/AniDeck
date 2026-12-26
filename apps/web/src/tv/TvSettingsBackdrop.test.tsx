import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../routes';
import { TvDetailShell } from './TvDetailShell';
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
const backdrops = (): NodeListOf<HTMLElement> => document.querySelectorAll<HTMLElement>(BACKDROP);

const readLocal = (candidates: string[]): string => {
  const found = candidates
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return found === undefined ? '' : readFileSync(found, 'utf8');
};

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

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
    expect(backdrops()).toHaveLength(1);
    const backdrop = backdrops()[0]!;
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
    expect(backdrops()).toHaveLength(1);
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
    expect(backdrops()).toHaveLength(1);
    expect(document.querySelector('.tv-shell')!.classList.contains('tv-shell--logs')).toBe(false);
  });

  it('keeps the layer on /season while loading and after the season read fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('falha de rede'))),
    );
    renderAt('/season');

    // ANTES: loading state of the season screen.
    await waitFor(() => expect(document.querySelector('[data-tv-loading]')).not.toBeNull());
    expect(backdrops()).toHaveLength(1);
    expect(backdrops()[0]!.closest('.tv-home')).toBeNull();
    expect(backdrops()[0]!.parentElement).toBe(document.querySelector('.tv-shell'));

    // DEPOIS: the failed read paints a status/alert and the backdrop is still the same single layer.
    await waitFor(() => expect(document.querySelector('[data-tv-loading]')).toBeNull());
    expect(document.querySelector('[role="alert"], .tv-home-status')).not.toBeNull();
    expect(backdrops()).toHaveLength(1);
    expect(backdrops()[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(backdrops()[0]!.closest('.tv-home')).toBeNull();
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
    // No new literal colours: the scrim derives from --bg through color-mix.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgba?\(/i);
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
