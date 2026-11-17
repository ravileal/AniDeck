import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TV_RAIL_ITEMS,
  resetTvSplashForTests,
  SPLASH_MAX_MS,
  SPLASH_MIN_MS,
  TV_SIDEBAR_MAX_ITEMS,
  TvShellPage,
  TvSidebar,
  TvSplash,
} from './TvShellPage';
import { TV_RAIL_SEARCH_DEBOUNCE_MS } from './components/TvRailSearch';

/**
 * T46 §4 and §5 — the opening frame and the section rail.
 *
 * The splash is a one-shot: it appears on the first paint of `/tv`, leaves when the listing answers
 * (or at the one-second ceiling), and never comes back on an internal navigation. The rail is the
 * no-scroller rule stated in CSS and in the component: a fixed-width list, paginated to
 * `TV_SIDEBAR_MAX_ITEMS`, with `overflow-y: hidden` — never `auto`/`scroll`.
 */

const CSS_PATH = ['src/tv/tv.css', 'apps/web/src/tv/tv.css']
  .map((candidate) => resolve(process.cwd(), candidate))
  .find((candidate) => existsSync(candidate));

const css = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

const ruleBlock = (selector: string): string => {
  const source = css();
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  const end = source.indexOf('}', start);
  return end < 0 ? '' : source.slice(start, end);
};

beforeEach(() => {
  resetTvSplashForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TvSplash (T46 §4)', () => {
  it('appears once and leaves when the first listing is ready', () => {
    vi.useFakeTimers();
    const view = render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();

    // The listing answered: the splash may leave, but only after the minimum (no 40 ms flash).
    view.rerender(<TvSplash ready />);
    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS);
    });
    expect(document.querySelector('[data-tv-splash]')).toBeNull();

    // An internal navigation remounts the shell; the splash does not come back in this document.
    view.unmount();
    render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });

  it('never owns the screen for more than a second, even while the listing is slow', () => {
    vi.useFakeTimers();
    render(<TvSplash ready={false} />);
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(SPLASH_MAX_MS - 1);
    });
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });

  it('survives a StrictMode double render: the one-shot flag is read, never written, in render', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => '[]',
          }) as unknown as Response,
      ),
    );

    // The old initialiser mutated the module flag, so the second (kept) invocation answered
    // "already shown" and the splash never painted. StrictMode runs exactly that path.
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/tv']}>
          <TvShellPage />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();
  });
});

describe('the first frame of /tv (T51 §4)', () => {
  const jsonResponse = (body: unknown): Response =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  const stubShelfApi = (): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url))
          return Promise.resolve(jsonResponse([]));
        if (url.startsWith('/api/v1/series')) return Promise.resolve(jsonResponse([]));
        return Promise.resolve(jsonResponse([]));
      }),
    );
  };

  it('paints the splash before any status text, in the committed DOM', () => {
    stubShelfApi();
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvShellPage />
      </MemoryRouter>,
    );

    const shell = document.querySelector('[data-tv-shell]');
    const splash = document.querySelector('[data-tv-splash]');
    const status = document.querySelector('.tv-home-status');

    expect(shell).not.toBeNull();
    expect(status?.textContent).toContain('Carregando');
    expect(splash).not.toBeNull();
    // The splash is the first committed node of the shell…
    expect(shell?.firstElementChild).toBe(splash);
    // …and it precedes the status text in document order instead of following it.
    expect(
      (splash as Element).compareDocumentPosition(status as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('does not come back when the shell remounts inside the same document', () => {
    stubShelfApi();
    const view = render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvShellPage />
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).not.toBeNull();

    // Internal navigation unmounts and remounts the shell; the document already opened.
    view.unmount();
    render(
      <MemoryRouter initialEntries={['/tv/season']}>
        <TvShellPage>
          <div>outra aba</div>
        </TvShellPage>
      </MemoryRouter>,
    );
    expect(document.querySelector('[data-tv-splash]')).toBeNull();
  });
});

describe('«Lançamentos» in the rail (T51 §3)', () => {
  const RailProbe = (): ReactElement => {
    const location = useLocation();
    return <span data-testid="rail-location">{`${location.pathname}${location.search}`}</span>;
  };

  it('opens /tv/season from the rail item, keeping the query string', () => {
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvSidebar />
        <RailProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Lançamentos' }));
    expect(screen.getByTestId('rail-location').textContent).toBe('/tv/season?tv=1');
  });

  it('renders the season screen inside the same shell, with the rail still on screen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => '[]',
        } as unknown as Response),
      ),
    );

    const { AppRoutes } = await import('../routes');
    render(
      <MemoryRouter initialEntries={['/tv/season?tv=1']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('region', { name: 'Lançamentos' })).toBeTruthy());
    expect(document.querySelector('[data-tv-sidebar]')).not.toBeNull();
    expect(document.querySelector('[data-tv-rail-slot]')).not.toBeNull();
    // The rail says which destination is current.
    expect(document.querySelector('[data-section-id="season"]')?.getAttribute('data-active')).toBe(
      'true',
    );
  });
});

