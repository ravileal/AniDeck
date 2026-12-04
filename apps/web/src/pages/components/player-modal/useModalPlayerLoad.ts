import { useCallback } from 'react';
import type { RefObject } from 'react';
import type { PlaybackDTO } from '../../../api/types';
import { usePlayerLoad } from '../../../player/usePlayerLoad';
import type { PlayerLoadPhase } from '../../../player/usePlayerLoad';

/**
 * The desktop modal's view of the player's load state (`usePlayerLoad.ts`).
 *
 * The modal used to mount the library and trust it: an answer whose origin the browser cannot reach
 * (`player.localhost` outside the stack's host) left `readyState: 0` with the spinner on screen
 * forever. This hook turns that into the same three states the TV route paints, and keeps the
 * sentence a failed mount produced next to the probe's own message — one slot, so the surface never
 * shows two contradictory reasons.
 */

export interface ModalPlayerLoad {
  phase: PlayerLoadPhase;
  /** The origin has not answered yet: the box shows its spinner instead of an empty player. */
  probing: boolean;
  /** The sentence the surface paints: the load failure, else the mount that threw. */
  surfaceError: string | null;
  /** Probes and mounts again; also clears the mount error of the previous attempt. */
  retry: () => void;
}

export function useModalPlayerLoad({
  hostRef,
  playback,
  baseUrl,
  targetKey,
  active,
  mountError,
  clearMountError,
}: {
  hostRef: RefObject<HTMLElement | null>;
  playback: PlaybackDTO | null;
  baseUrl: string | null;
  targetKey: string | null;
  active: boolean;
  mountError: string | null;
  clearMountError: () => void;
}): ModalPlayerLoad {
  const {
    phase,
    message,
    retry: retryLoad,
  } = usePlayerLoad({
    hostRef,
    baseUrl,
    mode: playback?.mode ?? null,
    active,
  });

  const retry = useCallback((): void => {
    clearMountError();
    retryLoad();
  }, [clearMountError, retryLoad]);

  return {
    phase,
    probing: baseUrl !== null && targetKey !== null && phase === 'probing',
    surfaceError: mountError ?? message,
    retry,
  };
}
