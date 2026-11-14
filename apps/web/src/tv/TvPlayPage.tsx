import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { playbackTarget, playerBase, playerCredential } from '../player/playbackTarget';
import { mountPlayer } from '../player/playerMount';
import type { PlayerHandle, PlayerReport } from '../player/playerMount';
import { reportProgress } from '../player/progressReport';
import { usePlayerKeys } from '../player/usePlayerKeys';
import { readTvPlayState, tvPlayReturnPath } from './tvPlayState';
import './tvPlay.css';

/**
 * `/tv/play` — the player, inside the app (T38).
 *
 * Before the player UI was a library, this route did not exist: the TV screen navigated to the
 * player's own origin (`location.href = playerUrl`) and came back with `history.back()` against a
 * *fresh document*. Two things were lost in that trip — the app's own chrome (fine) and, on the way
 * back, every bit of state except what `tvFocusMemory` had written down.
 *
 * Mounted here the player is a route of *this* app: same origin, same document, same router. That
 * buys three things the plan asked for and one it did not:
 *
 * 1. **The remote's keys are routed, not shared.** The library has no `window` listener; it exports
 *    `handleKey()` and answers `true` for the keys it consumed. This screen installs the only
 *    listener in the capture phase on `window` and swallows exactly the presses the player took, so
 *    one press is one action — and while the route is up the focus ring is not even mounted (the
 *    router swaps the screen), which is the strongest form of "the ring does not react".
 * 2. **`onClose` is a route, not a browser gesture.** Esc, webOS' 461 and the player's own close
 *    button all land in `onClose`, which navigates back to `/tv/series/:id` — a *route*, so it works
 *    from a deep link where `history.back()` has nowhere to go. The episode the viewer left is
 *    restored by `tvFocusMemory`, written by the series screen before it pushed this route.
 * 3. **`onReport` is the existing progress route.** The player reports `{position,duration}` and
 *    this screen POSTs it to `/api/v1/episodes/:id/progress` with `X-Player-Token` from the same
 *    `/playback` answer that carried the base — one writer, one `watched` verdict.
 *
 * The playback itself is *the answer the series screen already had* (`location.state`), so this
 * route never re-reads `/playback`: a stale read would open a different torrent than the one the
 * viewer pressed OK on. A state that cannot be mounted (a reload, a hand-written URL) paints a
 * sentence and a way out instead of an empty black screen.
 */
export function TvPlayPage(): ReactElement {
  const location = useLocation();
  const navigate = useNavigate();
  const state = readTvPlayState(location.state);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<PlayerHandle | null>(null);
  const [error, setError] = useState<string | null>(null);

  const seriesId = state?.seriesId ?? null;
  const leave = useCallback((): void => {
    // `replace`: the player route must not be a stop in the history the back key walks — Esc twice
    // has to land on the shelf, not oscillate between the player and the series.
    navigate(tvPlayReturnPath(seriesId), { replace: true });
  }, [navigate, seriesId]);

  /** The player's report, written through the route the player itself used to call. */
  const report = useCallback(
    (target: { episodeId: number | null; token: string }, payload: PlayerReport): void => {
      void reportProgress(
        { episodeId: target.episodeId, token: target.token, origin: window.location.origin },
        payload,
      );
    },
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (state === null) {
      // A reload, a bookmark, a hand-written URL: there is no answer to mount, and an empty black
      // screen would read as a crash. The sentence is the route's whole behaviour in that case.
      setError('Nenhum episódio para tocar. Abra o player pela página da série.');
      return;
    }
    if (host === null) return;

    const baseUrl = playerBase(state.playback);
    const target = playbackTarget(state.playback);
    if (baseUrl === null || target === null) {
      setError('O player não informou o arquivo deste episódio.');
      return;
    }

    const token = playerCredential(state.playback);
    let handle: PlayerHandle;
    try {
      handle = mountPlayer(host, {
        baseUrl,
        token,
        target,
        autoplay: true,
        translate: state.translate,
        title: state.title,
        onClose: leave,
        onReport: (payload) => report({ episodeId: state.episodeId, token }, payload),
      });
    } catch {
      // The library throws on a target it cannot normalise (no hash, no ref); that is a sentence
      // for the viewer, never an exception out of an effect.
      setError('Não foi possível abrir o player deste episódio.');
      return;
    }

    handleRef.current = handle;
    return () => {
      handleRef.current = null;
      handle.destroy();
    };
  }, [leave, report, state]);

  /**
   * The remote, routed. Capture phase on `window`, and only the presses the player consumed are
   * swallowed: the library's `handleKey` is the single authority on what a key means while it is up.
   */
  usePlayerKeys(handleRef);

  return (
    <section className="tv-play" aria-label="Player" data-tv-play>
      <div className="tv-play-host" ref={hostRef} data-tv-play-host />

      {error === null ? null : (
        <div className="tv-play-notice" role="alert">
          <p className="tv-play-notice-text">{error}</p>
          <button type="button" className="tv-play-back" onClick={leave}>
            Voltar para a série
          </button>
        </div>
      )}
    </section>
  );
}
