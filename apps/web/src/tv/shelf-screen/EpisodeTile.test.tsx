import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeTile } from './EpisodeTile';
import type { TvHomeCard } from './types';

/**
 * The episode card of «Lançando recentemente». The page's suite proves it lands in the carousel;
 * this proves the card is an **episode** (16:9 still, code, title, chip) and not a poster of the
 * series, that it keeps the ring's contract attributes, and that a missing still falls back to the
 * series' wide art instead of a broken image.
 */
const card = (overrides: Partial<TvHomeCard> = {}): TvHomeCard => ({
  id: 'recent:series:4',
  memoryId: 'series:4',
  kind: 'series',
  title: 'Yagate Kimi ni Naru',
  episode: 'S01E02',
  meta: 'O episódio',
  badge: 'há 2 dias',
  progress: null,
  cover: 'https://img.invalid/cover-4.jpg',
  wide: 'https://img.invalid/banner-4.jpg',
  still: 'https://img.invalid/still-4.jpg',
  href: '/tv/series/4',
  anilistId: null,
  seriesId: 4,
  ...overrides,
});

const renderTile = (overrides: Partial<TvHomeCard> = {}, focused = false, dimmed = false) => {
  const onActivate = vi.fn();
  const register = vi.fn();
  render(
    <EpisodeTile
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
  vi.restoreAllMocks();
});

describe('<EpisodeTile />', () => {
  it('paints the 16:9 still, the series eyebrow, the code and the episode title', () => {
    renderTile();

    const tile = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });
    expect(tile.classList.contains('tv-episode-tile')).toBe(true);
    expect(tile.querySelector('.tv-episode-still')).not.toBeNull();
    expect(tile.querySelector('img')?.getAttribute('src')).toBe('https://img.invalid/still-4.jpg');
    expect(tile.querySelector('.tv-episode-series')?.textContent).toBe('Yagate Kimi ni Naru');
    expect(tile.querySelector('.tv-tile-episode')?.textContent).toBe('S01E02');
    expect(tile.querySelector('.tv-tile-meta')?.textContent).toBe('O episódio');
    expect(tile.querySelector('.tv-tile-badge')?.textContent).toBe('há 2 dias');
  });

  it('is an episode card, not the poster card: no 2:3 title block inside it', () => {
    renderTile();

    const tile = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });
    expect(tile.querySelector('.tv-tile-title')).toBeNull();
    expect(tile.querySelector('.tv-tile-thumb')).not.toBeNull();
  });

  it('prints the episode title when there is one, and no series-facts line when there is not', () => {
    renderTile({ meta: '' });
    expect(document.querySelector('.tv-tile-meta')).toBeNull();
    cleanup();

    renderTile({ meta: 'Episódio 2' });
    expect(document.querySelector('.tv-tile-meta')?.textContent).toBe('Episódio 2');
  });

  it('falls back from the still to the wide art to the poster, and to initials at the end', () => {
    renderTile({ still: null });
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      'https://img.invalid/banner-4.jpg',
    );
    cleanup();

    renderTile({ still: null, wide: null });
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      'https://img.invalid/cover-4.jpg',
    );
    cleanup();

    renderTile({ still: null, wide: null, cover: null });
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.tv-tile-initials')?.textContent).toBe('YK');
  });

  it('advances the same fallback chain on load error: still, wide, poster, initials (spec 53)', () => {
    renderTile();
    // ANTES: the episode still is painted, no initials behind it.
    const still = document.querySelector('img');
    if (!(still instanceof HTMLImageElement)) throw new Error('still missing before the error');
    expect(still.getAttribute('src')).toBe('https://img.invalid/still-4.jpg');
    expect(document.querySelector('.tv-tile-initials')).toBeNull();

    // DURANTE→DEPOIS, one step at a time: each 404 hands over to the next art.
    fireEvent.error(still);
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      'https://img.invalid/banner-4.jpg',
    );
    expect(document.querySelector('.tv-tile-initials')).toBeNull();

    const wide = document.querySelector('img');
    if (!(wide instanceof HTMLImageElement)) throw new Error('wide art missing');
    fireEvent.error(wide);
    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      'https://img.invalid/cover-4.jpg',
    );

    const poster = document.querySelector('img');
    if (!(poster instanceof HTMLImageElement)) throw new Error('poster missing');
    fireEvent.error(poster);
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.tv-tile-initials')?.textContent).toBe('YK');
  });

  it('carries the ring contract: card id, kind, focused and dimmed flags', () => {
    renderTile({}, true, false);
    const tile = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });
    expect(tile.getAttribute('data-tv-card')).not.toBeNull();
    expect(tile.getAttribute('data-card-id')).toBe('recent:series:4');
    expect(tile.getAttribute('data-kind')).toBe('series');
    expect(tile.getAttribute('data-focused')).toBe('true');
    expect(tile.getAttribute('data-dimmed')).toBe('false');
    expect(tile.getAttribute('tabindex')).toBe('-1');

    cleanup();
    renderTile({}, false, true);
    const dimmed = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });
    expect(dimmed.getAttribute('data-focused')).toBe('false');
    expect(dimmed.getAttribute('data-dimmed')).toBe('true');
  });

  it('opens the series on one click, the same verb OK presses', () => {
    const { onActivate } = renderTile();
    fireEvent.click(screen.getByRole('button', { name: /Yagate Kimi ni Naru/ }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('prints the progress bar only when the card carries progress', () => {
    renderTile();
    expect(screen.queryByRole('progressbar')).toBeNull();

    cleanup();
    renderTile({ progress: 40 });
    expect(
      screen
        .getByRole('progressbar', { name: 'Progresso do episódio' })
        .getAttribute('aria-valuenow'),
    ).toBe('40');
  });
});
