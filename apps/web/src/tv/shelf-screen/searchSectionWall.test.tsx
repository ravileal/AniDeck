import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnimeMetadataDTO } from '../../api/types';
import { searchSectionOf } from './searchSection';
import { ShelfSection } from './ShelfSection';

/**
 * The wall a query paints, in the theme's terms (frente A2): the answers are **tiles of the same
 * wall** — a vertical grid at the 64px margin, never a one-line carousel and never carrying the
 * carousel's lateral arrows. The shell's own suite proves the field and the ring; this pins the
 * paint, which is what the shelf owns.
 */

const anime = (id: number, title: string): AnimeMetadataDTO => ({
  anilistId: id,
  malId: null,
  titleRomaji: title,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 12,
  status: 'FINISHED',
  coverImage: `https://img.invalid/${String(id)}.jpg`,
  bannerImage: null,
  airDates: {},
  relations: [],
});

const ANSWERS = [
  anime(101, 'Bleach'),
  anime(202, 'Bleach: Sennen Kessen-hen'),
  anime(303, 'Bleach the Movie'),
];

const paintSearch = (results: AnimeMetadataDTO[] = ANSWERS): HTMLElement => {
  const section = searchSectionOf({
    active: true,
    query: 'ble',
    results,
    searching: false,
    failed: false,
    browse: false,
    browseResults: [],
    browseLoading: false,
    browseFailed: false,
  });
  if (section === null) throw new Error('a standing query must build a section');

  const { container } = render(
    <ShelfSection
      section={section}
      sectionIndex={0}
      focusedId={null}
      columns={results.length}
      registerGrid={() => () => {}}
      registerCard={() => () => {}}
      onActivate={() => {}}
    />,
  );
  return container;
};

afterEach(() => {
  cleanup();
});

describe('«Resultados para …» on the wall', () => {
  it('paints the answers as a vertical grid of the theme, not as a carousel', () => {
    const wall = paintSearch();
    const grid = wall.querySelector('[data-tv-grid]');

    expect(grid).not.toBeNull();
    expect(grid?.getAttribute('data-tv-layout')).toBe('grid');
    expect(grid?.classList.contains('tv-library-grid')).toBe(true);
    expect(grid?.classList.contains('tv-home-row')).toBe(false);
    // Negative: the carousel's own layout class never reaches the answers.
    expect(wall.querySelector('.tv-home-row')).toBeNull();
  });

  it('never paints the carousel arrows — the wall has no sideways window', () => {
    const wall = paintSearch();

    expect(wall.querySelectorAll('[data-tv-row-step]')).toHaveLength(0);
    expect(wall.querySelector('[data-tv-row-overflow]')?.getAttribute('data-tv-row-overflow')).toBe(
      'false',
    );
  });

  it('keeps the theme card: one tile per answer, the 2:3 poster and the series title', () => {
    const wall = paintSearch();
    const tiles = Array.from(wall.querySelectorAll<HTMLElement>('[data-tv-card]'));

    expect(tiles).toHaveLength(3);
    expect(tiles.map((tile) => tile.getAttribute('data-card-id'))).toEqual([
      'search:101',
      'search:202',
      'search:303',
    ]);
    for (const tile of tiles) {
      expect(tile.classList.contains('tv-tile')).toBe(true);
      expect(tile.querySelector('.tv-tile-thumb')).not.toBeNull();
      expect(tile.querySelector('.tv-tile-title')).not.toBeNull();
    }
    expect(wall.textContent).toContain('Resultados para “ble”');
  });

  it('paints the status line under the heading when nothing matched, and no card at all', () => {
    const wall = paintSearch([]);
    const note = wall.querySelector('[data-tv-search-status]');

    expect(note?.textContent).toBe('Nenhum resultado para «ble».');
    expect(wall.querySelectorAll('[data-tv-card]')).toHaveLength(0);
    // The empty wall is still the grid: the same frame, with no tiles inside it.
    expect(wall.querySelector('[data-tv-grid]')?.getAttribute('data-tv-layout')).toBe('grid');
  });
});
