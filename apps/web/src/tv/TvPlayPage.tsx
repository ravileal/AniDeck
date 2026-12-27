import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { playerCredential } from '../player/playbackTarget';
import type { PlayerHandle, PlayerReport } from '../player/playerMount';
import { reportProgress } from '../player/progressReport';
import { usePlayerKeys } from '../player/usePlayerKeys';
import { tvRingSession, useTvRing } from '../player/useTvRing';
import { useNextEpisode } from './episode/nextEpisode';
import { TvPlayNotice } from './TvPlayChrome';
import {
  TvPlayBackButton,
  TvPlayFullscreenButton,
  usePlayerFullscreen,
  usePlayerIdle,
} from './TvPlayFullscreen';
import { isAppRuntime } from './layout';
import { readTvPlayState, tvPlayReturnPath, tvPlayState } from './tvPlayState';
import { tvPlayMountTarget, useTvPlayLoad, useTvPlayMount } from './useTvPlayMount';
import './tvPlay.css';

/** Localiza a barra superior do player e cria slot no início para o botão voltar. */
function usePlayerTopBar(
  hostRef: RefObject<HTMLDivElement | null>,
  active: boolean,
): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!active) {
      setSlot(null);
      return;
    }
    const host = hostRef.current;
    if (host === null) return;
    const sync = (): void => {
      const top = host.querySelector<HTMLElement>('.pl-top');
      if (!top) {
        setSlot(null);
        return;
      }
      let next = top.querySelector<HTMLElement>('[data-tv-play-back-slot="true"]');
      if (!next || next.parentElement !== top) {
        next = document.createElement('div');
        next.setAttribute('data-tv-play-back-slot', 'true');
        next.style.display = 'contents';
        top.insertBefore(next, top.firstChild);
      }
      setSlot((prev) => (prev === next ? prev : next));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(host, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      host.querySelector('[data-tv-play-back-slot="true"]')?.remove();
    };
  }, [active, hostRef]);
  return slot;
}

/** No app, abre o player em landscape e restaura ao sair. */
function useAppLandscape(): void {
  useEffect(() => {
    if (!isAppRuntime()) return;
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
      unlock?: () => void;
    };
    if (typeof orientation?.lock !== 'function') return;
    void orientation.lock('landscape').catch(() => undefined);
    return () => {
      try {
        orientation.unlock?.();
      } catch {
        /* ignore */
      }
    };
  }, []);
}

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
 * 2. **`onClose` is a route, not a browser gesture.** Esc and webOS' 461 — the whole way out on a
 *    TV, where the library paints no close button — land in `onClose`, which navigates back to
 *    `/tv/series/:id`: a *route*, so it works from a deep link where `history.back()` has nowhere to
 *    go, and the only exit the screen offers. The episode the viewer left is restored by
 *    `tvFocusMemory`, written by the series screen before it pushed this route.
 * 3. **`onReport` is the existing progress route.** The player reports `{position,duration}` and
 *    this screen POSTs it to `/api/v1/episodes/:id/progress` with `X-Player-Token` from the same
 *    `/playback` answer that carried the base — one writer, one `watched` verdict.
 *
 * The playback itself is *the answer the series screen already had* (`location.state`), so this
 * route never re-reads `/playback`: a stale read would open a different torrent than the one the
 * viewer pressed OK on. A state that cannot be mounted (a reload, a hand-written URL) paints a
 * sentence and a way out instead of an empty black screen — and so does a player that never answers
 * (`usePlayerLoad.ts`), which is the failure the TV and the desktop both reported as a frozen screen.
 */
