import type { ReactElement } from 'react';

/**
 * `/tv/play`'s own chrome, painted above the library's overlay.
 *
 * The player library owns everything inside its stage. This piece is the route's, and it exists
 * for one viewer moment the library cannot express: a sentence when the route has no answer to
 * mount (`TvPlayNotice`). Keeping it here leaves `TvPlayPage` as the player's lifecycle and key
 * routing, which is what the quality ratchet asks.
 *
 * There is deliberately no close button here. The TV remote owns the way out: Voltar (Esc, webOS'
 * 461) reaches the library's `onClose`, which this route turns into `/tv/series/:id`. A button in
 * the corner would only be a ring stop the remote's own key makes redundant. The desktop player
 * keeps its `#player-close` — that is the library's desktop chrome, mounted by `PlayerModal`
 * without `tv`, not this route's.
 */

/** A state that cannot be mounted (a reload, a bookmark, a hand-written URL, a dead player), never a black screen. */
export function TvPlayNotice({
  message,
  onLeave,
  onRetry,
  backLabel = 'Voltar para a série',
}: {
  message: string | null;
  onLeave: () => void;
  /** Offered only when the failure is the player's: a route with no answer has nothing to retry. */
  onRetry?: () => void;
  /**
   * The way out's words, from the play's origin (run anime-tracker-ui-v6, defeito 10): «Voltar para a
   * série» only when the series is behind it; a play born on the home says «Voltar».
   */
  backLabel?: string;
}): ReactElement | null {
  if (message === null) return null;
  return (
    <div className="tv-play-notice" role="alert">
      <p className="tv-play-notice-text">{message}</p>
      {onRetry === undefined ? null : (
        <button type="button" className="tv-play-back" onClick={onRetry} autoFocus>
          Tentar de novo
        </button>
      )}
      <button type="button" className="tv-play-back" onClick={onLeave}>
        {backLabel}
      </button>
    </div>
  );
}
