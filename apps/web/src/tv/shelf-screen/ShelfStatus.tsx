import type { ReactElement } from 'react';
import type { ApiError } from '../../api/client';
import { TvLoading } from '../TvLoading';

/**
 * The library's three status lines, painted above the wall.
 *
 * While a query owns the wall they would sit above the results talking about a shelf that is not
 * there (T66 §2), so `hidden` takes them all out at once instead of each line testing the search.
 *
 * The wait itself is not a line of this file any more: it is the one `TvLoading` block (operator's
 * correction 10, run anime-tracker-ui-v5).
 */
export interface ShelfStatusProps {
  error: ApiError | null;
  /** The first answer has not landed and there is nothing to paint yet. */
  loading: boolean;
  /** Answered, and the library is empty. */
  empty: boolean;
  /** A query owns the wall: the library has nothing to say about it. */
  hidden: boolean;
}

export function ShelfStatus({
  error,
  loading,
  empty,
  hidden,
}: ShelfStatusProps): ReactElement | null {
  if (hidden) return null;

  return (
    <>
      {error === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar a biblioteca: {error.message}
        </p>
      )}

      {loading ? <TvLoading /> : null}

      {empty ? (
        <p className="tv-home-status" role="status">
          Nada por aqui ainda. Use a busca na barra lateral para adicionar um anime.
        </p>
      ) : null}
    </>
  );
}
