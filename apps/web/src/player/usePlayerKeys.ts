import { useEffect } from 'react';
import type { RefObject } from 'react';
import { routePlayerKey } from './playerKeyRouting';
import type { PlayerKeyVerdict } from './playerKeyRouting';
import type { PlayerHandle } from './playerMount';

export type { PlayerKeyVerdict } from './playerKeyRouting';

/**
 * Routes the page's keys to a mounted player (T38).
 *
 * The library never listens on `window`: the host owns the input. This hook installs a **capture**
 * listener (the first stop of every press) and lets `routePlayerKey` decide — the host's ring
 * first, then the library's `handleKey` — swallowing only what was consumed, so one press stays one
 * action (an arrow must not seek *and* move the ring; webOS' back must not close *and* navigate).
 *
 * Both hosts use it (the TV route and the desktop modal), so `461 → Escape` and the "only what was
 * consumed" rule cannot drift between them. `beforeKey` is the TV ring's policy (`useTvRing`).
 */
export function usePlayerKeys(options: {
  handleRef: RefObject<PlayerHandle | null>;
  beforeKey?: (key: string) => PlayerKeyVerdict;
}): void {
  const { handleRef, beforeKey } = options;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      routePlayerKey(event, handleRef, beforeKey);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [beforeKey, handleRef]);
}
