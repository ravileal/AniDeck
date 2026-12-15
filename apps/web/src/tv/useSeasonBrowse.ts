import { useEffect, useState } from 'react';
import { currentSeasonWindow, fetchSeasonalAnime } from '../api/series';
import type { AnimeMetadataDTO } from '../api/types';

/**
 * The cour the search field opens on (operator's correction 8, run anime-tracker-ui-v5).
 *
 * The field used to open on an empty wall: the answers only existed after a term. On a television
 * that is a dead screen — nothing to look at and, with the caret in the field, nothing to walk. The
 * browse is the route the season screen already reads (`GET /api/v1/metadata/season`), asked once
 * when the field opens with no term, and dropped when the term takes over.
 *
 * The read is not restarted on every keystroke: `active` is the field's *no-term* state, so typing
 * the first character ends the browse and clearing the field starts one new read.
 */

/** How many cards the browse asks the route for — six lines of the wall at four per line. */
export const TV_SEASON_BROWSE_LIMIT = 24;

export interface SeasonBrowse {
  results: AnimeMetadataDTO[];
  loading: boolean;
  failed: boolean;
}

export function useSeasonBrowse(active: boolean): SeasonBrowse {
  const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!active) {
      setResults([]);
      setLoading(false);
      setFailed(false);
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    fetchSeasonalAnime(
      currentSeasonWindow(),
      { signal: controller.signal },
      TV_SEASON_BROWSE_LIMIT,
    ).then(
      (found) => {
        if (controller.signal.aborted) return;
        setResults(found);
        setLoading(false);
        setFailed(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setResults([]);
        setLoading(false);
        setFailed(true);
      },
    );

    return () => controller.abort();
  }, [active]);

  return { results, loading, failed };
}