export function TvPlayPage(): ReactElement {
  useAppLandscape();
  const location = useLocation();
  const navigate = useNavigate();
  // `readTvPlayState` builds a fresh object, and the mount must not see a new one on every render
  // (it would destroy and remount the player): the route's own `state` is the identity.
  const routeState = location.state;
  const state = useMemo(() => readTvPlayState(routeState), [routeState]);
  const sectionRef = useRef<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<PlayerHandle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    isFullscreen,
    toggle: toggleFullscreen,
    request: requestFullscreen,
  } = usePlayerFullscreen(sectionRef);

  const seriesId = state?.seriesId ?? null;
  const target = useMemo(() => tvPlayMountTarget(state?.playback ?? null), [state]);
  /**
   * The player's own load state (unreachable origin, a file that never starts). The route mounts
   * the library only once the origin answered, and a failure is a sentence with a retry — never the
   * spinner the viewer used to be left on.
   */
  const {
    failure,
    phase: loadPhase,
    retry,
  } = useTvPlayLoad({
    state,
    hostRef,
    target,
    error,
    onError: setError,
  });

  const leave = useCallback((): void => {
    // `replace`: the player route must not be a stop in the history the back key walks — Esc twice
    // has to land on the shelf, not oscillate between the player and the series. The player is
    // not recorded in the visit stack (`tvPageHistory`), so leaving goes straight to the origin
    // the play carried (run anime-tracker-ui-v6, defeito 10): `/` for a play born on the home,
    // `/series/:id` for one born on the series page.
    navigate(state?.returnTo ?? tvPlayReturnPath(seriesId), { replace: true });
  }, [navigate, seriesId, state?.returnTo]);

  /** The player's report, written through the route the player itself used to call. */
  const onReport = useCallback(
    (payload: PlayerReport): void => {
      if (state === null) return;
      void reportProgress(
        {
          episodeId: state.episodeId,
          token: playerCredential(state.playback),
          origin: window.location.origin,
        },
        payload,
      );
    },
    [state],
  );

  /* --- the next episode ------------------------------------------------------ */

  /**
   * "Próximo episódio" is a real action (T40 §2): the plan for *this* route, or `null` while the
   * season is being read. `useNextEpisode` owns the per-series cache and the ordering rule, so this
   * screen only decides what to do with the answer (the pill's `onNext`).
   */
  const { ready, next } = useNextEpisode(seriesId, state?.episodeId ?? null);

  /**
   * The pill's action: the same route, with the next answer as its state (T40 §2).
   *
   * The next answer carries its own `playback.subtitle` verdict; the player derives the track from
   * that file, so nothing about the previous episode's subtitle travels with the route.
   */
  const goNext = useCallback((): void => {
    if (next === null || state === null) return;
    navigate('/play', {
      replace: true,
      state: tvPlayState({
        playback: next.playback,
        title: next.title,
        seriesId,
        episodeId: next.episodeId,
        // The origin survives the pill: leaving after «Próximo episódio» lands where the viewer
        // started, not on a guessed screen (run anime-tracker-ui-v6, defeito 10).
        returnTo: state.returnTo,
      }),
    });
  }, [navigate, next, seriesId, state]);

  useTvPlayMount({
    state,
    hostRef,
    handleRef,
    ready,
    loadPhase,
    next,
    onNext: goNext,
    onClose: leave,
    onReport,
    onError: setError,
  });

  /**
   * The remote, routed: `usePlayerKeys` gives the library every press the route's ring does not own
   * (`useTvRing`), and the ring restarts from its opening stop whenever the mount identity changes.
   */
  const ringKey = useTvRing(hostRef, tvRingSession(state, failure));
  /** The route this press will land on when the viewer leaves (defeito 10). */
  const returnTo = state?.returnTo ?? tvPlayReturnPath(seriesId);
  usePlayerKeys({ handleRef, beforeKey: ringKey });

  const mounted = state !== null && target.key !== null && loadPhase === 'ready';
  const idle = usePlayerIdle(hostRef, mounted && failure === null);
  const appRuntime = isAppRuntime();
  const topBar = usePlayerTopBar(hostRef, mounted && failure === null);

  useEffect(() => {
    if (appRuntime && mounted && failure === null) requestFullscreen();
  }, [appRuntime, mounted, failure, requestFullscreen]);

  useEffect(() => {
    return () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const active = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      if (!active) return;
      try {
        void (document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      } catch {
        /* ignore */
      }
    };
  }, []);

  return (
    <section
      className="tv-play"
      aria-label="Player"
      data-tv-play
      data-app-runtime={appRuntime ? 'true' : 'false'}
      ref={sectionRef}
    >
      <div className="tv-play-host" ref={hostRef} data-tv-play-host />

      {mounted && failure === null ? (
        topBar ? (
          createPortal(<TvPlayBackButton idle={idle} onBack={leave} integrated />, topBar)
        ) : (
          <TvPlayBackButton idle={idle} onBack={leave} />
        )
      ) : null}

      {mounted && failure === null && !appRuntime ? (
        <TvPlayFullscreenButton
          isFullscreen={isFullscreen}
          idle={idle}
          onToggle={toggleFullscreen}
        />
      ) : null}

      <TvPlayNotice
        message={failure}
        onLeave={leave}
        backLabel={returnTo === '/' ? 'Voltar' : 'Voltar para a série'}
        {...(state === null || target.key === null ? {} : { onRetry: retry })}
      />
    </section>
  );
}
