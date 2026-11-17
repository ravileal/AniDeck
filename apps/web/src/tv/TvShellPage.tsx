import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { TvShelfPage } from './TvShelfPage';

/**
 * The television shell (T46 §4 and §5): a splash that opens the mode once, a section rail that
 * never scrolls, and the shelf inside it.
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
 * ## The rail
 *
 * The rail lists the shelf's sections and scrolls nothing: its content is paginated down to
 * `TV_SIDEBAR_MAX_ITEMS`, its width is fixed, and `overflow-y` is `hidden` in `tv.css`. A long list of
 * sections therefore cannot push the wall sideways or grow a scrollbar the remote cannot operate.
 */

/** How long the splash stays at minimum, so a fast api does not make it blink. */
export const SPLASH_MIN_MS = 420;

/** The hard ceiling: the splash never owns the screen for longer than this. */
export const SPLASH_MAX_MS = 1_000;

/** How many section links the rail paints; the rest are paginated out. */
export const TV_SIDEBAR_MAX_ITEMS = 6;

/** One destination of the TV rail. `id` is also the section's anchor id on the shelf. */
export interface TvSidebarItem {
  id: string;
  label: string;
}

export const DEFAULT_TV_SECTIONS: readonly TvSidebarItem[] = Object.freeze([
  { id: 'recent', label: 'Lançando recentemente' },
  { id: 'continue', label: 'Continuar assistindo' },
  { id: 'library', label: 'Biblioteca' },
]);

/**
 * `true` once this document has already opened with the splash. A module-level value (not storage)
 * on purpose: the splash belongs to a page load, and sessionStorage would swallow it on a reload.
 */
let splashShownInDocument = false;

/** Test hook: a suite needs to put the document back to "not opened yet". */
export function resetTvSplashForTests(): void {
  splashShownInDocument = false;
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
  const [shown] = useState<boolean>(() => {
    if (splashShownInDocument) return false;
    splashShownInDocument = true;
    return true;
  });
  const [visible, setVisible] = useState(shown);
  const mountedAt = useRef<number>(Date.now());

  useEffect(() => {
    mountedAt.current = Date.now();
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

export interface TvSidebarProps {
  items?: readonly TvSidebarItem[];
  /** A rail item was picked: the shell scrolls the matching section into view. */
  onPick?: (id: string) => void;
}

/**
 * The section rail. `slice` is the "paginated" half of the rule: a wall with more sections than
 * `TV_SIDEBAR_MAX_ITEMS` still paints a fixed rail, and the extras never become a second scroller.
 */
export function TvSidebar({ items = DEFAULT_TV_SECTIONS, onPick }: TvSidebarProps): ReactElement {
  const visible = items.slice(0, TV_SIDEBAR_MAX_ITEMS);
  const hidden = Math.max(0, items.length - visible.length);

  return (
    <nav className="tv-sidebar" aria-label="Seções da TV" data-tv-sidebar>
      <span className="tv-sidebar-brand" aria-hidden="true">
        <span className="tv-sidebar-dot" />
        at
      </span>
      <ol className="tv-sidebar-list">
        {visible.map((item) => (
          <li className="tv-sidebar-item" key={item.id}>
            <button
              type="button"
              className="tv-sidebar-link"
              data-section-id={item.id}
              onClick={() => onPick?.(item.id)}
            >
              <span className="tv-sidebar-label">{item.label}</span>
            </button>
          </li>
        ))}
      </ol>
      {hidden === 0 ? null : (
        <span className="tv-sidebar-more" data-tv-sidebar-more>
          +{hidden}
        </span>
      )}
    </nav>
  );
}

export interface TvShellPageProps {
  /** The shelf, by default; a test can hand a stub and still exercise splash + rail. */
  children?: ReactNode;
}

/**
 * The `/tv` route: rail on the left, the shelf on the right, splash over both. The shelf reports its
 * first answer through `onReady`, which is the only signal the splash needs.
 */
export function TvShellPage({ children }: TvShellPageProps = {}): ReactElement {
  const [ready, setReady] = useState(false);
  const markReady = useCallback((): void => setReady(true), []);

  const pickSection = useCallback((id: string): void => {
    const target = document.getElementById(`tv-section-${id}`);
    if (target === null) return;
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start' });
    }
  }, []);

  return (
    <div className="tv-shell" data-tv-shell>
      <TvSidebar onPick={pickSection} />
      <div className="tv-shell-main">{children ?? <TvShelfPage onReady={markReady} />}</div>
      <TvSplash ready={ready} />
    </div>
  );
}
