import { useEffect } from 'react';
import type { RefObject } from 'react';
import { playerKeyOf } from './playerKeys';
import type { PlayerHandle } from './playerMount';

/**
 * Routes the page's keys to a mounted player (T38).
 *
 * The library never listens on `window`: the host owns the input, so the host is the one that
 * decides which presses are the player's. This hook installs a **capture** listener on `window`
 * (the first stop of every press) and hands the key to `handleKey`; only a `true` — the player
 * consumed it — is also swallowed for the rest of the page. That is what keeps one press one
 * action: without the `stopPropagation`, `ArrowRight` would seek *and* be read as a ring step by
 * whatever screen is still listening, and webOS' back key would close the player *and* navigate.
 *
 * Both hosts use it (the TV route and the desktop modal), so the mapping of `461 → Escape` and the
 * "only what was consumed" rule cannot drift between them.
 */
export function usePlayerKeys(handleRef: RefObject<PlayerHandle | null>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const handle = handleRef.current;
      if (handle === null) return;
      const key = playerKeyOf(event);
      if (key === null) return;
      if (!handle.handleKey(key)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleRef]);
}
