import { useCallback, useEffect, useState } from 'react';
import { SUGGESTION_LIMIT, searchAnime } from '../api/series';
import type { AnimeMetadataDTO } from '../api/types';
import { rankSuggestions } from '../pages/components/AnimeSearchPanel';
import { cachedAnswers, rememberAnswers } from './tvSearchReturn';

/**
 * The answers of the rail's query: one debounce, one read, one set of results (T66 §2).
 *
 * The provider owns the term — the field paints it — and this hook owns what the term produced: the
 * answers, the two status flags, and the rules that keep them agreeing. 250 ms of silence before the
 * api is asked (the desktop's suggestion debounce), a stale answer dropped when the query changed
 * under it, and the *cached* answers of a restored query painted on the first frame
 * (`tvSearchReturn`), so Voltar from a preview has a card under the ring before the new read lands.
 */
export interface SearchAnswers {
  results: AnimeMetadataDTO[];
  searching: boolean;
  failed: boolean;
  /** The query ended: the answers, the spinner and the failure leave in one commit. */
  reset: () => void;
}

/** `250 ms` of silence before AniList is asked — the desktop's suggestion debounce. */
export const TV_RAIL_SEARCH_DEBOUNCE_MS = 250;

export function useSearchAnswers(active: boolean, query: string, seedTerm: string): SearchAnswers {
  const [results, setResults] = useState<AnimeMetadataDTO[]>(() => cachedAnswers(seedTerm));
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);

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
          const ranked = rankSuggestions(found, query).slice(0, SUGGESTION_LIMIT);
          setResults(rememberAnswers(query, ranked));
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

  const reset = useCallback((): void => {
    setResults([]);
    setSearching(false);
    setFailed(false);
  }, []);

  return { results, searching, failed, reset };
}
