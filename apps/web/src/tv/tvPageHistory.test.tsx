import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { TvPageHistoryProvider, useTvPageHistory } from './tvPageHistory';

/**
 * S57 — the visit stack itself: pushes in access order without consecutive duplicates, pops
 * only the page under the viewer, and defaults to the fixed destination with no provider.
 */

function Probe(): ReactElement {
  const history = useTvPageHistory();
  const navigate = useNavigate();
  const [result, setResult] = useState('');
  return (
    <div>
      <span data-testid="result">{result}</span>
      <button type="button" onClick={() => navigate({ pathname: '/tv', search: '?tv=1' })}>
        go-a
      </button>
      <button type="button" onClick={() => navigate({ pathname: '/tv/season', search: '?tv=1' })}>
        go-b
      </button>
      <button type="button" onClick={() => navigate({ pathname: '/tv/series/1', search: '?tv=1' })}>
        go-c
      </button>
      <button type="button" onClick={() => setResult(history.popPrevious() ?? 'null')}>
        pop
      </button>
      <button type="button" onClick={() => setResult(history.popReturn('/tv?tv=1'))}>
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
          <Route path="/tv" element={<Probe />} />
          <Route path="/tv/season" element={<Probe />} />
          <Route path="/tv/series/:id" element={<Probe />} />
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
    renderStack('/tv?tv=1');
    press('go-b');
    press('go-c');

    // DURANTE: two pops with no navigation between them (the double-press window).
    press('pop');
    expect(result()).toBe('/tv/season?tv=1');
    press('pop');

    // DEPOIS: idempotent — the season entry was not popped by the second press.
    expect(result()).toBe('/tv/season?tv=1');
    expect(result()).not.toBe('/tv?tv=1');
  });

  it('a deep link pops to the fallback, and to null with no fallback', () => {
    renderStack('/tv/series/1?tv=1');

    press('pop-fallback');
    expect(result()).toBe('/tv?tv=1');
    press('pop');
    expect(result()).toBe('null');
  });

  it('revisiting a page after popping to it records it again (forward is a new visit)', () => {
    renderStack('/tv?tv=1');
    press('go-b');
    press('pop');
    expect(result()).toBe('/tv?tv=1');

    // The viewer actually goes back to A and forward to B again: B is visited anew.
    press('go-a');
    press('go-b');
    press('pop');
    expect(result()).toBe('/tv?tv=1');
  });

  it('without a provider the consumer keeps the old fixed behavior', () => {
    render(
      <MemoryRouter initialEntries={['/tv/season?tv=1']}>
        <Probe />
      </MemoryRouter>,
    );

    press('pop-fallback');
    expect(result()).toBe('/tv?tv=1');
    press('pop');
    expect(result()).toBe('null');
  });
});
