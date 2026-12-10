import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContinueBand } from './ContinueBand';
import type { TvHomeCard } from './types';

/**
 * The wide band, as a component: the art, the HUD over it, the Stories dots and the two icon
 * arrows. The page's suite proves the pager moves the ring; this proves the band paints what the
 * card says, that the arrows are the pager's verbs and not the card's, and that a card without art
 * or progress degrades without a broken frame.
 */
const card = (overrides: Partial<TvHomeCard> = {}): TvHomeCard => ({
  id: 'continue:series:4',
  memoryId: 'series:4',
  kind: 'series',
  title: 'Yagate Kimi ni Naru',
  episode: 'S01E03',
  meta: 'TV · 2018 · 13 eps',
  badge: 'faltam 4 min',
  progress: 83,
  cover: 'https://img.invalid/cover-4.jpg',
  wide: 'https://img.invalid/banner-4.jpg',
  still: null,
  href: '/tv/series/4',
  anilistId: null,
  seriesId: 4,
  ...overrides,
});

const renderBand = (
  options: {
    card?: Partial<TvHomeCard>;
    index?: number;
    count?: number;
    focused?: boolean;
  } = {},
) => {
  const onActivate = vi.fn();
  const onCycle = vi.fn();
  const registerCard = vi.fn();
  render(
    <ContinueBand
      section={{ id: 'continue', title: 'Continuar assistindo' }}
      card={card(options.card)}
      index={options.index ?? 1}
      count={options.count ?? 4}
      focused={options.focused ?? true}
      registerCard={registerCard}
      onActivate={onActivate}
      onCycle={onCycle}
    />,
  );
  return { onActivate, onCycle, registerCard };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('<ContinueBand />', () => {
  it('prints the art, the eyebrow, the title and the episode line from the card', () => {
    renderBand();

    const art = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });
    expect(art.querySelector('.tv-continue-art img')?.getAttribute('src')).toBe(
      'https://img.invalid/banner-4.jpg',
    );
    expect(document.querySelector('.tv-continue-eyebrow')?.textContent).toBe('TV · 2018 · 13 eps');
    expect(document.querySelector('.tv-continue-title')?.textContent).toBe('Yagate Kimi ni Naru');
    expect(document.querySelector('.tv-continue-episode')?.textContent).toBe(
      'S01E03 · faltam 4 min',
    );
    expect(
      screen
        .getByRole('progressbar', { name: 'Progresso do episódio' })
        .getAttribute('aria-valuenow'),
    ).toBe('83');
    // The band carries no 2:3 poster: the art is the banner, full-bleed under the HUD.
    expect(document.querySelector('.tv-tile-thumb')).toBeNull();
  });

  it('draws one Stories dot per entry, with the on-screen one lit and the count spoken', () => {
    renderBand({ index: 1, count: 4 });

    const dots = Array.from(document.querySelectorAll<HTMLElement>('[data-tv-band-dot]'));
    expect(dots).toHaveLength(4);
    expect(dots.map((dot) => dot.getAttribute('data-active'))).toEqual([
      'false',
      'true',
      'false',
      'false',
    ]);
    expect(document.querySelector('[data-tv-band-dots]')?.getAttribute('aria-label')).toBe(
      'Episódio 2 de 4',
    );
    // Negative: the count is the dots, not a «2/4» caption.
    expect(document.body.textContent).not.toMatch(/\d\/\d/);
  });

  it('keeps the ring state on the card and the HUD outside the focus rectangle', () => {
    renderBand({ focused: true });
    const button = screen.getByRole('button', { name: /Yagate Kimi ni Naru/ });

    expect(button.getAttribute('data-focused')).toBe('true');
    // The band is a single stop: it is never one of the dimmed siblings.
    expect(button.getAttribute('data-dimmed')).toBe('false');
    expect(button.getAttribute('data-card-id')).toBe('continue:series:4');

    cleanup();
    renderBand({ focused: false });
    expect(
      screen.getByRole('button', { name: /Yagate Kimi ni Naru/ }).getAttribute('data-focused'),
    ).toBe('false');
  });

  it('opens the series on a click — the card owns OK and the pointer alike', () => {
    const { onActivate, onCycle } = renderBand();

    fireEvent.click(screen.getByRole('button', { name: /Yagate Kimi ni Naru/ }));
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onCycle).not.toHaveBeenCalled();
  });

  it('pages with the two icon arrows, never navigating and never captioning them', () => {
    const { onActivate, onCycle } = renderBand();
    const prev = document.querySelector<HTMLElement>('[data-tv-band-step="prev"]');
    const next = document.querySelector<HTMLElement>('[data-tv-band-step="next"]');

    expect(prev?.getAttribute('aria-label')).toBe('Episódio anterior');
    expect(next?.getAttribute('aria-label')).toBe('Próximo episódio');
    // Icon only: a chevron painted by the component, an empty text node.
    expect(prev?.textContent).toBe('');
    expect(next?.textContent).toBe('');
    expect(prev?.querySelector('svg')).not.toBeNull();
    expect(next?.querySelector('svg')).not.toBeNull();

    fireEvent.click(next as HTMLElement);
    expect(onCycle).toHaveBeenCalledTimes(1);
    expect(onCycle).toHaveBeenCalledWith(1);
    // The pager is not the card: a click on an arrow must not open the series.
    expect(onActivate).not.toHaveBeenCalled();

    fireEvent.click(prev as HTMLElement);
    expect(onCycle).toHaveBeenLastCalledWith(-1);
  });

  it('degrades without art and without progress instead of painting an empty frame', () => {
    renderBand({ card: { wide: null, cover: null, progress: null, badge: null } });

    // No art: the title's initials, the same fallback the poster tile uses.
    expect(document.querySelector('.tv-continue-art img')).toBeNull();
    expect(document.querySelector('.tv-tile-initials')?.textContent).toBe('YK');
    // No progress reported: no progress bar, and no «NaN%» anywhere.
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.querySelector('.tv-continue-episode')?.textContent).toBe('S01E03');
  });

  it('falls back to the poster when the series has no banner', () => {
    renderBand({ card: { wide: null } });
    expect(document.querySelector('.tv-continue-art img')?.getAttribute('src')).toBe(
      'https://img.invalid/cover-4.jpg',
    );
  });
});
