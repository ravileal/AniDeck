import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvHomeTile } from './TvHomeTile';
import type { TvHomeCard } from './types';

/**
 * The tile, alone: the poster, the initials when there is no poster, the two live lines, the badge
 * and the progress bar — and the one aria label that speaks all of it. The page's suite proves the
 * three shelves paint it; this proves the tile paints what the card says and nothing it does not.
 */

const card = (overrides: Partial<TvHomeCard> = {}): TvHomeCard => ({
  id: 'library:series:9',
  memoryId: 'series:9',
  kind: 'series',
  title: 'Bloom Into You',
  episode: null,
  meta: 'TV · 2018 · 13 eps',
  badge: null,
  progress: null,
  cover: 'https://img.invalid/9.jpg',
  wide: 'https://img.invalid/9-wide.jpg',
  still: null,
  href: '/series/9',
  anilistId: null,
  seriesId: 9,
  ...overrides,
});

const renderTile = (overrides: Partial<TvHomeCard> = {}, focused = false, dimmed?: boolean) => {
  const onActivate = vi.fn();
  const register = vi.fn();
  render(
    <TvHomeTile
      card={card(overrides)}
      focused={focused}
      dimmed={dimmed}
      register={register}
      onActivate={onActivate}
    />,
  );
  return { onActivate, register };
};

afterEach(() => {
  cleanup();
});

describe('<TvHomeTile />', () => {
  it('paints the poster and the title, and says the three facts in the aria label', () => {
    const { register } = renderTile();

    expect(document.querySelector('.tv-tile-thumb img')?.getAttribute('src')).toBe(
      'https://img.invalid/9.jpg',
    );
    const tile = screen.getByRole('button');
    expect(tile.getAttribute('aria-label')).toBe('Bloom Into You, TV · 2018 · 13 eps');
    expect(tile.getAttribute('data-card-id')).toBe('library:series:9');
    expect(tile.getAttribute('data-kind')).toBe('series');
    expect(register).toHaveBeenCalled();
  });

  it('paints the initials when the series has no poster', () => {
    renderTile({ cover: null });

    const initials = document.querySelector('.tv-tile-initials');
    expect(initials?.textContent).toBe('BI');
    expect(document.querySelector('.tv-tile-thumb img')).toBeNull();
  });

  it('adds the episode line, the badge and the progress bar for a live card', () => {
    renderTile({
      id: 'continue:series:9',
      episode: 'S01E07',
      badge: 'faltam 12 min',
      progress: 50,
    });

    expect(screen.getByText('S01E07')).toBeTruthy();
    expect(screen.getByText('faltam 12 min')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Progresso do episódio' });
    expect(bar.getAttribute('aria-valuenow')).toBe('50');
    expect((bar as HTMLElement).style.width).toBe('50%');
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(
      'Bloom Into You, S01E07, TV · 2018 · 13 eps, faltam 12 min',
    );
  });

  it('paints the library card without an episode line or a bar', () => {
    renderTile();

    expect(document.querySelector('.tv-tile-episode')).toBeNull();
    expect(document.querySelector('.tv-tile-meta')).toBeNull();
    expect(document.querySelector('.tv-tile-submeta')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.querySelector('.tv-tile-badge')).toBeNull();
  });

  it('prints the score and studio line when the library card carries one', () => {
    renderTile({ submeta: '7.7 · LIDENFILMS' });

    const submeta = document.querySelector('.tv-tile-submeta');
    expect(submeta?.textContent).toBe('7.7 · LIDENFILMS');
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(
      'Bloom Into You, TV · 2018 · 13 eps, 7.7 · LIDENFILMS',
    );
  });

  it('omits the score and studio line for an empty submeta', () => {
    renderTile({ submeta: '' });
    expect(document.querySelector('.tv-tile-submeta')).toBeNull();
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe(
      'Bloom Into You, TV · 2018 · 13 eps',
    );
  });

  it('marks the focused card and only that one', () => {
    renderTile({}, true);
    expect(screen.getByRole('button').getAttribute('data-focused')).toBe('true');
    cleanup();
    renderTile({}, false);
    expect(screen.getByRole('button').getAttribute('data-focused')).toBe('false');
  });

  it('paints the wall’s dimmed flag, and defaults to not dimmed', () => {
    renderTile({}, false, true);
    expect(screen.getByRole('button').getAttribute('data-dimmed')).toBe('true');
    cleanup();
    renderTile({}, false, false);
    expect(screen.getByRole('button').getAttribute('data-dimmed')).toBe('false');
    cleanup();
    renderTile();
    expect(screen.getByRole('button').getAttribute('data-dimmed')).toBe('false');
  });

  it('opens the card on a click — the mouse path and OK end in the same call', () => {
    const { onActivate } = renderTile();
    fireEvent.click(screen.getByRole('button'));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});
