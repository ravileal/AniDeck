import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppSidebar, sectionOf } from './AppSidebar';

/**
 * T48 — the shell's left half.
 *
 * The rail is collapsed by default, opens on pointer or keyboard, keeps exactly one item current,
 * and carries no search of its own: the library header owns the term (T-H7), and a second field
 * bound to the same `?q=` was the leak the owner saw in the menu. Everything here is the real
 * component over a `MemoryRouter`.
 */

/** Shows where the router thinks it is, so a link click can be measured without a page. */
function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{`${pathname}${search}`}</div>;
}

const location = (): string => screen.getByTestId('location').textContent ?? '';

/** The rail is navigation only: opening it never mounts a search field of any kind. */
const expectNoRailSearch = (): void => {
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
};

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
  it('starts collapsed with icons only and no search field of its own', () => {
    const { container } = renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    expect(rail.getAttribute('data-expanded')).toBe('false');
    expectNoRailSearch();
    // The four items are still reachable, named by their aria-label while the label is hidden.
    expect(screen.getByRole('navigation', { name: 'Seções' })).toBeTruthy();
    for (const label of ['Biblioteca', 'Temporada', 'Fila', 'Regras']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    expect(container.querySelector('.app-sidebar')).not.toBeNull();
    // Collapsed is a 64px rail, not a zero-width column.
    expect((rail as HTMLElement).style.width).toBe('64px');
  });

  it('expands and collapses from the toggle, showing the labels while open', () => {
    renderSidebar();

    const toggle = screen.getByRole('button', { name: 'Expandir menu lateral' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // A pointer click focuses the toggle before it clicks it; that focus must not flip the click
    // into a second collapse (the live bug this assertion pins).
    fireEvent.focus(toggle);
    fireEvent.click(toggle);

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByText('Biblioteca')).toBeTruthy();
    // Opening the rail adds destinations, never a second search field.
    expectNoRailSearch();

    fireEvent.click(screen.getByRole('button', { name: 'Recolher menu lateral' }));

    expect(rail.getAttribute('data-expanded')).toBe('false');
    expect(screen.queryByText('Biblioteca')).toBeNull();
  });

  it('expands on pointer enter and closes again when the pointer leaves', () => {
    renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    fireEvent.mouseEnter(rail);
    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByText('Temporada')).toBeTruthy();

    fireEvent.mouseLeave(rail);
    expect(rail.getAttribute('data-expanded')).toBe('false');
  });

  it('expands for the keyboard too, when a nav item receives focus', () => {
    renderSidebar();

    const rail = screen.getByRole('complementary', { name: 'Navegação principal' });
    fireEvent.focus(screen.getByRole('link', { name: 'Fila' }));

    expect(rail.getAttribute('data-expanded')).toBe('true');
    expect(screen.getByText('Fila')).toBeTruthy();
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

describe('sectionOf', () => {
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
