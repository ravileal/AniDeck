import type { ReactElement, RefObject } from 'react';

/**
 * `/tv/play`'s own chrome, painted above the library's overlay.
 *
 * The player library owns everything inside its stage. These two pieces are the route's, and they
 * exist for two viewer moments the library cannot express: a stop above the OSD (`TvPlayExit`) and
 * a sentence when the route has no answer to mount (`TvPlayNotice`). Keeping them here leaves
 * `TvPlayPage` as the player's lifecycle and key routing, which is what the quality ratchet asks.
 */

/**
 * The way out, painted whenever the player is mountable.
 *
 * The library's TV chrome paints no close button on purpose (the remote owns Esc/461), but a ring
 * that can only go down into the OSD has nowhere valid to go on `↑` — the library's own answer was
 * to hide the OSD and blur the ring. This is the stop `↑` from the progress bar reaches, and it is
 * always painted: a control that only appears once focused would still be an invisible focus the
 * moment the press lands.
 */
export function TvPlayExit({
  visible,
  exitRef,
  onLeave,
}: {
  visible: boolean;
  exitRef: RefObject<HTMLButtonElement>;
  onLeave: () => void;
}): ReactElement | null {
  if (!visible) return null;
  return (
    <button
      ref={exitRef}
      id="tv-play-exit"
      className="tv-play-exit"
      type="button"
      aria-label="Sair do player"
      onClick={onLeave}
    >
      Sair
    </button>
  );
}

/** A state that cannot be mounted (a reload, a bookmark, a hand-written URL, a dead player), never a black screen. */
export function TvPlayNotice({
  message,
  onLeave,
  onRetry,
}: {
  message: string | null;
  onLeave: () => void;
  /** Offered only when the failure is the player's: a route with no answer has nothing to retry. */
  onRetry?: () => void;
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
        Voltar para a série
      </button>
    </div>
  );
}
