import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { TvPageHistoryProvider, useTvPageHistory } from './tvPageHistory';

/**
 * S57 — the visit stack itself: pushes in access order without consecutive duplicates, pops
 * only the page under the viewer, and defaults to the fixed destination with no provider.
 */

function Probe(): ReactElement {
  const history = useTvPageHistory();
  const navigate = useNavigate();
  const location = useLocation();
  const [result, setResult] = useState('');
  return (
    <div>
      <span data-testid="result">{result}</span>
      <span data-testid="location">{`${location.pathname}${location.search}`}</span>
      <button type="button" onClick={() => navigate({ pathname: '/', search: '?tv=1' })}>
        go-a
      </button>
      <button type="button" onClick={() => navigate({ pathname: '/season', search: '?tv=1' })}>
        go-b
      </button>
      <button type="button" onClick={() => navigate({ pathname: '/series/1', search: '?tv=1' })}>
        go-c
      </button>
      <button type="button" onClick={() => navigate({ pathname: '/play', search: '?tv=1' })}>
        go-play
      </button>
      <button type="button" onClick={() => setResult(history.popPrevious() ?? 'null')}>
        pop
      </button>
      <button type="button" onClick={() => setResult(history.popReturn('/?tv=1'))}>
        pop-fallback
      </button>
    </div>
  );
}

const renderStack = (initial: string): void => {
  render(
    <MemoryRouter initialEntries={[initial]}>
      <TvPageHistoryProvider>
        <Routes>
          <Route path="/" element={<Probe />} />
          <Route path="/season" element={<Probe />} />
          <Route path="/series/:id" element={<Probe />} />
          <Route path="/play" element={<Probe />} />
        </Routes>
      </TvPageHistoryProvider>
    </MemoryRouter>,
  );
};

const result = (): string => screen.getByTestId('result').textContent ?? '';
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

afterEach(cleanup);

describe('TvPageHistoryProvider', () => {
  it('pops in access order and a second press before landing returns the same target', () => {
    renderStack('/?tv=1');
    press('go-b');
    press('go-c');

    // DURANTE: two pops with no navigation between them (the double-press window).
    press('pop');
    expect(result()).toBe('/season?tv=1');
    press('pop');

    // DEPOIS: idempotent — the season entry was not popped by the second press.
    expect(result()).toBe('/season?tv=1');
    expect(result()).not.toBe('/?tv=1');
  });

  it('a deep link pops to the fallback, and to null with no fallback', () => {
    renderStack('/series/1?tv=1');

    press('pop-fallback');
    expect(result()).toBe('/?tv=1');
    press('pop');
    expect(result()).toBe('null');
  });

  it('does not record the player: returning from /play leaves the previous page on top', () => {
    renderStack('/?tv=1');
    press('go-b');
    press('go-play');
    expect(screen.getByTestId('location').textContent).toBe('/play?tv=1');

    // Leaving the player — through its own Voltar or the browser's back — lands on the opener,
    // and the player is not a stop on top of the stack.
    press('go-b');
    expect(screen.getByTestId('location').textContent).toBe('/season?tv=1');

    press('pop-fallback');
    expect(result()).toBe('/?tv=1');
    expect(result()).not.toBe('/play?tv=1');
  });

  it('revisiting a page after popping to it records it again (forward is a new visit)', () => {
    renderStack('/?tv=1');
    press('go-b');
    press('pop');
    expect(result()).toBe('/?tv=1');

    // The viewer actually goes back to A and forward to B again: B is visited anew.
    press('go-a');
    press('go-b');
    press('pop');
    expect(result()).toBe('/?tv=1');
  });

  it('without a provider the consumer keeps the old fixed behavior', () => {
    render(
      <MemoryRouter initialEntries={['/season?tv=1']}>
        <Probe />
      </MemoryRouter>,
    );

    press('pop-fallback');
    expect(result()).toBe('/?tv=1');
    press('pop');
    expect(result()).toBe('null');
  });
});
