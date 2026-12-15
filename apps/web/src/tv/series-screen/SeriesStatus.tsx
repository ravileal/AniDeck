import type { ReactElement } from 'react';
import { TvLoading } from '../TvLoading';

/**
 * The three lines the screen says about the read itself: it failed, it is running, it landed empty.
 *
 * They are one component because they are one decision — never two lines at once, and never an
 * "empty season" before the api has answered (T83 §1). The wait is the mode's one `TvLoading` block
 * (operator's correction 10, run anime-tracker-ui-v5).
 */
export interface SeriesStatusProps {
  /** The api's refusal, in its own words; `null` when the read is fine. */
  error: string | null;
  /** The season is being read and there is nothing to paint yet. */
  loading: boolean;
  /** The api answered and the season has no episodes. */
  empty: boolean;
}

export function SeriesStatus({ error, loading, empty }: SeriesStatusProps): ReactElement {
  return (
    <>
      {error === null ? null : (
        <p className="tv-series-status" role="alert">
          Não foi possível carregar a série: {error}
        </p>
      )}

      {loading ? <TvLoading /> : null}

      {empty ? (
        <p className="tv-series-status" role="status">
          Esta série ainda não tem episódios.
        </p>
      ) : null}
    </>
  );
}
