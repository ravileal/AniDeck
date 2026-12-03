import type { RefObject } from 'react';
import { playerKeyOf } from './playerKeys';
import type { PlayerHandle } from './playerMount';

/**
 * What the host's ring answers for a press it already knows:
 *
 * - `pass`: not the ring's — the library's `handleKey` is still the authority;
 * - `consumed`: the ring moved (or clamped) and the press must not reach the library;
 * - `native`: the focused host control handles it itself (a button's `Enter`), and the library
 *   must not turn the same press into play-pause.
 */
export type PlayerKeyVerdict = 'pass' | 'consumed' | 'native';

/**
 * One remote press, from the page to the player.
 *
 * The order is the contract: the host's ring answers first (the TV route's opening focus, the seek
 * row's `↑`/`↓`, the row's clamped ends), and anything the ring does not claim goes to the
 * library's `handleKey`. A `true` from the library — or a `consumed` from the ring — is swallowed
 * for the rest of the page, so one press is one action. `native` is the exception that proves it:
 * the press stays with the focused host button instead of becoming the player's play-pause.
 */
export function routePlayerKey(
  event: KeyboardEvent,
  handleRef: RefObject<PlayerHandle | null>,
  beforeKey?: (key: string) => PlayerKeyVerdict,
): void {
  const key = playerKeyOf(event);
  if (key === null) return;
  const verdict = beforeKey?.(key) ?? 'pass';
  if (verdict === 'native') return;
  if (verdict === 'consumed') {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const handle = handleRef.current;
  if (handle === null) return;
  if (!handle.handleKey(key)) return;
  event.preventDefault();
  event.stopPropagation();
}
