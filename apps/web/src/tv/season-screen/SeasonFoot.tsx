import type { ReactElement } from 'react';
import { TvLoading } from '../TvLoading';

/**
 * The foot of the list, which is the lazy list's own status line: a page in flight, the invitation
 * to keep going, the end of the cour (with how many entries it holds) and the retry of a failed
 * page.
 *
 * "The end is a state, not a loop" (T63 §3): once the route says there is no next page the foot
 * says «Fim da temporada» and no further request leaves the screen.
 */
export interface SeasonFootProps {
  loading: boolean;
  hasNext: boolean;
  error: string | null;
  /** How many entries the cour holds so far. */
  count: number;
  onRetry: () => void;
}

export function SeasonFoot(props: SeasonFootProps): ReactElement {
  const { count, error, hasNext, loading, onRetry } = props;

  return (
    <div className="tv-season-foot" data-tv-season-foot>
      {loading ? (
        // The next page is the mode's one loading block (operator's correction 10), kept inline.
        <div className="tv-season-loading-block" data-tv-season-loading>
          <TvLoading label="Carregando mais lançamentos…" compact />
        </div>
      ) : null}
      {error === null && !loading && hasNext ? (
        <p className="tv-season-more" role="status" data-tv-season-more>
          Desça até o fim para carregar mais
        </p>
      ) : null}
      {!hasNext && !loading ? (
        <p className="tv-season-end" role="status" data-tv-season-end>
          {`Fim da temporada · ${String(count)} ${count === 1 ? 'anime' : 'animes'}`}
        </p>
      ) : null}
      {error !== null ? (
        <button type="button" className="tv-season-retry" onClick={onRetry}>
          Tentar de novo
        </button>
      ) : null}
    </div>
  );
}
