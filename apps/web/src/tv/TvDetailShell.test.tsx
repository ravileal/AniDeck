import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvDetailShell } from './TvDetailShell';

/**
 * The detail shell: a page whose layout cannot move still gets the rail.
 *
 * The rail is a **dock** portaled to `document.body` (the visual contract pins the pages' pixels,
 * and `main *` is what it measures), it is the same rail — two destinations, one search — and
 * «Biblioteca» has no anchor here, so it is the way back to the shelf.
 */

function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{`${pathname}${search}`}</div>;
}

const renderShell = (): void => {
  render(
    <MemoryRouter initialEntries={['/tv/series/2?tv=1']}>
      <Routes>
        <Route path="/tv" element={<LocationProbe />} />
        <Route
          path="/tv/series/:id"
          element={
            <TvDetailShell>
              <p data-testid="screen">a série</p>
            </TvDetailShell>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TvDetailShell', () => {
  it('paints the rail outside the page it docks beside', async () => {
    renderShell();
    await screen.findByTestId('screen');

    const rail = document.querySelector('[data-tv-rail]');
    expect(rail).not.toBeNull();
    expect(screen.getByTestId('screen').closest('[data-tv-rail]')).toBeNull();
    expect(document.querySelector('[data-tv-rail-dock]')?.contains(rail)).toBe(true);
    expect(screen.getByRole('button', { name: 'Biblioteca' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lançamentos' })).toBeTruthy();
  });

  it('returns to the shelf on «Biblioteca», keeping the query string', async () => {
    renderShell();
    await screen.findByTestId('screen');

    fireEvent.click(screen.getByRole('button', { name: 'Biblioteca' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv?tv=1'));
  });
});
