import { useEffect, useState } from 'react';
import type { MutableRefObject } from 'react';

/**
 * The splash's clock: when the frame becomes transparent, when it unmounts, and when the
 * slow-shelf ring may be painted.
 *
 * The splash is not a spinner for its own sake, but a slow shelf used to unmount it into a bare
 * wall: the viewer saw the brand card vanish and then nothing while the api crawled. Three windows
 * drive the frame, and none of them may hold the TV hostage:
 *
 * - **the minimum** (three seconds, or the shell's own last frame after a handoff) is how long the
 *   brand card owns the screen before the listing may take it away;
 * - **the hard ceiling** is the guarantee that it never owns it longer than that, even with a dead
 *   api — after it, the page behind the splash shows its own loading/error state;
 * - **the fade** is the echo the unmount needs, so the frame dissolves instead of snapping.
 *
 * `waiting` is `true` once the minimum is spent and the listing still has not answered. It is what
 * the corner ring reads; it is never true on the fast path, because the `ready` prop cancels the
 * timer before it can fire.
 */
export interface SplashWindows {
  /** The one-shot flag: this document opened with the splash. */
  shown: boolean;
  /** Whether the frame was handed over mid-choreography by the webOS shell. */
  entry: 'play' | 'settled';
  /** The first listing answered. */
  ready: boolean;
  /** The moment the frame was committed, for the elapsed-time arithmetic. */
  mountedAt: MutableRefObject<number>;
  /** The floor: how long the frame must stay (`SPLASH_MIN_MS` or `SPLASH_SETTLED_MS`). */
  minimum: number;
  /** The ceiling a silent listing cannot cross (`SPLASH_HARD_MS`). */
  ceiling: number;
  /** The leave fade (`SPLASH_LEAVE_MS`), which has to fit inside the window. */
  fade: number;
}

export interface SplashClock {
  /** Mounted and not yet through its fade: the component renders the frame. */
  visible: boolean;
  /** Inside the last `fade` of the window: still mounted, already transparent. */
  leaving: boolean;
  /** The minimum is spent and the listing still has not answered: paint the corner ring. */
  waiting: boolean;
}

export function useSplashWait({
  shown,
  entry,
  ready,
  mountedAt,
  minimum,
  ceiling,
  fade,
}: SplashWindows): SplashClock {
  const [visible, setVisible] = useState(shown);
  const [leaving, setLeaving] = useState(false);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!shown || !visible) return undefined;
    const elapsed = Math.max(0, Date.now() - mountedAt.current);
    // A listing that answers leaves the frame at the minimum; a silent one at the hard ceiling.
    const budget = Math.max(0, (ready ? minimum : ceiling) - elapsed);
    const leave = Math.min(fade, budget);
    const fadeTimer = window.setTimeout(() => setLeaving(true), budget - leave);
    const exitTimer = window.setTimeout(() => setVisible(false), budget);
    // The ring only starts after the minimum, so the fast path never paints it at all.
    const waitTimer = ready
      ? undefined
      : window.setTimeout(() => setWaiting(true), Math.max(0, minimum - elapsed));
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(exitTimer);
      if (waitTimer !== undefined) window.clearTimeout(waitTimer);
    };
  }, [shown, visible, ready, entry, mountedAt, minimum, ceiling, fade]);

  return { visible, leaving, waiting };
}
