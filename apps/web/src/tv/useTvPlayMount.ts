import { useCallback, useEffect } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { PlaybackDTO } from '../api/types';
import { playbackTarget, playerBase, playerCredential } from '../player/playbackTarget';
import { mountPlayer } from '../player/playerMount';
import type { PlayerHandle, PlayerReport } from '../player/playerMount';
import { usePlayerLoad } from '../player/usePlayerLoad';
import type { PlayerLoadPhase } from '../player/usePlayerLoad';
import type { NextEpisode } from './episode/nextEpisode';
import type { TvPlayState } from './tvPlayState';

/**
 * The library mount of `/tv/play`, as one concern (T38).
 *
 * The route owns three things — what it can mount, when it may mount it, and what to do when the
 * library throws. They are one effect because the library's `mount` takes the whole answer at once
 * and its cleanup is the `destroy` of that same handle; keeping them here leaves `TvPlayPage` as
 * the load state, the chrome and the key routing (which is what the quality ratchet asks for).
 *
 * Two gates decide the mount. `ready` is the next-episode read, because the library paints the
 * "Próximo episódio" pill only when `onNext` was passed at mount time. `loadPhase` is the player
 * origin's own answer (`usePlayerLoad.ts`): mounting before it lands is what used to leave a dead
 * player on screen.
 */

/** What the route can mount right now: the base and a stable key for the target. */
export interface TvPlayMountTarget {
  baseUrl: string | null;
  /** A stable identity of the target; `null` when the answer names nothing playable. */
  key: string | null;
}

/** `playbackTarget` builds a fresh object, so the mount keys on this string instead. */
export function tvPlayMountTarget(playback: PlaybackDTO | null): TvPlayMountTarget {
  const baseUrl = playerBase(playback);
  const target = playbackTarget(playback);
  if (target === null) return { baseUrl, key: null };
  return {
    baseUrl,
    key:
      target.kind === 'torrent' ? `torrent:${target.hash}:${target.index}` : `local:${target.ref}`,
  };
}

/**
 * The load state of the route's player, ready to paint: `usePlayerLoad` plus the retry that also
 * clears a mount error. Kept here so the screen only names it.
 */
export function useTvPlayLoad({
  state,
  hostRef,
  target,
  error,
  onError,
}: {
  state: TvPlayState | null;
  hostRef: RefObject<HTMLDivElement | null>;
  target: TvPlayMountTarget;
  /** The sentence of a mount that could not happen; `null` when there is none. */
  error: string | null;
  onError: (message: string | null) => void;
}): { failure: string | null; phase: PlayerLoadPhase; retry: () => void } {
  const {
    phase,
    message,
    retry: retryLoad,
  } = usePlayerLoad({
    hostRef,
    baseUrl: target.baseUrl,
    mode: state?.playback.mode ?? null,
    active: state !== null && target.key !== null,
  });
  const retry = useCallback((): void => {
    onError(null);
    retryLoad();
  }, [onError, retryLoad]);
  return { failure: error ?? message, phase, retry };
}

export interface TvPlayMountOptions {
  state: TvPlayState | null;
  hostRef: RefObject<HTMLDivElement | null>;
  handleRef: MutableRefObject<PlayerHandle | null>;
  /** The next-episode read settled for this route. */
  ready: boolean;
  loadPhase: PlayerLoadPhase;
  next: NextEpisode | null;
  /** `onNext` of the pill; `null` when there is no next episode. */
  onNext: () => void;
  onClose: () => void;
  /** The progress report of this episode. */
  onReport: (payload: PlayerReport) => void;
  /** A mount that cannot happen, as a sentence for the viewer. */
  onError: (message: string) => void;
}

/** Mounts the library once the gates are open; destroys it when any of them closes. */
export function useTvPlayMount({
  state,
  hostRef,
  handleRef,
  ready,
  loadPhase,
  next,
  onNext,
  onClose,
  onReport,
  onError,
}: TvPlayMountOptions): void {
  useEffect(() => {
    const host = hostRef.current;
    if (state === null) {
      // A reload, a bookmark, a hand-written URL: there is no answer to mount, and an empty black
      // screen would read as a crash.
      onError('Nenhum episódio para tocar. Abra o player pela página da série.');
      return;
    }
    if (host === null || !ready || loadPhase !== 'ready') return;

    const baseUrl = playerBase(state.playback);
    const target = playbackTarget(state.playback);
    if (baseUrl === null || target === null) {
      onError('O player não informou o arquivo deste episódio.');
      return;
    }

    let handle: PlayerHandle;
    try {
      handle = mountPlayer(host, {
        baseUrl,
        token: playerCredential(state.playback),
        target,
        autoplay: true,
        // No subtitle option: the library confirms the track from the file itself, and the route
        // state only carries the api's verdict for the badge (`playback.subtitle`).
        // The bar's label, episode first: the pair the 0.4.0 library paints as
        // `.pl-title-ep` / `.pl-title-series` — the host owns the split, the library owns the look.
        title: state.title,
        // The TV asks for TV (T40 §2): no fullscreen button and no (x), and `onNext` is what makes
        // the "Próximo episódio" pill exist at all.
        tv: true,
        // Opt into the player's state engine (0.6.35); the library defaults it off.
        stateEngine: true,
        ...(next === null ? {} : { onNext }),
        onClose,
        onReport,
      });
    } catch {
      // The library throws on a target it cannot normalise (no hash, no ref); that is a sentence
      // for the viewer, never an exception out of an effect.
      onError('Não foi possível abrir o player deste episódio.');
      return;
    }

    handleRef.current = handle;
    return () => {
      handleRef.current = null;
      handle.destroy();
    };
  }, [handleRef, hostRef, loadPhase, next, onClose, onError, onNext, onReport, ready, state]);
}
