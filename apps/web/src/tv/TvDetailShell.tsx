import { useCallback } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate, useOutlet } from 'react-router-dom';
import { TvTopNav } from './components/TvTopNav';
import { TvRefreshProvider } from './pullToRefresh';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';

/**
 * The shell of a **full-bleed** screen: `/tv/series/:id` and `/tv/anilist/:id`.
 *
 * Both pages own the whole viewport (the series screen is `position: fixed; inset: 0`, the preview
 * fills its parent), and their geometry is pinned to the pixel by the visual contract. The bar is
 * therefore a **row of this shell**, never an overlay: the screen's own panel starts below it, at
 * `--tv-nav-h`, so no pixel of the page is painted under the navigation.
 *
 * That replaced the rail's dock. The dock existed because a fixed column could live in the page's
 * gutter without moving the measured `main`; the operator's decision is a bar, so the shell pays for
 * it once, in one inset, instead of every screen carrying its own rail offset.
 *
 * `onPick` is the shell's own rule for «Biblioteca»: these routes have no `#tv-section-library`
 * anchor, so the item is the way back to the shelf — never a scroll that cannot happen.
 */
export function TvDetailShell({ children }: { children?: ReactNode }): ReactElement {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const outlet = useOutlet();

  const pickSection = useCallback(
    (id: string): void => {
      const target = document.getElementById(`tv-section-${id}`);
      if (target !== null) {
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
        return;
      }
      if (pathname !== '/') navigate({ pathname: '/', search });
    },
    [navigate, pathname, search],
  );

  return (
    <TvStageProvider>
      <TvSearchProvider>
        <TvRefreshProvider>
          <div className="tv-detail" data-tv-detail>
            <TvTopNav onPick={pickSection} />
            <div className="tv-detail-main">{children ?? outlet}</div>
          </div>
        </TvRefreshProvider>
      </TvSearchProvider>
    </TvStageProvider>
  );
}
