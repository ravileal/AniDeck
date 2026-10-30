import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ConfigDTO } from './api/types';

/**
 * Shell-level behaviour from the T7.1 acceptance: the nav renders, the router serves the shell at
 * `/` and a 404 inside the shell, and an api failure renders an Alert whose Retry actually re-runs
 * the request. `fetch` is stubbed; every other module is the real one.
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
  it('renders the app name and the Library/Queue navigation', async () => {
    render(<App />);

    expect(screen.getByRole('heading', { name: 'anime-tracker' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Navegação principal' });
    expect(within(nav).getByRole('link', { name: 'Biblioteca' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Fila' })).toBeTruthy();

    // the config badge is part of the shell, not of a screen
    await waitFor(() => expect(document.body.textContent).toContain('/animes'));
    expect(document.body.textContent).toContain('nyaa');
  });

  it('renders the library empty state at /', async () => {
    render(<App />);

    expect(await screen.findByText('Nenhuma série na biblioteca')).toBeTruthy();
  });

  it('keeps the 404 inside the shell', async () => {
    window.history.pushState({}, '', '/nao-existe');

    render(<App />);

    expect(await screen.findByText('Página não encontrada')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Navegação principal' })).toBeTruthy();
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
