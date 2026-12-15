import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvDetailShell } from './TvDetailShell';
import { claimTvSearchRequest } from './tvSearchReturn';

/**
 * The detail shell: a page whose layout cannot move still gets the navigation.
 *
 * The navigation is the **top bar** — wordmark, the three destinations centred, the search in the
 * same line. It is a row of the shell, never a portal over the page: the screen starts below it.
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
  it('paints the bar as a row above the page, not over it', async () => {
    renderShell();
    await screen.findByTestId('screen');

    const bar = document.querySelector('[data-tv-topnav]');
    const detail = document.querySelector('[data-tv-detail]');
    const main = document.querySelector('.tv-detail-main');

    expect(bar).not.toBeNull();
    expect(detail).not.toBeNull();
    // The page is inside the shell's main box, below the bar — never under it, never portaled out.
    expect(main?.contains(screen.getByTestId('screen'))).toBe(true);
    expect(bar?.contains(screen.getByTestId('screen'))).toBe(false);
    // The bar is the shell's first row: the splash-less detail shell has no other navigation.
    expect(detail?.firstElementChild).toBe(bar);
    expect(document.querySelector('[data-tv-rail-dock]')).toBeNull();
    expect(document.querySelector('[data-tv-sidebar]')).toBeNull();

    expect(screen.getByRole('button', { name: 'Biblioteca' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lançamentos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Buscar' })).toBeTruthy();
  });

  it('returns to the shelf on «Biblioteca», keeping the query string', async () => {
    renderShell();
    await screen.findByTestId('screen');

    fireEvent.click(screen.getByRole('button', { name: 'Biblioteca' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv?tv=1'));
  });

  /*
   * Run anime-tracker-ui-v3: as respostas da busca são pintadas pela parede, que só existe em `/tv`.
   * Na série, `s` abre um campo sem destino — então a tecla leva a tela para a parede e deixa o
   * pedido do campo para a barra que monta lá (uma vez; o `claim` é do teste seguinte).
   */
  it('`s` numa rota sem parede vai para /tv e deixa o campo pedido, uma vez', async () => {
    claimTvSearchRequest(); // zera um pedido de um teste anterior
    renderShell();
    await screen.findByTestId('screen');
    expect(screen.queryByRole('searchbox')).toBeNull();

    fireEvent.keyDown(window, { key: 's' });

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/tv?tv=1'));
    // O pedido sobreviveu à navegação e a próxima barra (a de /tv) o responde uma vez.
    expect(claimTvSearchRequest()).toBe(true);
    expect(claimTvSearchRequest()).toBe(false);
  });
});
