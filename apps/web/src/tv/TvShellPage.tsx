import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TvShelfPage } from './TvShelfPage';
import { TvShellBackdrop } from './TvBackdrop';
import { TvTopNav } from './components/TvTopNav';
import { TvSplash } from './TvSplash';
import { DEFAULT_TV_RAIL_ITEMS, TvSidebar, TV_SIDEBAR_MAX_ITEMS } from './components/TvRail';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';
import { TvLayoutProvider, isAppRuntime, useTvLayoutValue } from './layout';

/**
 * The television shell (T46 §4 and §5; the rail rebuilt by T51): a splash that opens the mode once,
 * a real sidebar that expands and pushes the shelf (T69), and the shelf inside it.
 *
 * ## The splash
 *
 * `TvSplash.tsx` owns the opening frame: the one-shot flag, the three timing constants, the asset
 * and the layers. It is the **first node** of the shell (T51 §4), so whatever status text the
 * screen behind it paints — «Carregando…», an api error — comes after it in document order.
 *
 * ## The navigation
 *
 * The bar is `components/TvTopNav.tsx`: wordmark, the destinations centred, and the search field in
 * the same line. It is the only navigation of the TV mode — the side rail is not mounted anywhere,
 * and `TvSidebar` only survives as the module the bar's glyphs and field come from.
 *
 * ## What the shell holds, and why (T66)
 *
 * Two facts belong to neither the rail nor the screen, so they live here, in the shell that sees
 * both:
 *
 * - **the stage** (`tvStage.ts`): a grid at its leftmost column (or its first line, on `↑`) hands
 *   the ring to the bar and says which line it left from; `→`/`↓` on the bar hands it back. A pair
 *   of counters, so the two subtrees never reach into each other;
 * - **the search** (`tvSearch.tsx`): the field is the bar's, the answers are the wall's, and the
 *   query is what both read. One provider, one debounce, one set of answers.
 *
 * Neither renders anything: `.tv-shell` is a column of the bar and the main area, and the splash is
 * still the first node.
 */

/*
 * The opening frame lives in `TvSplash.tsx`: its own file so the shell stays the flex row it is,
 * and so the one-shot flag and the three timing constants have one owner. The re-export keeps the
 * import path the shell always had (`./TvShellPage`) working for the rail and the suites.
 */
export {
  markTvSplashShown,
  resetTvSplashForTests,
  SPLASH_CONTINUED_HASH,
  SPLASH_LEAVE_MS,
  SPLASH_HARD_MS,
  SPLASH_MIN_MS,
  SPLASH_SETTLED_MS,
  TV_SPLASH_ASSET,
  tvSplashPending,
  TvSplash,
} from './TvSplash';
export type { TvSplashProps } from './TvSplash';

export { DEFAULT_TV_RAIL_ITEMS, TvSidebar, TV_SIDEBAR_MAX_ITEMS };
export type { TvRailItem, TvSidebarProps } from './components/TvRail';

export interface TvShellPageProps {
  /** The shelf, by default; a test can hand a stub and still exercise splash + rail. */
  children?: ReactNode;
}

/**
 * "The screen inside the shell answered something": the splash's one signal. The shelf reports it
 * through its own `onReady` prop (it is the default child and the shell wires it), and a screen
 * mounted as a child — `/tv/season` — asks the context for the same callback, so a deep link leaves
 * the opening frame as soon as that screen has something to paint.
 */
const TvReadyContext = createContext<() => void>(() => {});

/** The shell's "first listing answered" callback; a no-op outside a shell (a bare page test). */
export function useTvReady(): () => void {
  return useContext(TvReadyContext);
}

/**
 * The `/tv` route: rail on the left, the screen on the right, splash over both. The shelf reports
 * its first answer through `onReady`, which is the only signal the splash needs.
 *
 * `pickSection` is "go home to the library": from `/tv/season` the bar's Biblioteca item first
 * comes back to `/tv` (keeping the query string); already on `/tv` it does not scroll — the
 * shelf's remembered position is the legitimate one (S54, items 3/5).
 */
export function TvShellPage({ children }: TvShellPageProps = {}): ReactElement {
  const [ready, setReady] = useState(false);
  const markReady = useCallback((): void => setReady(true), []);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const layout = useTvLayoutValue();
  const appRuntime = isAppRuntime();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);
  const pickSection = useCallback(
    (_id: string): void => {
      /* On `/` the pick is the screen itself: no navigation, no scroll (S54 items 3/5). */
      if (pathname !== '/') navigate({ pathname: '/', search });
    },
    [navigate, pathname, search],
  );

  return (
    <TvLayoutProvider value={layout}>
      <div
        className={`tv-shell${pathname === '/logs' ? ' tv-shell--logs' : ''}`}
        data-tv-shell
        data-tv-layout={layout}
        data-tv-runtime={appRuntime ? 'app' : 'browser'}
      >
        {/*
          The splash is the **first** node of the shell: before the rail, before the shelf, and
          therefore before any status text the shelf paints. It is a fixed overlay in CSS, so DOM
          order costs it nothing, and it is the one measurable answer to "the splash showed up after
          «conectando…»".
        */}
        <TvSplash ready={ready} />
        <TvShellBackdrop pathname={pathname} />
        {/* The stage renders no DOM: `.tv-shell` is a column of bar + main. */}
        <TvStageProvider>
          {/*
            The search is the shell's, not either side's (T66 §2): the field paints in the bar and the
            answers replace the shelf, so the query has to live above both.
          */}
          <TvSearchProvider>
            {/*
              The bar is the navigation of every screen of the mode: the wordmark, the destinations
              centred on it and the search field. It replaces the rail outright; the stage and the
              search provider are the same ones the rail used, so the grids did not change protocol.
            */}
            <TvTopNav onPick={pickSection} />
            <div className="tv-shell-main">
              <TvReadyContext.Provider value={markReady}>
                {children ?? <TvShelfPage onReady={markReady} />}
              </TvReadyContext.Provider>
            </div>
          </TvSearchProvider>
        </TvStageProvider>
      </div>
    </TvLayoutProvider>
  );
}
