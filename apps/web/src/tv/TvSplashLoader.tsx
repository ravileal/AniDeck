import type { ReactElement } from 'react';

/**
 * The slow-shelf ring: the corner indicator the splash paints once its minimum is spent and the
 * listing still has not answered.
 *
 * It is decoration only — the frame above it already owns `aria-hidden` and `pointer-events: none`
 * — and it exists so a slow api reads as "working" instead of "broken": before it, the frame
 * unmounted into a bare wall and the viewer had nothing to look at. `ready` wins over `waiting`,
 * so the listing answering removes the ring in the same render that starts the fade.
 *
 * The disc, its gradient and the turn live in `tv.css` (`conic-gradient` in the lockup's own
 * colours, black centre punched by `::after`, a `transform` spin, stopped under reduced motion).
 */
export interface TvSplashLoaderProps {
  /** The minimum is spent and the listing has not answered. */
  waiting: boolean;
  /** The listing answered: the ring must never be painted, whatever the timers say. */
  ready: boolean;
}

export function TvSplashLoader({ waiting, ready }: TvSplashLoaderProps): ReactElement | null {
  if (!waiting || ready) return null;
  return (
    <span className="tv-splash-loader" data-tv-splash-loader>
      <span className="tv-splash-loader-ring" />
    </span>
  );
}
