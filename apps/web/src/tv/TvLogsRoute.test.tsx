import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../routes';
import { resetFakeEventSource } from '../test/fakeEventSource';

const json = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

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
});
