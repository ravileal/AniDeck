import { useCallback, useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { PlaybackMode } from '../api/types';
import {
  PLAYER_STUCK_MESSAGE,
  PLAYER_UNREACHABLE_MESSAGE,
  playbackStarted,
  playerReachable,
  playerStalled,
} from './playerLoad';

/**
 * The player's load state, owned by the host instead of the library (T38).
 *
 * Both screens (`/tv/play` and the desktop modal) used to mount the library and then trust it to
 * eventually paint something. When the answer's origin was unreachable the library kept retrying
 * silently, `readyState` stayed `0`, and the screen showed a spinner until the library's own
 * two-minute budget ran out — that is the "player travado" the TV and the desktop both reported.
 *
 * The lifecycle here is three phases: `probing` (asking the origin), `ready` (mounted; the clock is
 * running) and `failed` (a sentence for the viewer plus a retry). A failed phase unmounts the
 * player, because a library retrying a dead socket in the background is not something the viewer
 * can see or stop.
 */

export type PlayerLoadPhase = 'probing' | 'ready' | 'failed';

export interface PlayerLoad {
  phase: PlayerLoadPhase;
  /** The sentence to paint when `phase === 'failed'`; `null` otherwise. */
  message: string | null;
  /** Probes and mounts again, from scratch. */
  retry: () => void;
}

export interface UsePlayerLoadOptions {
  /** The box the library paints into; the stall check reads its `<video>`. */
  hostRef: RefObject<HTMLElement | null>;
  /** The base the answer named; `null` while there is nothing to mount. */
  baseUrl: string | null;
  /** `file` and `live` have different budgets; `null` while unknown. */
  mode: PlaybackMode | null;
  /** `false` while the screen is still deciding (e.g. the next-episode read). */
  active: boolean;
}

/** The library's own `<video>`, wherever inside the host it painted it. */
const videoOf = (host: HTMLElement | null): HTMLVideoElement | null =>
  host === null ? null : host.querySelector('video');

export function usePlayerLoad({
  hostRef,
  baseUrl,
  mode,
  active,
}: UsePlayerLoadOptions): PlayerLoad {
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<PlayerLoadPhase>('probing');
  const [message, setMessage] = useState<string | null>(null);

  const retry = useCallback((): void => setAttempt((value) => value + 1), []);

  // Is the origin there? One short request; a `null` base means "nothing to mount yet".
  useEffect(() => {
    if (!active || baseUrl === null) {
      setPhase('probing');
      setMessage(null);
      return;
    }
    let live = true;
    setPhase('probing');
    setMessage(null);
    void playerReachable(baseUrl).then((reachable) => {
      if (!live) return;
      if (reachable) {
        setPhase('ready');
        return;
      }
      setMessage(PLAYER_UNREACHABLE_MESSAGE);
      setPhase('failed');
    });
    return () => {
      live = false;
    };
  }, [active, attempt, baseUrl]);

  // Did it start? A mounted player that never leaves `readyState: 0` is a failure with a sentence,
  // not a spinner with no end. `live` gets the longer budget: no data yet is a reason to wait.
  useEffect(() => {
    if (phase !== 'ready') return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (playbackStarted(videoOf(hostRef.current))) {
        window.clearInterval(timer);
        return;
      }
      if (!playerStalled(Date.now() - startedAt, mode ?? 'file')) return;
      window.clearInterval(timer);
      setMessage(PLAYER_STUCK_MESSAGE);
      setPhase('failed');
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [hostRef, mode, phase]);

  return { phase, message, retry };
}
