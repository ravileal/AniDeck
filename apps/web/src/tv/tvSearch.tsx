import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SUGGESTION_LIMIT, searchAnime } from '../api/series';
import type { AnimeMetadataDTO } from '../api/types';
import { rankSuggestions } from '../pages/components/AnimeSearchPanel';

/**
 * The TV search, as the shell holds it (T66 §2).
 *
 * The field lives in the rail and the answers live on the wall, which are two different subtrees of
 * the shell — so the state lives in the shell and both sides read it here:
 *
 * - the rail paints the **field** (`components/TvRailSearch`): typing, the × button, `↓` into the
 *   results, Escape;
 * - the shelf paints the **results** as its own full-size tiles (`TvShelfPage`): heading, status,
 *   the ring's walk, OK on the TV preview.
 *
 * What this module deliberately does not do is draw anything. It is the query, the answers and the
 * one verb that leaves the screen (the preview route), so a second screen could show the same
 * results without a second copy of the fetch.
 */

/** `250 ms` of silence before AniList is asked — the desktop's suggestion debounce. */
export const TV_RAIL_SEARCH_DEBOUNCE_MS = 250;

/** Below two characters the term is not a query and never reaches the api. */
export const TV_RAIL_SEARCH_MIN_CHARS = 2;

export interface TvSearch {
  /** What the viewer typed, untrimmed: it is what the field paints. */
  term: string;
  /** The trimmed query that reached the api. */
  query: string;
  /** `true` while a query is active — the main area then paints results instead of the shelf. */
  active: boolean;
  /** The answers, ranked the way the desktop ranks them and capped at `SUGGESTION_LIMIT`. */
  results: readonly AnimeMetadataDTO[];
  /** A request is in flight (or waiting for the debounce). */
  searching: boolean;
  /** The last request failed. */
  failed: boolean;
  /** Bumped when the field must take the caret: a cleared query, the × button. */
  fieldToken: number;
  setTerm: (value: string) => void;
  /** Empty the field, put the shelf back and the caret in the field. */
  clear: () => void;
  /** Open the TV preview of one answer (`/tv/anilist/:id`). */
  open: (anime: AnimeMetadataDTO) => void;
}

/** The search of a screen mounted without a shell. */
export const NO_SEARCH: TvSearch = Object.freeze({
  term: '',
  query: '',
  active: false,
  results: [],
  searching: false,
  failed: false,
  fieldToken: 0,
  setTerm: () => {},
  clear: () => {},
  open: () => {},
});

export const TvSearchContext = createContext<TvSearch>(NO_SEARCH);

/** The shell's search; `NO_SEARCH` outside a shell. */
export function useTvSearch(): TvSearch {
  return useContext(TvSearchContext);
}

/**
 * The provider the shell mounts around the rail and the main area.
 *
 * The term is the field's, and everything else follows it: two characters arm a query, 250 ms of
 * silence send it, and the answer replaces the shelf while the query stands. Clearing empties all of
 * it in one commit, which is what makes the wall come back in the same frame the results leave.
 */
export function TvSearchProvider({ children }: { children: ReactNode }): ReactElement {
  const navigate = useNavigate();
  const { search: locationSearch } = useLocation();
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fieldToken, setFieldToken] = useState(0);

  const query = term.trim();
  const active = query.length >= TV_RAIL_SEARCH_MIN_CHARS;

  useEffect(() => {
    if (!active) {
      setResults([]);
      setSearching(false);
      setFailed(false);
      return undefined;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchAnime(query, { signal: controller.signal }).then(
        (found) => {
          if (controller.signal.aborted) return;
          setResults(rankSuggestions(found, query).slice(0, SUGGESTION_LIMIT));
          setSearching(false);
          setFailed(false);
        },
        () => {
          if (controller.signal.aborted) return;
          setResults([]);
          setSearching(false);
          setFailed(true);
        },
      );
    }, TV_RAIL_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, query]);

  const clear = useCallback((): void => {
    setTerm('');
    setResults([]);
    setSearching(false);
    setFailed(false);
    setFieldToken((current) => current + 1);
  }, []);

  const open = useCallback(
    (anime: AnimeMetadataDTO): void => {
      // The query string travels with the route: `?tv=1` keeps a laptop preview in the 10-foot
      // layout, and the rail's own destinations do the same.
      navigate({ pathname: `/tv/anilist/${String(anime.anilistId)}`, search: locationSearch });
    },
    [locationSearch, navigate],
  );

  const value = useMemo<TvSearch>(
    () => ({
      term,
      query,
      active,
      results,
      searching,
      failed,
      fieldToken,
      setTerm,
      clear,
      open,
    }),
    [active, clear, failed, fieldToken, open, query, results, searching, term],
  );

  return <TvSearchContext.Provider value={value}>{children}</TvSearchContext.Provider>;
}
