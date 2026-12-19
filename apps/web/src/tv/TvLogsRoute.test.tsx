import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../routes';
import { TvTopNav } from './components/TvTopNav';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';
import { resetFakeEventSource } from '../test/fakeEventSource';

const json = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
};

beforeEach(() => {
  resetFakeEventSource();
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
        return Promise.resolve(json({ live: true, uptime_s: 60, version: '1', checked_at: '' }));
      }
      if (url.startsWith('/api/v1/logs')) {
        return Promise.resolve(
          json({ logs: [], next_cursor: null, total: 0, order: 'asc', modules: [] }),
        );
      }
      return Promise.resolve(json({}));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/logs route inside the TV shell', () => {
  it('renders TvLogsPage with the top nav and no destination marked current', async () => {
    render(
      <MemoryRouter initialEntries={['/logs']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Logs do Sistema' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Seções da TV' })).toBeTruthy();
    const library = screen.getByRole('button', { name: 'Biblioteca' });
    const season = screen.getByRole('button', { name: 'Lançamentos' });
    await waitFor(() => expect(library.getAttribute('data-current')).toBe('false'));
    expect(season.getAttribute('data-current')).toBe('false');
    expect(
      screen.getByRole('button', { name: 'Logs do Sistema' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('applies the logs shell class and the /logs-only bar controls', async () => {
    render(
      <MemoryRouter initialEntries={['/logs']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Logs do Sistema' });
    expect(document.querySelector('.tv-shell')!.classList.contains('tv-shell--logs')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Voltar' })).not.toBeNull();
    const settings = screen.getByRole('button', { name: 'Configurações' });
    expect([settings.getAttribute('aria-current'), settings.getAttribute('data-active')]).toEqual([
      'page',
      'true',
    ]);
  });

  it('keeps /logs-only Voltar out of the other routes and sends Voltar home', async () => {
    render(
      <MemoryRouter initialEntries={['/logs']}>
        <TvStageProvider>
          <TvSearchProvider>
            <TvTopNav onPick={() => undefined} />
            <LocationProbe />
          </TvSearchProvider>
        </TvStageProvider>
      </MemoryRouter>,
    );
    const back = screen.getByRole('button', { name: 'Voltar' });
    const settings = screen.getByRole('button', { name: 'Configurações' });
    expect([settings.getAttribute('aria-current'), settings.getAttribute('data-active')]).toEqual([
      'page',
      'true',
    ]);
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId('tv-location').textContent).toBe('/'));
    expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Configurações' })).toBeTruthy();
  });

  it.each(['/', '/season?tv=1', '/series/2', '/anilist/16498'])(
    'shows Configurações inactive on %s without Voltar',
    (route) => {
      render(
        <MemoryRouter initialEntries={[route]}>
          <TvStageProvider>
            <TvSearchProvider>
              <TvTopNav onPick={() => undefined} />
              <LocationProbe />
            </TvSearchProvider>
          </TvStageProvider>
        </MemoryRouter>,
      );
      const settings = screen.getByRole('button', { name: 'Configurações' });
      expect(settings.getAttribute('aria-current')).toBeNull();
      expect(settings.getAttribute('data-active')).toBe('false');
      expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull();
    },
  );

  it('opens /logs from another route preserving the query string and becomes active', async () => {
    render(
      <MemoryRouter initialEntries={['/season?tv=1&x=2']}>
        <TvStageProvider>
          <TvSearchProvider>
            <TvTopNav onPick={() => undefined} />
            <LocationProbe />
          </TvSearchProvider>
        </TvStageProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Configurações' }));
    await waitFor(() =>
      expect(screen.getByTestId('tv-location').textContent).toBe('/logs?tv=1&x=2'),
    );
    const settings = screen.getByRole('button', { name: 'Configurações' });
    expect([settings.getAttribute('aria-current'), settings.getAttribute('data-active')]).toEqual([
      'page',
      'true',
    ]);
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy();
  });
});
