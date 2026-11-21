import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TvShelfPage } from './TvShelfPage';
import { DEFAULT_TV_RAIL_ITEMS, TvSidebar, TV_SIDEBAR_MAX_ITEMS } from './components/TvRail';
import { TvStageContext } from './tvStage';
import type { TvGridIntent, TvStage } from './tvStage';
import { TvSearchProvider } from './tvSearch';

/**
 * The television shell (T46 §4 and §5; the rail rebuilt by T51): a splash that opens the mode once,
 * a real sidebar that expands and pushes the shelf (T69), and the shelf inside it.
 *
 * ## The splash
 *
 * `/tv` is the first thing a television shows, so it gets an opening frame of its own: the brand and
 * a short scale/pulse, not a spinner for its own sake. Two rules make it behave:
 *
 * - **once per document**, not once per route. `splashShownInDocument` lives for the page load, so
 *   walking `/tv → /tv/series/:id → /tv` does not replay it; a real reload does.
 * - **it leaves when the first listing answers**, but never before `SPLASH_MIN_MS` (a fast LAN would
 *   otherwise show a 40 ms flash) and never after `SPLASH_MAX_MS` (a remote must not be blocked for
 *   more than a second by a screen that is only decoration). It has no focusable element and
 *   `pointer-events: none`, so the ring underneath keeps working from the first frame.
 *
 * It is also the **first node** of the shell (T51 §4): whatever status text the screen behind it
 * paints — «Carregando…», an api error — comes after it in document order, which is what the
 * viewer's "the splash appeared after «conectando…»" complaint was about.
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

/** How long the splash stays at minimum, so a fast api does not make it blink. */
export const SPLASH_MIN_MS = 420;

/** The hard ceiling: the splash never owns the screen for longer than this. */
export const SPLASH_MAX_MS = 1_000;

export { DEFAULT_TV_RAIL_ITEMS, TvSidebar, TV_SIDEBAR_MAX_ITEMS };
export type { TvRailItem, TvSidebarProps } from './components/TvRail';

/**
 * `true` once this document has already opened with the splash. A module-level value (not storage)
 * on purpose: the splash belongs to a page load, and sessionStorage would swallow it on a reload.
 *
 * Read and written by two different functions because React may call a `useState` initialiser twice
 * (StrictMode, and every concurrent render in practice). An initialiser that both reads **and**
 * writes the flag answers `true` on the first call and `false` on the second — the state React keeps
 * is the second one, so the splash was silently swallowed before the first paint. `tvSplashPending`
 * is therefore a pure read; only `markTvSplashShown`, called from an effect, flips it.
 */
let splashShownInDocument = false;

/** Test hook: a suite needs to put the document back to "not opened yet". */
export function resetTvSplashForTests(): void {
  splashShownInDocument = false;
}

/** Pure read: `true` while this document has not opened with the splash yet. */
export function tvSplashPending(): boolean {
  return !splashShownInDocument;
}

/** One-way write, called from an effect — never from render. */
export function markTvSplashShown(): void {
  splashShownInDocument = true;
}

export interface TvSplashProps {
  /** The first listing has answered: the splash may leave (after the minimum display). */
  ready: boolean;
}

/**
 * The opening frame. Mounted by `TvShellPage`; exported so its one-shot behaviour is tested without
 * a shelf fetch.
 */
export function TvSplash({ ready }: TvSplashProps): ReactElement | null {
  // Pure read of the one-shot flag: no write during render, so a double-invoked initialiser answers
  // the same thing twice and the splash survives StrictMode.
  const [shown] = useState<boolean>(tvSplashPending);
  const [visible, setVisible] = useState(shown);
  const mountedAt = useRef<number>(0);

  useLayoutEffect(() => {
    mountedAt.current = Date.now();
    // The claim happens after the frame is committed, which is the earliest moment the splash is
    // really on screen. A remount later in the same document reads the flag back as `true` and
    // paints nothing.
    markTvSplashShown();
  }, []);

  useEffect(() => {
    if (!shown || !visible) return undefined;
    const elapsed = Math.max(0, Date.now() - mountedAt.current);
    const budget = ready ? SPLASH_MIN_MS - elapsed : SPLASH_MAX_MS - elapsed;
    const timer = window.setTimeout(() => setVisible(false), Math.max(0, budget));
    return () => window.clearTimeout(timer);
  }, [ready, shown, visible]);

  if (!shown || !visible) return null;

  return (
    <div className="tv-splash" data-tv-splash aria-hidden="true">
      <div className="tv-splash-mark">
        <span className="tv-splash-dot" />
        {/* The wordmark is painted by `tv.css` (`content`), so the opening frame stays decoration
            and cannot be mistaken for the app's title bar by the shell's accessible tree. */}
        <span className="tv-splash-brand" />
      </div>
      <p className="tv-splash-tagline">sua biblioteca na TV</p>
    </div>
  );
}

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
 * The stage the wall and the rail hand the ring over on (T66 §1).
 *
 * The shell is the only place that sees both subtrees, so it is the only place that can own the
 * hand-over: `enterRail` remembers the line the grid left from and bumps a counter the rail reacts
 * to, `leaveRail` (and the search field's `↓`) bumps the counter the grid reacts to. Both are
 * counters instead of direct calls because the two screens never hold each other's internals — see
 * `tvStage.ts`.
 */
function TvStageProvider({ children }: { children: ReactNode }): ReactElement {
  const [railToken, setRailToken] = useState(0);
  const [gridToken, setGridToken] = useState(0);
  const [gridIntent, setGridIntent] = useState<TvGridIntent>('rail');
  const entryLine = useRef(0);

  const enterRail = useCallback((line: number): void => {
    entryLine.current = line;
    setRailToken((current) => current + 1);
  }, []);

  const leaveRail = useCallback((): void => {
    setGridIntent('rail');
    setGridToken((current) => current + 1);
  }, []);

  const takeRing = useCallback((): void => {
    setGridIntent('field');
    setGridToken((current) => current + 1);
  }, []);

  /* `entryLine` is read when a counter moves, which is the render that carries it. */
  const value = useMemo<TvStage>(
    () => ({
      hasRail: true,
      enterRail,
      leaveRail,
      takeRing,
      railToken,
      gridToken,
      gridIntent,
      entryLine: entryLine.current,
    }),
    [enterRail, gridIntent, gridToken, leaveRail, railToken, takeRing],
  );

  return <TvStageContext.Provider value={value}>{children}</TvStageContext.Provider>;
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
