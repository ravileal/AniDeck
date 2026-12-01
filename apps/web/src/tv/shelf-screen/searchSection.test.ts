import { describe, expect, it } from 'vitest';
import type { AnimeMetadataDTO } from '../../api/types';
import { searchSectionOf } from './searchSection';

/**
 * The wall a query paints (T66 §2): the heading, the tiles and the one status line under it. What
 * this guards is that the status line is a *value of the search*, not a branch inside the render —
 * the four states are four answers, and no state paints two of them at once.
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

const state = (overrides: Partial<Parameters<typeof searchSectionOf>[0]> = {}) => ({
  active: true,
  query: 'ble',
  results: [anime(101, 'Bleach')],
  searching: false,
  failed: false,
  ...overrides,
});

describe('searchSectionOf', () => {
  it('paints nothing while no query stands', () => {
    expect(searchSectionOf(state({ active: false }))).toBeNull();
  });

  it('paints the answers as one section of the same wall', () => {
    const section = searchSectionOf(
      state({ results: [anime(101, 'Bleach'), anime(202, 'Bleach II')] }),
    );

    expect(section?.id).toBe('search');
    expect(section?.title).toBe('Resultados para “ble”');
    expect(section?.cards.map((card) => card.id)).toEqual(['search:101', 'search:202']);
    expect(section?.cards[0]?.kind).toBe('result');
    expect(section?.cards[0]?.href).toBe('/tv/anilist/101');
    expect(section?.note).toBeUndefined();
  });

  it('says what the rail used to say: searching, failed, nothing found', () => {
    expect(searchSectionOf(state({ searching: true, results: [] }))?.note).toBe('Buscando…');
    expect(searchSectionOf(state({ failed: true, results: [] }))?.note).toBe('A busca falhou.');
    expect(searchSectionOf(state({ results: [] }))?.note).toBe('Nenhum resultado para «ble».');
  });

  it('lets «searching» win over a stale failure or a stale list', () => {
    const section = searchSectionOf(state({ searching: true, failed: true, results: [] }));
    expect(section?.note).toBe('Buscando…');
  });
});
