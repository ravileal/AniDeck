import { createContext, useCallback, useContext, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TvShelfPage } from './TvShelfPage';
import { TvSplash } from './TvSplash';
import { DEFAULT_TV_RAIL_ITEMS, TvSidebar, TV_SIDEBAR_MAX_ITEMS } from './components/TvRail';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';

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
 * ## The rail
 *
 * The rail is `components/TvRail.tsx`: icons, two widths, a search field and a «Lançamentos»
 * destination. It still owns the T46 §5 rule — nothing in it scrolls; more items than
 * `TV_SIDEBAR_MAX_ITEMS` are paged.
 *
 * ## What the shell holds, and why (T66)
 *
 * Two facts belong to neither the rail nor the screen, so they live here, in the shell that sees
 * both:
 *
 * - **the stage** (`tvStage.ts`): a grid at its leftmost column hands the ring to the rail and says
 *   which line it left from; `→` on a rail item hands it back to that line. A pair of counters, so
 *   the two subtrees never reach into each other;
 * - **the search** (`tvSearch.tsx`): the field is the rail's, the answers are the wall's, and the
 *   query is what both read. One provider, one debounce, one set of answers.
 *
 * Neither renders anything: the flex row of `.tv-shell` is still the slot and the main area, and the
 * splash is still the first node.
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
  SPLASH_MAX_MS,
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
 * `pickSection` is "go to this part of the library": from `/tv/season` the anchor does not exist, so
 * the rail's Biblioteca item first comes back to `/tv` (keeping the query string) and the shelf opens
 * at the top. It never scrolls the *rail* — that is the T46 §5 rule this task keeps. Since T62 the
 * rail only carries navigation, so this is the one section destination left.
 */
export function TvShellPage({ children }: TvShellPageProps = {}): ReactElement {
  const [ready, setReady] = useState(false);
  const markReady = useCallback((): void => setReady(true), []);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  /*
   * T69: the room the rail gets. The rail owns its two widths; this is only the mirror the slot
   * needs, so `.tv-shell-main` starts after the rail instead of under it. `setState` bails out on an
   * unchanged value, so a rail that re-reports its state costs this screen nothing.
   */
  const [railExpanded, setRailExpanded] = useState(false);
  const handleRailExpanded = useCallback((next: boolean): void => setRailExpanded(next), []);

  const pickSection = useCallback(
    (id: string): void => {
      const target = document.getElementById(`tv-section-${id}`);
      if (target === null) {
        if (pathname !== '/tv') navigate({ pathname: '/tv', search });
        return;
      }
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'start' });
      }
    },
    [navigate, pathname, search],
  );

  return (
    <div className="tv-shell" data-tv-shell>
      {/*
        The splash is the **first** node of the shell: before the rail, before the shelf, and
        therefore before any status text the shelf paints. It is a fixed overlay in CSS, so DOM
        order costs it nothing, and it is the one measurable answer to "the splash showed up after
        «conectando…»".
      */}
      <TvSplash ready={ready} />
      {/* The stage renders no DOM: the flex row of `.tv-shell` is still slot + main. */}
      <TvStageProvider>
        {/*
          The search is the shell's, not either side's (T66 §2): the field paints in the rail and the
          answers replace the shelf, so the query has to live above both.
        */}
        <TvSearchProvider>
          {/*
            The slot reserves the rail's **current** width (T69): the rail reports its expansion,
            the slot animates the same 180 ms step, and the main area is simply what is left. The
            rail inside it is still positioned against the slot, so the push costs the flex row one
            width transition and nothing else.
          */}
          <div
            className="tv-rail-slot"
            data-tv-rail-slot
            data-expanded={railExpanded ? 'true' : 'false'}
          >
            <TvSidebar onPick={pickSection} onExpandedChange={handleRailExpanded} />
          </div>
          <div className="tv-shell-main">
            <TvReadyContext.Provider value={markReady}>
              {children ?? <TvShelfPage onReady={markReady} />}
            </TvReadyContext.Provider>
          </div>
        </TvSearchProvider>
      </TvStageProvider>
    </div>
  );
}
