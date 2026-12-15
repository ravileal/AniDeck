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
  browse: false,
  browseResults: [],
  browseLoading: false,
  browseFailed: false,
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
    // The wait of a first query is the mode's one loading block, never a loose status line
    // (operator's v7 defect 3).
    const waiting = searchSectionOf(state({ searching: true, results: [] }));
    expect(waiting?.loading).toBe('Buscando…');
    expect(waiting?.note).toBeUndefined();
    expect(searchSectionOf(state({ failed: true, results: [] }))?.note).toBe('A busca falhou.');
    expect(searchSectionOf(state({ results: [] }))?.note).toBe('Nenhum resultado para «ble».');
  });

  it('lets «searching» win over a stale failure or a stale list', () => {
    const section = searchSectionOf(state({ searching: true, failed: true, results: [] }));
    expect(section?.loading).toBe('Buscando…');
    expect(section?.note).toBeUndefined();
  });

  it('keeps the answers on the wall while a new query is in flight', () => {
    // A re-query with an answer already painted says the wait on its own line: the wall never blinks.
    const section = searchSectionOf(state({ searching: true }));
    expect(section?.loading).toBeUndefined();
    expect(section?.note).toBe('Buscando…');
    expect(section?.cards).toHaveLength(1);
  });
});

/**
 * The field no longer opens on an empty wall (operator's correction 8, run anime-tracker-ui-v5): an
 * open field with no term paints the calendar cour — the same discovery route the season screen
 * already reads — as cards of the same wall. Typing takes the wall over; clearing gives it back.
 */
describe('searchSectionOf — the initial browse of the cour', () => {
  const browseState = (
    overrides: Partial<Parameters<typeof searchSectionOf>[0]> = {},
  ): Parameters<typeof searchSectionOf>[0] => ({
    ...state({ active: false, query: '', results: [] }),
    browse: true,
    browseResults: [anime(11, 'Sousou no Frieren'), anime(22, 'Dandadan')],
    ...overrides,
  });

  it('paints the cour as one section of the same wall while the field is open with no term', () => {
    const section = searchSectionOf(browseState());

    expect(section?.id).toBe('search');
    expect(section?.title).toBe('Em exibição nesta temporada');
    expect(section?.cards.map((card) => card.id)).toEqual(['search:11', 'search:22']);
    expect(section?.cards[0]?.kind).toBe('result');
    expect(section?.cards[0]?.href).toBe('/tv/anilist/11');
    expect(section?.note).toBeUndefined();
  });

  it('paints nothing while the field is closed', () => {
    expect(searchSectionOf(browseState({ browse: false }))).toBeNull();
  });

  it('says the browse is loading, failed, or that the cour is empty', () => {
    // The wait is the mode's one TvLoading block, not a status line (operator's correction 10).
    const loading = searchSectionOf(browseState({ browseLoading: true, browseResults: [] }));
    expect(loading?.loading).toBe('Carregando a temporada…');
    expect(loading?.note).toBeUndefined();
    expect(searchSectionOf(browseState({ browseFailed: true, browseResults: [] }))?.note).toBe(
      'Não foi possível carregar a temporada.',
    );
    expect(searchSectionOf(browseState({ browseResults: [] }))?.note).toBe(
      'Nenhum anime nesta temporada.',
    );
  });

  it('gives the typed answers priority over the browse, and the browse back when cleared', () => {
    const answering = searchSectionOf(browseState({ active: true, query: 'ble' }));
    expect(answering?.title).toBe('Resultados para “ble”');

    const browsing = searchSectionOf(browseState({ active: false, query: '' }));
    expect(browsing?.title).toBe('Em exibição nesta temporada');
  });
});
