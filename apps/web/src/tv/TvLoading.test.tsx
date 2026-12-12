import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TvLoading } from './TvLoading';

/**
 * The one loading block of the TV mode (operator's correction 10, run anime-tracker-ui-v5).
 *
 * Every screen that is still reading used to say a loose «Carregando…» in its own words, with its
 * own spacing. The correction asks for a visible, consistent loading in the splash's language: the
 * AniDeck mark and the ring, one component, one announcement.
 */
afterEach(() => {
  cleanup();
});

describe('TvLoading', () => {
  it('announces the wait once, as a status with the visible label', () => {
    render(<TvLoading />);

    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Carregando');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });

  it('paints the splash language: the mark and the ring, both decoration', () => {
    render(<TvLoading />);

    const status = screen.getByRole('status');
    const mark = status.querySelector<HTMLImageElement>('.tv-loading-mark img');
    expect(mark?.getAttribute('src')).toContain('anideck-mark');
    expect(mark?.getAttribute('alt')).toBe('');
    expect(status.querySelector('.tv-loading-ring')).not.toBeNull();

    // The block is not interactive: no control the ring could land on while the screen loads.
    expect(status.querySelector('button, a, input')).toBeNull();
  });

  it('takes the label of the wait it announces', () => {
    render(<TvLoading label="Carregando a temporada…" />);

    expect(screen.getByRole('status').textContent).toContain('Carregando a temporada…');
  });
});
