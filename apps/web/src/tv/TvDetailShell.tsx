import { useCallback } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { TvSidebar } from './components/TvRail';
import { TvRailEdge } from './TvRailEdge';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';

/**
 * The shell of a **full-bleed** screen: `/tv/series/:id` and `/tv/anilist/:id`.
 *
 * Both pages own the whole viewport (the series screen is `position: fixed; inset: 0`, the preview
 * fills its parent), and their geometry is pinned to the pixel by the visual contract. So the rail
 * this shell paints is a **dock**, not a slot: `position: fixed` at the left edge, outside the
 * measured `main`, so the page keeps the pixels it had while the rail exists, paints its own 88px,
 * expands to 264 and hands the ring back and forth through the stage counters.
 *
 * The rail is portaled to `document.body` for the same reason it does not reserve a slot: a screen
 * whose layout cannot move cannot host a box that reserves room. The stage and the search still
 * wrap the page (they render nothing), so the rail and the screen share the one set of counters and
 * the one query the rest of the mode uses.
 *
 * `onPick` is the shell's own rule for «Biblioteca»: these routes have no `#tv-section-library`
 * anchor, so the item is the way back to the shelf — never a scroll that cannot happen.
 */
export function TvDetailShell({ children }: { children: ReactNode }): ReactElement {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();

  const pickSection = useCallback(
    (id: string): void => {
      const target = document.getElementById(`tv-section-${id}`);
      if (target !== null) {
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
        return;
      }
      if (pathname !== '/tv') navigate({ pathname: '/tv', search });
    },
    [navigate, pathname, search],
  );

  return (
    <TvStageProvider>
      <TvSearchProvider>
        {createPortal(
          <div className="tv-rail-dock" data-tv-rail-dock>
            <TvSidebar onPick={pickSection} />
          </div>,
          document.body,
        )}
        <TvRailEdge />
        {children}
      </TvSearchProvider>
    </TvStageProvider>
  );
}
