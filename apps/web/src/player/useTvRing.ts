import { useCallback, useEffect } from 'react';
import type { RefObject } from 'react';
import { TV_RING_IDS, readTvRing, tvRingAction } from './tvRing';
import type { PlayerKeyVerdict } from './usePlayerKeys';

/**
 * The TV route's ring: opening focus, the two seek-row movements the library gets wrong, and the
 * OSD's willingness to stay up while the ring is inside it.
 *
 * The library's TV chrome is the screen; this hook only owns the parts a viewer reads as broken
 * (`tvRing.ts` states the rules and why). Three pieces:
 *
 * 1. **The opening focus.** Nothing in the library calls `focus()`; the route used to open with no
 *    ring at all, so the first arrow did the revealing. The first painted frame now lands on the
 *    play/pause button, which is a stop every TV player teaches. The attempt repeats on mutations
 *    until the library removes its `hidden` (it paints before the manifest is read).
 * 2. **The keep-alive.** The library hides its OSD and blurs the ring after 5 s of playback
 *    (`scheduleIdle`). Focus is a fact the library does not read, so the host resets its activity
 *    timer while the ring is on one of the stops: `pointermove` on the stage is the library's own
 *    "viewer is here" signal, and there is no public hold call. A ring the viewer can see never
 *    sits on chrome that just faded.
 * 3. **The policy.** `usePlayerKeys` runs `beforeKey` before the library sees the press; the
 *    movements in `tvRingAction` are the host's, everything else keeps flowing to `handleKey`.
 */

/** Comfortably inside the library's 5 s idle deadline, with room for a slow frame. */
const KEEPALIVE_MS = 3_000;

/**
 * The identity of one player mount, for the ring.
 *
 * A new episode replaces the route state and remounts the library, so the ring must start from its
 * opening stop instead of remembering the previous document's focus. `null` while the route has
 * nothing it can mount — the notice paints, and there is no ring to place.
 */
export function tvRingSession(
  state: { seriesId: number | null; episodeId: number | null } | null,
  error: string | null,
): string | null {
  if (state === null || error !== null) return null;
  return `${String(state.seriesId)}:${String(state.episodeId)}`;
}

/** What the host's ring says about a press (see `tvRingAction`). */
export function useTvRing(
  hostRef: RefObject<HTMLDivElement>,
  exitRef: RefObject<HTMLButtonElement>,
  session: string | null,
): (key: string) => PlayerKeyVerdict {
  useEffect(() => {
    if (session === null) return;
    const host = hostRef.current;
    if (host === null) return;
    let live = true;
    const wake = (): void => {
      host.querySelector('.pl-stage')?.dispatchEvent(new Event('pointermove'));
    };

    const focusOpening = (): boolean => {
      const opening = host.querySelector<HTMLElement>(TV_RING_IDS.opening);
      if (opening === null || opening.getClientRects().length === 0) return false;
      wake();
      opening.focus({ preventScroll: true });
      // The focus itself is the ring's first presence: give the idle timer a full deadline.
      wake();
      return document.activeElement === opening;
    };

    const observer = new MutationObserver(() => {
      if (live && focusOpening()) observer.disconnect();
    });
    if (!focusOpening()) {
      // The library paints its subtree hidden and reveals it after the manifest; the ring waits
      // for that reveal instead of focusing an invisible button.
      observer.observe(host, { childList: true, subtree: true, attributes: true });
    }

    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (target === exitRef.current || (target instanceof Node && host.contains(target))) wake();
    };
    document.addEventListener('focusin', onFocusIn);

    const keepAlive = window.setInterval(() => {
      const active = document.activeElement;
      if (active === exitRef.current || (active !== null && host.contains(active))) wake();
    }, KEEPALIVE_MS);

    return () => {
      live = false;
      observer.disconnect();
      document.removeEventListener('focusin', onFocusIn);
      window.clearInterval(keepAlive);
    };
  }, [exitRef, hostRef, session]);

  return useCallback(
    (key: string): PlayerKeyVerdict => {
      const host = hostRef.current;
      if (host === null) return 'pass';
      const action = tvRingAction(readTvRing(host, exitRef.current), document.activeElement, key);
      if (action.kind === 'pass') return 'pass';
      if (action.kind === 'native') return 'native';
      // Every press the ring owns is activity too: the OSD gets a fresh deadline, as it would
      // from the library's own consumed keys.
      host.querySelector('.pl-stage')?.dispatchEvent(new Event('pointermove'));
      if (action.kind === 'focus') action.to.focus({ preventScroll: true });
      return 'consumed';
    },
    [exitRef, hostRef],
  );
}
