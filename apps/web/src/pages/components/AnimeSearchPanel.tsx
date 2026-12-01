import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, Item, ItemGrid, Section } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { ApiError } from '../../api/client';
import { toApiError } from '../../api/client';
import { searchAnime, titleInitials, titleMetaLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import { resultSubtitle } from './anime-search/combobox';
import { SEARCH_DEBOUNCE_MS, SUGGESTION_MIN_CHARS } from './anime-search/suggestions';

/**
 * The AniList search of the library (task T20.2, reworked by T21.1, T26.4, T42 and T48).
 *
 * Two pieces, one module because they speak the same vocabulary:
 *
 * - `AnimeSearchCombobox` (`anime-search/combobox.tsx`) is the type-ahead: it owns the input and the
 *   listbox under it, with the suggestion cache and the word-partial ranking in
 *   `anime-search/suggestions.ts`;
 * - `AnimeSearchPanel` is the result grid below the sidebar search, unchanged in behaviour except
 *   for the T42 rule: **a result only opens**. The cover `+` and its mode dialog are gone — the one
 *   place that adds a series is the preview page, which offers the same three modes.
 *
 * `addModeRows` (`anime-search/addModeRows.tsx`) stays with the search because it is the search's own
 * knowledge of what "add" can mean, and the preview renders exactly these rows. Everything here is
 * therefore re-exported from this one module: the pages import the search from `./AnimeSearchPanel`
 * and never from the feature folder.
 */

/** Gap of the result grid; the same 20 the library gallery uses. */
const RESULT_GRID_GAP = 20;

export interface AnimeSearchPanelHandle {
  /** Runs the pending search now, skipping the debounce (the page's Enter handling). */
  submitNow: () => void;
}

export interface AnimeSearchPanelProps {
  /** The term owned by the page's header search input. */
  term: string;
  /** Lets the page keep the panel mounted while a search is still in flight. */
  onSearchingChange?: (searching: boolean) => void;
}

/** One result: the poster, the romaji title and the api's meta line. The whole card only opens. */
function ResultTile({ anime }: { anime: AnimeMetadataDTO }): ReactElement {
  return (
    <Item
      variant="poster"
      media={{
        src: anime.coverImage,
        initials: titleInitials(anime.titleRomaji),
        alt: '',
      }}
      title={anime.titleRomaji}
      subtitle={resultSubtitle(anime)}
      meta={titleMetaLabel(anime)}
      // T42: the whole card is "open the preview". `/anilist/:id` resolves the tracked series itself
      // (it shows "Abrir na biblioteca" when the entry already exists), so the search needs no local
      // id and never creates one — the add verb lives on that page only.
      href={`/anilist/${anime.anilistId}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
    />
  );
}

export const AnimeSearchPanel = forwardRef<AnimeSearchPanelHandle, AnimeSearchPanelProps>(
  function AnimeSearchPanel({ term, onSearchingChange }, ref): ReactElement {
    const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ApiError | null>(null);
    const [searched, setSearched] = useState(false);

    const requestRef = useRef<AbortController | null>(null);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const searchTerm = term.trim();

    useEffect(() => {
      onSearchingChange?.(loading);
    }, [loading, onSearchingChange]);

    const runSearch = useCallback(async (value: string): Promise<void> => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;

      setLoading(true);
      setError(null);

      try {
        const found = await searchAnime(value, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setResults(found);
        setSearched(true);
        setLoading(false);
      } catch (reason) {
        if (controller.signal.aborted) return;
        // Keep `results` untouched: an api error never erases what the user was already reading.
        setError(toApiError(reason));
        setLoading(false);
      }
    }, []);

    const submitNow = useCallback((): void => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (searchTerm.length >= SUGGESTION_MIN_CHARS) void runSearch(searchTerm);
    }, [runSearch, searchTerm]);

    useImperativeHandle(ref, () => ({ submitNow }), [submitNow]);

    useEffect(() => {
      // One character is not a query (T42): the combobox applies the same floor, and neither half
      // of the search should spend an AniList call on it.
      if (searchTerm.length < SUGGESTION_MIN_CHARS) {
        requestRef.current?.abort();
        setLoading(false);
        setError(null);
        setResults([]);
        setSearched(false);
        return;
      }

      requestRef.current?.abort();
      setLoading(true);

      const timer = setTimeout(() => {
        void runSearch(searchTerm);
      }, SEARCH_DEBOUNCE_MS);
      timerRef.current = timer;

      return () => {
        clearTimeout(timer);
      };
    }, [runSearch, searchTerm]);

    return (
      <Section
        title="Busca no AniList"
        subtitle="Resultados do AniList para o termo digitado na barra acima."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error === null ? null : (
            <Alert
              tone="danger"
              title="Não foi possível buscar no AniList"
              action={
                <Button size="sm" variant="secondary" onClick={submitNow}>
                  Tentar novamente
                </Button>
              }
            >
              {error.message}
            </Alert>
          )}

          <ResultsBody
            results={results}
            loading={loading}
            searched={searched}
            hasError={error !== null}
            shortTerm={searchTerm.length < SUGGESTION_MIN_CHARS}
          />
        </div>
      </Section>
    );
  },
);

/** The four states of the result area: skeleton, "type something", the grid, "nothing found". */
function ResultsBody({
  results,
  loading,
  searched,
  hasError,
  shortTerm,
}: {
  results: readonly AnimeMetadataDTO[];
  loading: boolean;
  searched: boolean;
  hasError: boolean;
  shortTerm: boolean;
}): ReactElement | null {
  if (loading) {
    return (
      <div role="status" aria-label="Buscando animes">
        <ItemGrid
          items={[...results]}
          layout="grid"
          gap={RESULT_GRID_GAP}
          getKey={(anime) => anime.anilistId}
          renderItem={(anime) => <ResultTile anime={anime} />}
          loading
          skeletonCount={6}
        />
      </div>
    );
  }
  if (shortTerm && !hasError) {
    return (
      <EmptyState
        title="Busque um anime no AniList"
        description="Os resultados trazem o título romaji e os episódios; abra um para ver a ficha e adicionar à biblioteca."
      />
    );
  }
  if (results.length > 0) {
    return (
      <ItemGrid
        items={[...results]}
        layout="grid"
        gap={RESULT_GRID_GAP}
        getKey={(anime) => anime.anilistId}
        renderItem={(anime) => <ResultTile anime={anime} />}
      />
    );
  }
  if (searched && !hasError) {
    return (
      <EmptyState
        title="Nenhum anime encontrado"
        description="Tente outro título, em romaji, inglês ou japonês."
      />
    );
  }
  return null;
}

export {
  SEARCH_DEBOUNCE_MS,
  SUGGESTION_DEBOUNCE_MS,
  SUGGESTION_MIN_CHARS,
  partialMatchScore,
  rankSuggestions,
  suggestionFromCache,
} from './anime-search/suggestions';
export { addModeRows } from './anime-search/addModeRows';
export { AnimeSearchCombobox } from './anime-search/combobox';
