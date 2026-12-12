import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AnimeMetadataDTO } from '../api/types';
import { searchReturnOf, tvSearchTermOf } from './tvSearchReturn';
import { TV_RAIL_SEARCH_DEBOUNCE_MS, useSearchAnswers } from './useSearchAnswers';
import { useSeasonBrowse } from './useSeasonBrowse';

export { TV_RAIL_SEARCH_DEBOUNCE_MS };

/**
 * The TV search, as the shell holds it (T66 §2).
 *
 * The field lives in the rail and the answers on the wall — two subtrees of the shell, so the state
 * lives in the shell and both sides read it here:
 *
 * - the rail paints the **field** and the shelf the **results**, as its own tiles (`TvShelfPage`).
 */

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
  /**
   * The field is open with no standing query (operator's correction 8, run anime-tracker-ui-v5):
   * the wall paints the cour instead of an empty screen.
   */
  browse: boolean;
  /** The cour the browse paints. */
  browseResults: readonly AnimeMetadataDTO[];
  browseLoading: boolean;
  browseFailed: boolean;
  /** The bar says the field opened or closed; the wall reads this as "paint the cour". */
  setBrowsing: (open: boolean) => void;
  /** Bumped when the field must take the caret: a cleared query, the × button. */
  fieldToken: number;
  setTerm: (value: string) => void;
  /** Empty the field, put the shelf back and leave the caret in the field. */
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
  browse: false,
  browseResults: [],
  browseLoading: false,
  browseFailed: false,
  setBrowsing: () => {},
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
 * The term is the field's and everything else follows it: two characters arm a query, 250 ms of
 * silence send it, the answer replaces the shelf while the query stands, and clearing empties it in
 * one commit. It opens with the term a preview carried back (`tvSearchReturn`) — answers included —
 * so Voltar from a result lands on that search with a card under the ring.
 */
export function TvSearchProvider({ children }: { children: ReactNode }): ReactElement {
  const navigate = useNavigate();
  const { search: locationSearch, state } = useLocation();
  const seed = tvSearchTermOf(state);
  const [term, setTerm] = useState(seed);
  const [fieldToken, setFieldToken] = useState(0);
  /*
   * The field is the bar's to open and close, but the wall paints the browse, so the one flag is
   * held here (operator's correction 8, run anime-tracker-ui-v5). It exists only while the field is
   * open, and only paints the cour while no query stands.
   */
  const [browsing, setBrowsing] = useState(false);

  const query = term.trim();
  const active = query.length >= TV_RAIL_SEARCH_MIN_CHARS;
  const { results, searching, failed, reset } = useSearchAnswers(active, query, seed);
  const browse = useSeasonBrowse(browsing && !active);

  const clear = useCallback((): void => {
    setTerm('');
    reset();
    setFieldToken((current) => current + 1);
  }, [reset]);

  const open = useCallback(
    (anime: AnimeMetadataDTO): void => {
      // `?tv=1` keeps a laptop preview in the 10-foot layout; the state is what Voltar gives back.
      navigate(
        { pathname: `/tv/anilist/${String(anime.anilistId)}`, search: locationSearch },
        { state: searchReturnOf('result', term) },
      );
    },
    [locationSearch, navigate, term],
  );

  const value = useMemo<TvSearch>(
    () => ({
      term,
      query,
      active,
      results,
      searching,
      failed,
      browse: browsing,
      browseResults: browse.results,
      browseLoading: browse.loading,
      browseFailed: browse.failed,
      setBrowsing,
      fieldToken,
      setTerm,
      clear,
      open,
    }),
    [
      active,
      browse.failed,
      browse.loading,
      browse.results,
      browsing,
      clear,
      failed,
      fieldToken,
      open,
      query,
      results,
      searching,
      term,
    ],
  );

  return <TvSearchContext.Provider value={value}>{children}</TvSearchContext.Provider>;
}
