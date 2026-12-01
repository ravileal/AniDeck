import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppSidebar, SidebarSearch, libraryPathForTerm, sectionOf } from './AppSidebar';
import type { AnimeMetadataDTO } from '../../api/types';

/**
 * T48 — the shell's left half.
 *
 * The rail is collapsed by default, opens on pointer or keyboard, keeps exactly one item current,
 * and hosts the anime search. The search writes `?q=` (the library's only term) and a suggestion
 * opens the preview. Everything here is the real component over a `MemoryRouter`; only `fetch` is
 * stubbed.
 */

const bleach: AnimeMetadataDTO = {
  anilistId: 269,
  malId: 269,
  titleRomaji: 'Bleach',
  titleEnglish: 'Bleach',
  titleNative: 'BLEACH',
  synonyms: [],
  format: 'TV',
  year: 2004,
  episodesTotal: 366,
  status: 'FINISHED',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
};

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubSearch = (): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse([bleach]));
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

/** Shows where the router thinks it is, so a link click can be measured without a page. */
function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{`${pathname}${search}`}</div>;
}

const location = (): string => screen.getByTestId('location').textContent ?? '';

const renderSidebar = (path = '/', footer?: ReactElement): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppSidebar footer={footer} />
      <LocationProbe />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AppSidebar — collapse, expand and the current item (T48)', () => {
  it('starts collapsed with icons only and the search out of the layout', () => {
    const { container } = renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    expect(rail.getAttribute('data-expanded')).toBe('false');
    expect(screen.queryByRole('combobox', { name: 'Buscar anime no AniList' })).toBeNull();
    // The four items are still reachable, named by their aria-label while the label is hidden.
    expect(screen.getByRole('navigation', { name: 'Seções' })).toBeTruthy();
    for (const label of ['Biblioteca', 'Temporada', 'Fila', 'Regras']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    expect(container.querySelector('.app-sidebar')).not.toBeNull();
    // Collapsed is a 64px rail, not a zero-width column.
    expect((rail as HTMLElement).style.width).toBe('64px');
  });

  it('expands and collapses from the toggle, showing the search while open', () => {
    renderSidebar();

    const toggle = screen.getByRole('button', { name: 'Expandir menu lateral' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // A pointer click focuses the toggle before it clicks it; that focus must not flip the click
    // into a second collapse (the live bug this assertion pins).
    fireEvent.focus(toggle);
    fireEvent.click(toggle);

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();
    expect(screen.getByText('Biblioteca')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Recolher menu lateral' }));

    expect(rail.getAttribute('data-expanded')).toBe('false');
    expect(screen.queryByRole('combobox', { name: 'Buscar anime no AniList' })).toBeNull();
  });

  it('expands on pointer enter and closes again when the pointer leaves', () => {
    renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    fireEvent.mouseEnter(rail);
    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();

    fireEvent.mouseLeave(rail);
    expect(rail.getAttribute('data-expanded')).toBe('false');
  });

  it('expands for the keyboard too, when a nav item receives focus', () => {
    renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    fireEvent.focus(screen.getByRole('link', { name: 'Fila' }));

    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'Buscar anime no AniList' })).toBeTruthy();
  });

  it('keeps exactly one current item on every route', () => {
    const cases: Array<[string, string]> = [
      ['/', 'Biblioteca'],
      ['/season', 'Temporada'],
      ['/queue', 'Fila'],
      ['/scoring', 'Regras'],
      // A series detail belongs to the library it was opened from; the global scoring route does
      // not, and `/series/:id/scoring` is still a library screen.
      ['/series/7', 'Biblioteca'],
      ['/series/7/scoring', 'Biblioteca'],
    ];

    for (const [path, expected] of cases) {
      renderSidebar(path);
      const current = screen
        .getAllByRole('link')
        .filter((link) => link.getAttribute('aria-current') === 'page');
      expect(current).toHaveLength(1);
      expect(current[0]?.getAttribute('aria-label')).toBe(expected);
      cleanup();
    }
  });

  it('navigates to the section that was clicked and moves the marker with it', async () => {
    renderSidebar('/');

    expect(screen.getByRole('link', { name: 'Biblioteca' }).getAttribute('aria-current')).toBe(
      'page',
    );

    fireEvent.click(screen.getByRole('link', { name: 'Temporada' }));

    await waitFor(() => expect(location()).toBe('/season'));
    expect(screen.getByRole('link', { name: 'Temporada' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      screen.getByRole('link', { name: 'Biblioteca' }).getAttribute('aria-current'),
    ).toBeNull();
  });

  it('renders the footer only while expanded', () => {
    renderSidebar('/', <span>rodapé</span>);

    expect(screen.queryByText('rodapé')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expandir menu lateral' }));
    expect(screen.getByText('rodapé')).toBeTruthy();
  });
});

describe('SidebarSearch — the library term lives in the URL (T48)', () => {
  const renderSearch = (path = '/'): ReturnType<typeof render> =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <SidebarSearch />
        <LocationProbe />
        <Routes>
          <Route path="/anilist/:id" element={<div>prévia do anime</div>} />
        </Routes>
      </MemoryRouter>,
    );

  const input = (): HTMLInputElement =>
    screen.getByRole('combobox', { name: 'Buscar anime no AniList' }) as HTMLInputElement;

  it('writes the typed term to ?q= on the library route', async () => {
    stubSearch();
    renderSearch('/queue');

    fireEvent.change(input(), { target: { value: 'ble' } });

    // Typing from another screen lands on the library, where the results panel lives.
    await waitFor(() => expect(location()).toBe('/?q=ble'));
  });

  it('shows partial matches and opens the first with Enter', async () => {
    stubSearch();
    renderSearch();

    fireEvent.change(input(), { target: { value: 'ble' } });
    const option = await screen.findByRole('option', { name: /Bleach/ });

    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
    expect(option).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clears the term from the × button and from Escape, back to a bare library URL', async () => {
    stubSearch();
    renderSearch('/?q=ble');

    await waitFor(() => expect(input().value).toBe('ble'));

    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
    await waitFor(() => expect(location()).toBe('/'));
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());

    fireEvent.change(input(), { target: { value: 'ble' } });
    await waitFor(() => expect(location()).toBe('/?q=ble'));

    fireEvent.keyDown(input(), { key: 'Escape' });
    await waitFor(() => expect(location()).toBe('/'));
    expect(input().value).toBe('');
  });
});

describe('libraryPathForTerm / sectionOf', () => {
  it('encodes the term and keeps the bare root for an empty one', () => {
    expect(libraryPathForTerm('')).toBe('/');
    expect(libraryPathForTerm('bleach')).toBe('/?q=bleach');
    expect(libraryPathForTerm('yagate kimi')).toBe('/?q=yagate+kimi');
  });

  it('names the owning section', () => {
    expect(sectionOf('/')).toBe('/');
    expect(sectionOf('/season')).toBe('/season');
    expect(sectionOf('/queue')).toBe('/queue');
    expect(sectionOf('/queue/abc')).toBe('/queue');
    expect(sectionOf('/scoring')).toBe('/scoring');
    expect(sectionOf('/anilist/1')).toBe('/');
    expect(sectionOf('/nao-existe')).toBe('/');
  });
});
