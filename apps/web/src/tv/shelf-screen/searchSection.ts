import type { AnimeMetadataDTO } from '../../api/types';
import { resultCard } from './cards';
import type { TvHomeSection } from './types';

/**
 * The wall a query paints in place of the shelves (T66 §2), and the cour the field opens on
 * (operator's correction 8, run anime-tracker-ui-v5).
 *
 * One section, the search's own: same heading style, same `tv-home-grid`, same tiles — so the ring,
 * the column measurement and the scroll pass need no second path. The note under the heading is the
 * status the rail used to paint inside itself («Buscando…», the failure, «Nenhum resultado»).
 *
 * Since the v5 corrections the field no longer opens on an empty wall: with no term typed it paints
 * the calendar cour — the same discovery route the season screen already reads — as the same cards,
 * and the browse leaves the moment a term stands.
 */

/** The heading of the browse wall; a constant so the screen and the tests quote one string. */
export const SEASON_BROWSE_TITLE = 'Em exibição nesta temporada';

/** The bits of the shell's search this section reads; a plain object so a test can state one. */
export interface SearchState {
  active: boolean;
  /** The trimmed query that reached the api — what the heading quotes. */
  query: string;
  results: readonly AnimeMetadataDTO[];
  searching: boolean;
  failed: boolean;
  /** The field is open with no standing query: the cour is the wall. */
  browse: boolean;
  /** The cour the browse paints. */
  browseResults: readonly AnimeMetadataDTO[];
  browseLoading: boolean;
  browseFailed: boolean;
}

/**
 * The status line under the results heading, or `undefined` when the answers speak for themselves.
 *
 * The wait of a **first** query is not a line: it is the mode's one loading block (`TvLoading`,
 * `searchSectionOf`). A re-query with answers already on the wall keeps them and says the wait here,
 * so the screen never blinks between two keystrokes.
 */
function searchNoteOf(search: SearchState): string | undefined {
  if (search.searching) return search.results.length === 0 ? undefined : 'Buscando…';
  if (search.failed) return 'A busca falhou.';
  if (search.results.length === 0) return `Nenhum resultado para «${search.query}».`;
  return undefined;
}

/** The status line under the browse heading, or `undefined` while the cour paints itself. */
function browseNoteOf(search: SearchState): string | undefined {
  if (search.browseLoading) return undefined;
  if (search.browseFailed) return 'Não foi possível carregar a temporada.';
  if (search.browseResults.length === 0) return 'Nenhum anime nesta temporada.';
  return undefined;
}

/** The two ways out of a query that found nothing (run anime-tracker-ui-v6, defect 11). */
export const EMPTY_SEARCH_ACTIONS = [
  {
    id: 'empty:season',
    label: 'Lançamentos',
    description: 'Ver os animes que estão saindo nesta temporada',
    to: '/tv/season',
  },
  {
    id: 'empty:library',
    label: 'Biblioteca',
    description: 'Voltar para as estantes',
    to: '/tv',
  },
] as const;

/** The results as one section of the same wall, or `null` while no query stands. */
export function searchSectionOf(search: SearchState): TvHomeSection | null {
  if (search.active) {
    const empty =
      search.results.length === 0 && !search.searching && !search.failed
        ? {
            // The status line still names the miss; the empty state answers it with the ways out.
            text: 'Escolha por onde continuar:',
            actions: EMPTY_SEARCH_ACTIONS.map((action) => ({ ...action })),
          }
        : undefined;
    return {
      id: 'search',
      title: `Resultados para “${search.query}”`,
      cards: search.results.map(resultCard),
      // The first answer is still being read: the mode's one loading block, exactly as the cour.
      loading: search.searching && search.results.length === 0 ? 'Buscando…' : undefined,
      note: searchNoteOf(search),
      empty,
    };
  }
  if (!search.browse) return null;
  return {
    id: 'search',
    title: SEASON_BROWSE_TITLE,
    cards: search.browseResults.map(resultCard),
    // The wait is the mode's one loading block (operator's correction 10), never a loose line.
    loading: search.browseLoading ? 'Carregando a temporada…' : undefined,
    note: browseNoteOf(search),
  };
}
