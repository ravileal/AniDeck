import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { playbackTarget, playerBase, playerCredential } from '../player/playbackTarget';
import { mountPlayer } from '../player/playerMount';
import type { PlayerHandle, PlayerReport } from '../player/playerMount';
import { reportProgress } from '../player/progressReport';
import { usePlayerKeys } from '../player/usePlayerKeys';
import { tvRingSession, useTvRing } from '../player/useTvRing';
import { useNextEpisode } from './episode/nextEpisode';
import { TvPlayExit, TvPlayNotice } from './TvPlayChrome';
import { readTvPlayState, tvPlayReturnPath, tvPlayState } from './tvPlayState';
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
  // `readTvPlayState` builds a fresh object, and the mount effect must not see a new one on every
  // render (it would destroy and remount the player): the route's own `state` is the identity.
  const routeState = location.state;
  const state = useMemo(() => readTvPlayState(routeState), [routeState]);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<PlayerHandle | null>(null);
  const exitRef = useRef<HTMLButtonElement | null>(null);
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

  /* --- the next episode ------------------------------------------------------ */

  /**
   * "Próximo episódio" is a real action (T40 §2): the plan for *this* route, or `null` while the
   * season is being read. `useNextEpisode` owns the per-series cache and the ordering rule, so this
   * screen only decides what to do with the answer (the pill's `onNext`).
   */
  const plan = useNextEpisode(seriesId, state?.episodeId ?? null);
  const { ready, next: nextEpisode } = plan;

  /**
   * The pill's action: the same route, with the next answer as its state (T40 §2).
   *
   * The next answer carries its own `playback.subtitle` verdict; the player derives the track from
   * that file, so nothing about the previous episode's subtitle travels with the route.
   */
  const goNext = useCallback((): void => {
    if (nextEpisode === null || state === null) return;
    navigate('/tv/play', {
      replace: true,
      state: tvPlayState({
        playback: nextEpisode.playback,
        title: nextEpisode.title,
        seriesId,
        episodeId: nextEpisode.episodeId,
      }),
    });
  }, [navigate, nextEpisode, seriesId, state]);

  useEffect(() => {
    const host = hostRef.current;
    if (state === null) {
      // A reload, a bookmark, a hand-written URL: there is no answer to mount, and an empty black
      // screen would read as a crash. The sentence is the route's whole behaviour in that case.
      setError('Nenhum episódio para tocar. Abra o player pela página da série.');
      return;
    }
    if (host === null || !ready) return;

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
        // No subtitle option: the library confirms the track from the file itself, and the route
        // state only carries the api's verdict for the badge (`playback.subtitle`).
        // The bar's label, episode first: the pair the 0.4.0 library paints as
        // `.pl-title-ep` / `.pl-title-series` — the host owns the split, the library owns the look.
        title: state.title,
        // The TV asks for TV (T40 §2): the library then paints neither the fullscreen button nor the
        // (x) — a remote has its own keys for both, and the screen just showed the viewer a row of
        // buttons they cannot press. `onNext` is what makes the "Próximo episódio" pill exist at all.
        tv: true,
        ...(nextEpisode === null ? {} : { onNext: goNext }),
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
  }, [goNext, leave, nextEpisode, ready, report, state]);

  /**
   * The remote, routed: `usePlayerKeys` gives the library every press the route's ring does not own
   * (`useTvRing`), and the ring restarts from its opening stop whenever the mount identity changes.
   */
  const ringKey = useTvRing(hostRef, exitRef, tvRingSession(state, error));
  usePlayerKeys({ handleRef, beforeKey: ringKey });

  return (
    <section className="tv-play" aria-label="Player" data-tv-play>
      <div className="tv-play-host" ref={hostRef} data-tv-play-host />

      <TvPlayExit visible={state !== null && error === null} exitRef={exitRef} onLeave={leave} />
      <TvPlayNotice message={error} onLeave={leave} />
    </section>
  );
}