describe('the search inside the rail (T51 §2)', () => {
  const jsonResponse = (body: unknown): Response =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify(body),
    }) as unknown as Response;

  const anime = {
    anilistId: 101573,
    malId: 37786,
    titleRomaji: 'Yagate Kimi ni Naru',
    titleEnglish: 'Bloom Into You',
    titleNative: null,
    synonyms: [],
    format: 'TV',
    year: 2018,
    episodesTotal: 13,
    status: 'FINISHED',
    coverImage: 'https://img.invalid/search-cover.jpg',
  };

  const stubSearch = (rows: readonly unknown[] = [anime]): { calls: string[] } => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse(rows));
        return Promise.resolve(jsonResponse([]));
      }),
    );
    return { calls };
  };

  const LocationProbe = (): ReactElement => {
    const location = useLocation();
    return <span data-testid="tv-location">{`${location.pathname}${location.search}`}</span>;
  };

  const renderRail = (): void => {
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvSidebar />
        <LocationProbe />
      </MemoryRouter>,
    );
  };

  const rail = (): HTMLElement => document.querySelector('[data-tv-sidebar]') as HTMLElement;
  const field = (): HTMLInputElement =>
    screen.getByLabelText('Buscar anime no AniList') as HTMLInputElement;

  it('shows the field inside the rail, and only once the rail is expanded', () => {
    stubSearch();
    renderRail();

    // Collapsed: icons only, no field on the screen.
    expect(screen.queryByLabelText('Buscar anime no AniList')).toBeNull();

    fireEvent.keyDown(window, { key: 's' });

    const input = field();
    expect(rail().contains(input)).toBe(true);
    // The rail's own box is where the field lives — not a band over the wall.
    expect(document.querySelector('.tv-home-search')).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('asks AniList after the debounce and opens the first suggestion with Enter', async () => {
    const { calls } = stubSearch();
    renderRail();
    fireEvent.keyDown(window, { key: 's' });

    fireEvent.change(field(), { target: { value: 'yagate' } });
    // Nothing reaches AniList on the keystroke itself: the debounce is the whole point.
    expect(calls.filter((url) => url.startsWith('/api/v1/metadata/search'))).toHaveLength(0);

    const searches = (): string[] =>
      calls.filter((url) => url.startsWith('/api/v1/metadata/search'));
    await waitFor(() => expect(searches()).toHaveLength(1));
    expect(searches()[0]).toBe('/api/v1/metadata/search?q=yagate');

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));

    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/anilist/101573?tv=1');
    // The search never creates a series: adding is the preview page's verb.
    expect(calls.filter((url) => url === '/api/v1/series')).toHaveLength(0);
  });

  it('clears the term with the × button and with Escape, without collapsing the rail', async () => {
    stubSearch();
    renderRail();
    fireEvent.keyDown(window, { key: 's' });

    fireEvent.change(field(), { target: { value: 'bleach' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(field().value).toBe('bleach');

    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.change(field(), { target: { value: 'naru' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('');
    // First Escape inside the field is "limpar tudo", never "fechar a barra".
    expect(rail().getAttribute('data-expanded')).toBe('true');

    // On an already-empty field the same key is the way out: the rail collapses again.
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(rail().getAttribute('data-expanded')).toBe('false');
    expect(screen.queryByLabelText('Buscar anime no AniList')).toBeNull();
  });

  it('hands the ring to the rail items on ↓, so a remote reaches Lançamentos', () => {
    const onPick = vi.fn();
    stubSearch();
    render(
      <MemoryRouter initialEntries={['/tv?tv=1']}>
        <TvSidebar onPick={onPick} />
      </MemoryRouter>,
    );

    fireEvent.keyDown(window, { key: 's' });
    expect(document.activeElement).toBe(field());

    // Empty field, no listbox: ↓ is the way out of the search and onto the rail's own items.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    const library = screen.getByRole('button', { name: 'Biblioteca' });
    expect(document.activeElement).toBe(library);

    fireEvent.click(library);
    expect(onPick).toHaveBeenCalledWith('library');

    fireEvent.keyDown(library, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(library);
  });

  it('says when nothing was found instead of leaving the field silent', async () => {
    stubSearch([]);
    renderRail();
    fireEvent.keyDown(window, { key: 's' });

    vi.useFakeTimers();
    fireEvent.change(field(), { target: { value: 'zzzz' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TV_RAIL_SEARCH_DEBOUNCE_MS);
    });

    expect(rail().textContent).toContain('Nenhum resultado para «zzzz»');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('TvSidebar (T46 §5, T51 §1 and §5)', () => {
  const renderRail = (children: ReactElement): void => {
    render(<MemoryRouter initialEntries={['/tv']}>{children}</MemoryRouter>);
  };

  const rail = (): HTMLElement => document.querySelector('[data-tv-sidebar]') as HTMLElement;
  const expanded = (): string | null => rail().getAttribute('data-expanded');

  it('paginates a long section list instead of growing a scroller', () => {
    const items = Array.from({ length: 10 }, (_, index) => ({
      id: `section-${index}`,
      label: `Seção ${index}`,
    }));
    renderRail(<TvSidebar items={items} />);

    expect(document.querySelectorAll('[data-section-id]')).toHaveLength(TV_SIDEBAR_MAX_ITEMS);
    expect(document.querySelector('[data-tv-sidebar-more]')?.textContent).toBe('+4');
  });

  it('pages to the rest of a long list instead of scrolling to it', () => {
    const items = Array.from({ length: 8 }, (_, index) => ({
      id: `section-${index}`,
      label: `Seção ${index}`,
    }));
    renderRail(<TvSidebar items={items} />);

    const more = document.querySelector('[data-tv-sidebar-more]') as HTMLElement;
    fireEvent.click(more);
    const painted = Array.from(document.querySelectorAll('[data-section-id]')).map((element) =>
      element.getAttribute('data-section-id'),
    );
    expect(painted).toEqual(['section-6', 'section-7']);
  });

  it('is collapsed by default, with an icon and a label on every item', () => {
    renderRail(<TvSidebar />);

    expect(expanded()).toBe('false');
    expect(document.querySelectorAll('.tv-sidebar-icon svg')).toHaveLength(
      DEFAULT_TV_RAIL_ITEMS.length,
    );
    for (const item of DEFAULT_TV_RAIL_ITEMS) {
      const button = screen.getByRole('button', { name: item.label });
      expect(button.getAttribute('title')).toBe(item.label);
      expect(button.querySelector('.tv-sidebar-icon')).not.toBeNull();
      expect(button.querySelector('.tv-sidebar-label')?.textContent).toBe(item.label);
    }
  });

  it('expands and collapses from the keyboard', () => {
    renderRail(<TvSidebar />);

    // The dedicated key: a remote has no pointer to hover with.
    fireEvent.keyDown(window, { key: 's' });
    expect(expanded()).toBe('true');
    expect(rail().querySelector('[data-tv-rail-toggle]')?.getAttribute('aria-expanded')).toBe(
      'true',
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(expanded()).toBe('false');
  });

  it('expands on pointer entry and on focus, and comes back to collapsed when both leave', () => {
    renderRail(<TvSidebar />);

    fireEvent.mouseEnter(rail());
    expect(expanded()).toBe('true');
    fireEvent.mouseLeave(rail());
    expect(expanded()).toBe('false');

    fireEvent.focus(screen.getByRole('button', { name: 'Biblioteca' }));
    expect(expanded()).toBe('true');
    fireEvent.blur(screen.getByRole('button', { name: 'Biblioteca' }), { relatedTarget: null });
    expect(expanded()).toBe('false');
  });

  it('declares a vertical overflow that cannot paint a bar, and two widths that animate', () => {
    const rule = ruleBlock('.tv-sidebar');
    expect(rule).not.toBe('');
    expect(rule).toMatch(/overflow-y:\s*hidden/);
    expect(rule).not.toMatch(/overflow-y:\s*(auto|scroll)/);
    // Collapsed and expanded are the two widths of the same box, and the change is animated.
    expect(rule).toMatch(/width:\s*88px/);
    expect(rule).toMatch(/transition:[^;]*width/);
    expect(ruleBlock(".tv-sidebar[data-expanded='true']")).toMatch(/width:\s*264px/);
    // The expansion overlays the wall instead of reserving a new column for it.
    expect(ruleBlock('.tv-rail-slot')).toMatch(/flex:\s*0 0 88px/);
  });
});
