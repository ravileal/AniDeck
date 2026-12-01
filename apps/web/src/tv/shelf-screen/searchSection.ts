import type { AnimeMetadataDTO } from '../../api/types';
import { resultCard } from './cards';
import type { TvHomeSection } from './types';

/**
 * The wall a query paints in place of the shelves (T66 §2).
 *
 * One section, the search's own: same heading style, same `tv-home-grid`, same tiles — so the ring,
 * the column measurement and the scroll pass need no second path. The note under the heading is the
 * status the rail used to paint inside itself («Buscando…», the failure, «Nenhum resultado»).
 */

/** The bits of the shell's search this section reads; a plain object so a test can state one. */
export interface SearchState {
  active: boolean;
  /** The trimmed query that reached the api — what the heading quotes. */
  query: string;
  results: readonly AnimeMetadataDTO[];
  searching: boolean;
  failed: boolean;
}

/** The status line under the heading, or `undefined` when the answers speak for themselves. */
function searchNoteOf(search: SearchState): string | undefined {
  if (search.searching) return 'Buscando…';
  if (search.failed) return 'A busca falhou.';
  if (search.results.length === 0) return `Nenhum resultado para «${search.query}».`;
  return undefined;
}

/** The results as one section of the same wall, or `null` while no query stands. */
export function searchSectionOf(search: SearchState): TvHomeSection | null {
  if (!search.active) return null;
  return {
    id: 'search',
    title: `Resultados para “${search.query}”`,
    cards: search.results.map(resultCard),
    note: searchNoteOf(search),
  };
}
