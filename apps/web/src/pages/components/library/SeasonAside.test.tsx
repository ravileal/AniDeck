import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnimeMetadataDTO } from '../../../api/types';
import { SeasonAside } from './SeasonAside';

/**
 * T-H6 (presentation half) acceptance for **Lançando agora**.
 *
 * The block is a full-width strip under the library, not a narrow side column: four row cards per
 * line, cover beside the title. The props contract is untouched — the same `season`, `year`, `data`,
 * `loading`, `error` and `onRetry` — so the page keeps owning the read and only the shape changed.
 */

const anime = (anilistId: number, title: string): AnimeMetadataDTO => ({
  anilistId,
  malId: null,
  titleRomaji: title,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2026,
  episodesTotal: 12,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
});

const season = [
  anime(1, 'Cyberpunk: Edgerunners 2'),
  anime(2, 'Tempal: Item no Chikara'),
  anime(3, 'Overgeared'),
  anime(4, 'Sousou no Frieren'),
  anime(5, 'Witch Hat Atelier'),
];

const renderAside = (
  overrides: Partial<Parameters<typeof SeasonAside>[0]> = {},
): ReturnType<typeof render> =>
  render(
    <MemoryRouter>
      <SeasonAside
        season="AUTUMN"
        year={2026}
        data={season}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        {...overrides}
      />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SeasonAside strip', () => {
  it('renders the cour as a full-width strip of four items per line', () => {
    const { container } = renderAside();

    const strip = screen.getByLabelText('Lançando agora');
    expect(strip.tagName).toBe('ASIDE');
    expect(strip.style.width).toBe('100%');
    expect(within(strip).getByRole('heading', { name: 'Lançando agora' })).toBeTruthy();
    expect(within(strip).getByText('Temporada outono de 2026')).toBeTruthy();

    const grid = container.querySelector<HTMLElement>('.ui-item-grid');
    expect(grid?.classList.contains('ui-item-grid--grid')).toBe(true);
    // Four columns, declared once: the strip never turns into a second library.
    expect(grid?.getAttribute('data-cols')).toBe('4');
    expect(grid?.style.getPropertyValue('--ui-item-grid-cols')).toBe('4');
  });

  it('lays every item as a row card: cover beside the title, linking to the preview', () => {
    const { container } = renderAside();

    const cells = container.querySelectorAll('.ui-item-grid > li');
    expect(cells).toHaveLength(season.length);

    const first = cells[0] as HTMLElement;
    const card = first.querySelector<HTMLElement>('.ui-item');
    // `start` is the thumbnail-beside-text row; a poster tile would be `top`.
    expect(card?.classList.contains('ui-item--start')).toBe(true);
    expect(card?.classList.contains('ui-item--poster')).toBe(false);
    expect(within(first).getByText('Cyberpunk: Edgerunners 2')).toBeTruthy();
    expect(first.querySelector('a')?.getAttribute('href')).toBe('/anilist/1');
    // The same meta line the rest of the gallery uses, at the app's 12px floor.
    const meta = first.querySelector<HTMLElement>('.ui-item-meta');
    expect(meta?.textContent).toContain('TV');
    expect(meta?.textContent).toContain('2026');
    expect((meta?.firstElementChild as HTMLElement).style.fontSize).toBe('12px');
  });

  it('keeps the error state and its retry', () => {
    const onRetry = vi.fn();
    renderAside({ data: null, error: 'fora do ar', onRetry });

    expect(screen.getByText('Não foi possível carregar os lançamentos.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps the loading and empty states', () => {
    const { container, unmount } = renderAside({ data: null, loading: true });

    expect(screen.getByRole('status', { name: 'Carregando lançamentos' })).toBeTruthy();
    // Four skeletons: the strip's width, not a two-column aside's.
    expect(container.querySelectorAll('.ui-item-grid > li')).toHaveLength(4);

    unmount();
    renderAside({ data: [] });
    expect(screen.getByText('Nenhum lançamento para esta temporada.')).toBeTruthy();
  });
});
