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

describe('the rail is navigation only (T62 §2)', () => {
  const shelfSource = (): string => {
    const path = ['src/tv/TvShelfPage.tsx', 'apps/web/src/tv/TvShelfPage.tsx']
      .map((candidate) => resolve(process.cwd(), candidate))
      .find((candidate) => existsSync(candidate));
    return path === undefined ? '' : readFileSync(path, 'utf8');
  };

  it('paints destinations and nothing else', () => {
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvSidebar />
      </MemoryRouter>,
    );

    const labels = Array.from(document.querySelectorAll('.tv-sidebar-label')).map(
      (element) => element.textContent,
    );
    expect(labels).toEqual(['Biblioteca', 'Lançamentos']);

    const rail = document.querySelector('[data-tv-sidebar]') as HTMLElement;
    expect(rail.textContent).not.toContain('Continuar assistindo');
    expect(rail.textContent).not.toContain('Lançando recentemente');
  });

  it('declares no content section as a rail destination', () => {
    const ids = DEFAULT_TV_RAIL_ITEMS.map((item) => item.id);
    expect(ids).toEqual(['library', 'season']);
    for (const item of DEFAULT_TV_RAIL_ITEMS) {
      // The library itself is still a destination; the two content rows are not.
      expect([undefined, 'library']).toContain(item.section);
    }
  });

  it('leaves both content rows to the library screen', () => {
    const source = shelfSource();
    expect(source).toContain("title: 'Continuar assistindo'");
    expect(source).toContain("title: 'Lançando recentemente'");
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
  /** The cards the rail paints for the current term, in paint order. */
  const cards = (): HTMLElement[] =>
    Array.from(rail().querySelectorAll('[data-tv-rail-card]')) as HTMLElement[];

  /**
   * Three rows, none of them ranked by accident: the query `ble` is a substring of all three, so the
   * ranking is stable and the test can talk about «the second card» without guessing.
   */
  const threeAnimes = [
    { ...anime, anilistId: 101, titleRomaji: 'Bleach' },
    { ...anime, anilistId: 202, titleRomaji: 'Bleach: Sennen Kessen-hen' },
    { ...anime, anilistId: 303, titleRomaji: 'Bleach the Movie' },
  ];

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

  /*
   * T62 §1: the results are the rail's own cards. A viewer searching on a television is looking for
   * a cover, the way the shelf shows one — not for a line of text tucked under the field.
   */
  it('paints the results as cover cards inside the rail', async () => {
    stubSearch(threeAnimes);
    renderRail();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });

    await waitFor(() => expect(cards()).toHaveLength(3));

    // The panel is part of the sidebar — not a dropdown floating over the wall.
    const panel = document.querySelector('[data-tv-rail-results]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(rail().contains(panel)).toBe(true);
    expect(panel.getAttribute('role')).toBe('listbox');

    for (const card of cards()) {
      // Card language: poster, title, status — the same three things a shelf tile carries.
      const cover = card.querySelector('.tv-rail-card-cover');
      expect(cover).not.toBeNull();
      expect(cover?.querySelector('img')?.getAttribute('src')).toBe(anime.coverImage);
      expect(card.querySelector('.tv-rail-card-title')?.textContent).not.toBe('');
      expect(card.querySelector('.tv-rail-card-meta')?.textContent).not.toBe('');
      expect(card.getAttribute('role')).toBe('option');
      expect(card.getAttribute('data-anilist-id')).not.toBeNull();
    }

    // One card per row the api answered, in the order the ranking put them.
    expect(cards().map((card) => card.getAttribute('data-anilist-id'))).toEqual([
      '101',
      '202',
      '303',
    ]);
  });

  it('walks the cards with ↑/↓ and opens the highlighted one with Enter', async () => {
    stubSearch(threeAnimes);
    renderRail();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));

    // ↓ from the field enters the strip at the first card, without leaving the field.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(cards()[0]?.getAttribute('data-active')).toBe('true');
    expect(document.activeElement).toBe(field());

    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(cards()[1]?.getAttribute('data-active')).toBe('true');
    expect(cards()[0]?.getAttribute('data-active')).toBe('false');
    // The field still says which card the remote is on.
    expect(field().getAttribute('aria-activedescendant')).toBe(cards()[1]?.id);

    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(screen.getByTestId('tv-location').textContent).toBe('/tv/anilist/202?tv=1');
  });

  it('wraps from the field onto the last card with ↑', async () => {
    stubSearch(threeAnimes);
    renderRail();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));

    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    expect(cards()[2]?.getAttribute('data-active')).toBe('true');
  });

  it('clears the cards with Escape and hands the caret back to the field', async () => {
    stubSearch(threeAnimes);
    renderRail();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.change(field(), { target: { value: 'ble' } });
    await waitFor(() => expect(cards()).toHaveLength(3));

    fireEvent.keyDown(field(), { key: 'Escape' });

    expect(field().value).toBe('');
    expect(cards()).toHaveLength(0);
    expect(document.activeElement).toBe(field());
    // «limpar» is not «fechar»: the rail stays open with the caret in the field.
    expect(rail().getAttribute('data-expanded')).toBe('true');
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

/**
 * T62 §3 — the glyphs, measured.
 *
 * jsdom has no layout engine: every `getBoundingClientRect()` it answers is 0×0, so a geometry test
 * written against it would pass for *any* stylesheet, including the broken one. What is measured here
 * is the stylesheet's own box model — the declarations are parsed out of `tv.css` and applied to the
 * box tree the component renders. Change a width, a padding, a gap or a border in the CSS and these
 * rects move with it, in the same direction the television would show.
 */
describe('rail icon geometry (T62 §3)', () => {
  /** The declarations of one rule block, as written in `tv.css` (its own comments stripped first). */
  const declaration = (selector: string): Record<string, string> => {
    const block = ruleBlock(selector);
    if (block === '') return {};
    const body = block
      .slice(block.indexOf('{') + 1, block.lastIndexOf('}'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const entries = body
      .split(';')
      .map((line) => line.trim())
      .filter((line) => line !== '' && line.includes(':'))
      .map((line) => [
        line.slice(0, line.indexOf(':')).trim(),
        line.slice(line.indexOf(':') + 1).trim(),
      ]);
    return Object.fromEntries(entries);
  };

  /** The first `px` number of a value (`12px`, `6px 12px`, `3px solid transparent`). */
  const px = (value: string | undefined, fallback = 0): number => {
    const found = /(-?\d+(?:\.\d+)?)px/.exec(value ?? '');
    return found === null ? fallback : Number(found[1]);
  };

  /** An `x y` shorthand (`6px 12px`), collapsed when only one value is written. */
  const pair = (value: string | undefined): { x: number; y: number } => {
    const parts = (value ?? '0').split(/\s+/).filter((part) => part !== '');
    const first = px(parts[0]);
    const second = parts.length > 1 ? px(parts[1]) : first;
    return { x: second, y: first };
  };

  interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  const centre = (box: Box): { x: number; y: number } => ({
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });

  const inside = (outer: Box, inner: Box): boolean =>
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;

  /** The four states the spec names; `''` is the resting item. */
  const STATES = ['', ':hover', ':focus-visible', "[data-active='true']"] as const;

  /**
   * The measured boxes of one rail item, in one state: the button, the 40×40 icon box and the SVG
   * the icon component renders. `expanded` swaps the rail's width/padding and the item's own row
   * layout for the values the stylesheet writes for them.
   */
  const measure = (
    expanded: boolean,
    state: (typeof STATES)[number] = '',
  ): { button: Box; icon: Box; svg: Box; ring: number } => {
    const railRule = {
      ...declaration('.tv-sidebar'),
      ...(expanded ? declaration(".tv-sidebar[data-expanded='true']") : {}),
    };
    const linkRule = {
      ...declaration('.tv-sidebar-link'),
      ...(expanded ? declaration(".tv-sidebar[data-expanded='true'] .tv-sidebar-link") : {}),
      ...(state === '' ? {} : declaration(`.tv-sidebar-link${state}`)),
    };
    const iconRule = declaration('.tv-sidebar-icon');
    const svgRule = declaration('.tv-sidebar-icon svg');
    const labelRule = declaration('.tv-sidebar-label');

    const railWidth = px(railRule.width);
    const railPadding = pair(railRule.padding);
    const buttonPadding = pair(linkRule.padding);
    const border = px(linkRule.border);
    const gap = px(linkRule.gap);
    const iconWidth = px(iconRule.width);
    const iconHeight = px(iconRule.height);

    const innerWidth = railWidth - 2 * (railPadding.x + border + buttonPadding.x);
    // Collapsed the word is a zero-width slot (`max-width: 0`) so the glyph owns the row; expanded it
    // takes what is left of the row up to its own maximum.
    const labelWidth = expanded
      ? Math.max(0, Math.min(px(labelRule['max-width'], innerWidth), innerWidth - iconWidth - gap))
      : px(labelRule['max-width']);
    const free = Math.max(0, innerWidth - iconWidth - gap - labelWidth);
    const centred = (linkRule['justify-content'] ?? 'normal') === 'center';

    const button: Box = {
      x: railPadding.x,
      y: railPadding.y,
      width: railWidth - 2 * railPadding.x,
      height: iconHeight + 2 * (buttonPadding.y + border),
    };
    const icon: Box = {
      x: button.x + border + buttonPadding.x + (centred ? free / 2 : 0),
      y: button.y + border + buttonPadding.y,
      width: iconWidth,
      height: iconHeight,
    };
    const svgSize = { width: px(svgRule.width), height: px(svgRule.height) };
    const svg: Box = {
      x: icon.x + (icon.width - svgSize.width) / 2,
      y: icon.y + (icon.height - svgSize.height) / 2,
      width: svgSize.width,
      height: svgSize.height,
    };
    const outline = (linkRule.outline ?? '').split(/\s+/);
    const ring = px(outline[0]) + px(linkRule['outline-offset']);

    return { button, icon, svg, ring };
  };

  const renderItems = (): HTMLElement[] => {
    render(
      <MemoryRouter initialEntries={['/tv']}>
        <TvSidebar />
      </MemoryRouter>,
    );
    return Array.from(document.querySelectorAll('[data-section-id]')) as HTMLElement[];
  };

  it('draws a 24×24 SVG in a 40×40 box on every item', () => {
    const items = renderItems();
    expect(items).toHaveLength(DEFAULT_TV_RAIL_ITEMS.length);

    const iconRule = declaration('.tv-sidebar-icon');
    expect(px(iconRule.width)).toBe(40);
    expect(px(iconRule.height)).toBe(40);

    for (const item of items) {
      const glyph = item.querySelector('.tv-sidebar-icon svg') as SVGSVGElement;
      expect(glyph).not.toBeNull();
      expect(glyph.getAttribute('viewBox')).toBe('0 0 24 24');
      // The stylesheet's size is the drawn size: the markup carries no competing width/height.
      expect(px(declaration('.tv-sidebar-icon svg').width)).toBe(24);
      expect(glyph.getAttribute('width')).toBe('24');
      expect(glyph.getAttribute('height')).toBe('24');
    }
  });

  it('centres the glyph on the collapsed item, and keeps it inside it, in all four states', () => {
    renderItems();

    for (const state of STATES) {
      const { button, icon, svg, ring } = measure(false, state);
      const label = `${state === '' ? 'resting' : state}`;

      // The complaint, measured: the glyph sat 8px left of the item's centre line.
      expect(
        Math.abs(centre(icon).x - centre(button).x),
        `${label}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(centre(icon).y - centre(button).y),
        `${label}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(centre(svg).x - centre(icon).x), `${label}: svg in box`).toBeLessThanOrEqual(
        1,
      );
      expect(Math.abs(centre(svg).y - centre(icon).y), `${label}: svg in box`).toBeLessThanOrEqual(
        1,
      );

      // Inside the button in every state — a highlight may never crop the picture it marks.
      expect(inside(button, icon), `${label}: icon box inside the item`).toBe(true);
      expect(inside(icon, svg), `${label}: svg inside its box`).toBe(true);
      expect(inside(button, svg), `${label}: svg inside the item`).toBe(true);

      // The ring is drawn *outside* the box and clear of the glyph, not through it.
      expect(ring, `${label}: ring width`).toBeGreaterThan(0);
      expect(ring, `${label}: ring clear of the icon box`).toBeLessThanOrEqual(icon.x - button.x);
    }
  });

  it('does not let a state move the box: the four states measure the same', () => {
    renderItems();
    const resting = measure(false, '');
    for (const state of STATES) {
      expect(measure(false, state).icon, `${state || 'resting'} icon`).toEqual(resting.icon);
      expect(measure(false, state).button, `${state || 'resting'} button`).toEqual(resting.button);
    }
  });

  it('keeps the glyph vertically centred, and the box inside the item, when the rail is expanded', () => {
    renderItems();

    for (const state of STATES) {
      const { button, icon, svg, ring } = measure(true, state);
      expect(
        Math.abs(centre(icon).y - centre(button).y),
        `${state}: icon centre`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(centre(svg).x - centre(icon).x), `${state}: svg in box`).toBeLessThanOrEqual(
        1,
      );
      expect(inside(button, svg), `${state}: svg inside the item`).toBe(true);
      // With a word on the row the glyph starts the row; the label is what shrinks.
      expect(icon.x).toBeGreaterThanOrEqual(button.x);
      expect(ring).toBeLessThanOrEqual(icon.x - button.x);
    }
  });

  it('keeps the active card ring inside the strip that clips it', () => {
    const panel = declaration('.tv-rail-results');
    const card = declaration('.tv-rail-card');
    const padding = pair(panel.padding);
    const ring = px(card.outline) + px(card['outline-offset']);

    expect(ring).toBeGreaterThan(0);
    // The strip is the rail's only scroller, and a scroller clips: its padding is the whole room the
    // ring has. Without it the highlighted card loses three of its four sides.
    expect(panel['overflow-x']).toBe('hidden');
    expect(padding.x, 'strip padding must hold the ring').toBeGreaterThanOrEqual(ring);
    expect(padding.y, 'strip padding must hold the ring').toBeGreaterThanOrEqual(ring);
  });

  it('clips the word, never the glyph: no state rule declares box geometry', () => {
    for (const state of STATES) {
      if (state === '') continue;
      const rule = declaration(`.tv-sidebar-link${state}`);
      expect(rule, `${state}: the state needs its own rule`).not.toEqual({});
      for (const property of ['width', 'height', 'padding', 'margin', 'gap', 'transform', 'font']) {
        expect(rule[property], `${state} must not declare ${property}`).toBeUndefined();
      }
      // A border would change the content box (the old ring did exactly that); the ring is an outline.
      expect(rule['border-width']).toBeUndefined();
    }

    const base = declaration('.tv-sidebar-link');
    expect(px(base.border)).toBe(0);
    expect(base.overflow, 'the word clips itself, the button does not clip').not.toBe('hidden');
  });
});
