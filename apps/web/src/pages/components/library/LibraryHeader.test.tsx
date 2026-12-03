import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LibraryHeader } from './LibraryHeader';

/**
 * T-H7 — the header carries the search.
 *
 * The photo puts a rounded field to the right of the title block, so the field belongs to the
 * header's actions row (beside the layout switch), not above the grid. The census line and the
 * switch must survive the move.
 */

const counts = { all: 14, releasing: 1, finished: 11, announced: 2 };

const renderHeader = (): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <LibraryHeader counts={counts} layout="grid" onLayoutChange={vi.fn()} />
    </MemoryRouter>,
  );

afterEach(cleanup);

describe('LibraryHeader — the title block and the search (T-H7)', () => {
  it('keeps the title, the census and the layout switch', () => {
    renderHeader();

    expect(screen.getByRole('heading', { name: 'Biblioteca' })).toBeTruthy();
    expect(screen.getByText('1 em exibição · 11 finalizadas · 2 anunciadas')).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Formato da biblioteca' })).toBeTruthy();
  });

  it('states the mockup type scale: a 24px title over a 12px census', () => {
    renderHeader();

    const title = screen.getByRole('heading', { name: 'Biblioteca', level: 1 });
    const census = screen.getByText('1 em exibição · 11 finalizadas · 2 anunciadas');

    expect(title.style.fontSize).toBe('24px');
    expect(title.style.fontWeight).toBe('700');
    // 12px is the app's floor: the census is smaller than the title, never smaller than the floor.
    expect(census.style.fontSize).toBe('12px');
  });

  it('puts the library search and the layout switch in the header actions row', () => {
    const { container } = renderHeader();
    const actions = container.querySelector<HTMLElement>('.ui-page-header-actions');

    expect(actions).not.toBeNull();
    expect(within(actions as HTMLElement).getByRole('searchbox')).toBeTruthy();
    expect(within(actions as HTMLElement).getByRole('radiogroup')).toBeTruthy();
  });
});
