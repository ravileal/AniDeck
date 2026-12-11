import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTvStage } from '../tvStage';
import { claimTvSearchRequest, discardTvSearchRequest, requestTvSearch } from '../tvSearchReturn';
import { useTvSearch } from '../tvSearch';
import { LaunchIcon, LibraryIcon, SearchIcon } from './TvRailIcons';
import { TvRailSearch } from './TvRailSearch';
import { useTopNavRemote } from './useTopNavRemote';
import '../tvNav.css';

type DestinationId = 'library' | 'season';

interface Destination {
  id: DestinationId;
  label: string;
  icon: ReactElement;
}

const LIBRARY: Destination = { id: 'library', label: 'Biblioteca', icon: <LibraryIcon /> };
const SEASON: Destination = { id: 'season', label: 'Lançamentos', icon: <LaunchIcon /> };

/** The destinations of the bar, in painting order. */
const DESTINATIONS: readonly Destination[] = [LIBRARY, SEASON];

export interface TvTopNavProps {
  /** A section destination was picked: the shell scrolls its anchor into view, or goes home. */
  onPick: (id: string) => void;
}

interface TopNavItemProps {
  id: string;
  label: string;
  icon: ReactElement;
  /** `true` for the screen the viewer is on; the accent marker reads this. */
  current?: boolean;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onActivate: (id: string) => void;
}

/** One bar item: a glyph, a word, and the hooks the focus and the current screen key on. */
function TopNavItem({
  id,
  label,
  icon,
  current,
  buttonRef,
  onActivate,
}: TopNavItemProps): ReactElement {
  return (
    <button
      type="button"
      className="tv-topnav-item"
      data-tv-topnav-item
      data-item-id={id}
      data-current={current === undefined ? undefined : current ? 'true' : 'false'}
      ref={buttonRef}
      onClick={() => onActivate(id)}
    >
      <span className="tv-topnav-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="tv-topnav-label">{label}</span>
    </button>
  );
}

/**
 * The 10-foot navigation: **one bar across the top**, in every screen of the TV mode.
 *
 * The rail is gone. The operator's reference is the attached print — wordmark on the left, the
 * destinations as big words with a glyph, the focused one filled as a **block of light** — with one
 * correction of his own: the group is centred on the bar, not hugged to the left edge.
 *
 * ## The remote
 *
 * The presses live in `useTopNavRemote`: `←/→` walk the items, `↓` and `Escape` hand the ring back
 * to the wall, `s` opens the search field from anywhere. The way **in** is the wall's: the shelf and
 * the season screen call `stage.enterRail` on `↑`/`←` and this bar answers `railToken` by focusing
 * its first item — the same counters the rail used, so no screen had to learn a second protocol.
 *
 * ## The focus
 *
 * Focus is a filled block: the item takes the text token as its background and the page token as its
 * ink, with a soft halo and a small scale. «Where I am» is a different signal — an accent marker under
 * the word — so the current screen never reads as the focused item.
 */
export function TvTopNav({ onPick }: TvTopNavProps): ReactElement {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const stage = useTvStage();
  const { setBrowsing } = useTvSearch();
  const [fieldOpen, setFieldOpen] = useState(false);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The wall card the bar took the ring from, so `↓` can hand it back without a query. */
  const lastCard = useRef<HTMLElement | null>(null);
  /** The field was closed from inside it: the ring goes back to the first item, next render. */
  const returnToItems = useRef(false);
  /** The last `railToken` this bar answered, so one hand-over is one landing. */
  const answeredRail = useRef(0);

  /*
   * The wall paints the cour while the field is open and empty (operator's correction 8, run
   * anime-tracker-ui-v5), and the wall lives in another subtree: the one flag is published here.
   */
  useEffect(() => {
    setBrowsing(fieldOpen);
  }, [fieldOpen, setBrowsing]);

  const current: DestinationId = pathname === '/tv/season' ? 'season' : 'library';

  const focusItem = useCallback((index: number): void => {
    const count = itemRefs.current.length;
    if (count === 0) return;
    const target = Math.max(0, Math.min(index, count - 1));
    itemRefs.current[target]?.focus();
  }, []);

  /** Back to the wall: the stage counter the grids answer, plus the direct focus as the fallback. */
  const backToWall = useCallback((): void => {
    stage.leaveRail();
    const card =
      lastCard.current ??
      document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    card?.focus();
  }, [stage]);

  const openSearch = useCallback((): void => {
    returnToItems.current = false;
    /*
     * The answers are painted by the shelf's wall, and only `/tv` renders it (run
     * anime-tracker-ui-v3). On the season, the series and the preview the field would open with
     * nowhere to show its answers, so the press goes home first and the bar that mounts there
     * answers the request.
     */
    if (pathname !== '/tv') {
      requestTvSearch();
      navigate({ pathname: '/tv', search });
      return;
    }
    setFieldOpen(true);
  }, [navigate, pathname, search]);

  /**
   * The request a bar on another route left behind: the field opens, once, when the wall that
   * paints the answers is the route (run anime-tracker-ui-v3, regression measured by exec-1).
   *
   * This used to run on mount only. `/tv` and `/tv/season` render the **same** shell and the same
   * bar, so a press on «Buscar» in the season changed the route without remounting anything — the
   * effect never ran and the field never opened. The effect follows `pathname` instead: the hand-over
   * is the moment the route becomes `/tv`, whatever mounted when.
   *
   * A bar mounted on a route with no wall (the series, a preview) **discards** a request it did not
   * ask for: a pending flag left by an interrupted trip used to reopen the field there, a dead end
   * with nowhere to paint the answers.
   */
  useEffect(() => {
    if (pathname !== '/tv') {
      discardTvSearchRequest();
      setFieldOpen(false);
      return;
    }
    if (!claimTvSearchRequest()) return;
    returnToItems.current = false;
    setFieldOpen(true);
  }, [pathname]);

  const closeField = useCallback((): void => {
    /*
     * The field was closed from inside it (Escape on an empty term): the search is over, so the
     * ring goes back to **the wall**, on the card the shelf still paints as focused (run
     * anime-tracker-ui-v4). Landing on the bar's first item left the viewer one stop above the
     * screen they were browsing. `returnToItems` stays false so the items' effect does not steal
     * the focus back; the bar's first item is only the fallback when no card is painted.
     */
    returnToItems.current = false;
    setFieldOpen(false);
    const card = document.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    if (card !== null) {
      card.focus({ preventScroll: true });
      return;
    }
    focusItem(0);
  }, [focusItem]);

  /**
   * The arrow of the expanded field: the menu comes back and takes the ring (operator's correction
   * 9, run anime-tracker-ui-v5). «Biblioteca · Lançamentos · Buscar» are always one press away, so
   * leaving the search never strands the viewer on the wall.
   */
  const backToMenu = useCallback((): void => {
    returnToItems.current = true;
    setFieldOpen(false);
  }, []);

  /*
   * The way in: a grid handed the ring to the rail (`stage.enterRail`), and the bar — which is the
   * rail now — takes it on its first item. Item refs are painted after this render, hence the effect.
   */
  useEffect(() => {
    if (stage.railToken === answeredRail.current) return;
    answeredRail.current = stage.railToken;
    if (stage.railToken === 0 || fieldOpen) return;
    focusItem(0);
  }, [fieldOpen, focusItem, stage.railToken]);

  /*
   * The items are unmounted while the field is open, so the ring can only be handed back after the
   * render that brings them back — one effect, one flag, no timer.
   */
  useEffect(() => {
    if (fieldOpen || !returnToItems.current) return;
    returnToItems.current = false;
    focusItem(0);
  }, [fieldOpen, focusItem]);

  const activate = useCallback(
    (id: string): void => {
      if (id === 'search') {
        openSearch();
        return;
      }
      if (id === 'season') {
        navigate({ pathname: '/tv/season', search });
        return;
      }
      onPick('library');
    },
    [navigate, onPick, openSearch, search],
  );

  const onNavKeyDown = useTopNavRemote({
    itemRefs,
    focusItem,
    openSearch,
    onBack: backToWall,
  });

  const searchIndex = DESTINATIONS.length;

  return (
    <nav className="tv-topnav" aria-label="Seções da TV" data-tv-topnav onKeyDown={onNavKeyDown}>
      <span className="tv-topnav-brand" aria-hidden="true">
        <img className="tv-topnav-brand-img" src="/brand/anideck-wordmark.webp" alt="" />
      </span>

      {fieldOpen ? (
        <div className="tv-topnav-field" data-tv-topnav-field>
          <TvRailSearch
            autoFocus
            onAutoFocus={() => undefined}
            onDismiss={closeField}
            onBack={backToMenu}
          />
        </div>
      ) : (
        <div className="tv-topnav-items">
          {DESTINATIONS.map((destination, index) => (
            <TopNavItem
              key={destination.id}
              id={destination.id}
              label={destination.label}
              icon={destination.icon}
              current={destination.id === current}
              buttonRef={(element) => {
                itemRefs.current[index] = element;
              }}
              onActivate={activate}
            />
          ))}
          <TopNavItem
            id="search"
            label="Buscar"
            icon={<SearchIcon />}
            buttonRef={(element) => {
              itemRefs.current[searchIndex] = element;
            }}
            onActivate={activate}
          />
        </div>
      )}

      {/* The right column of the grid: it exists only so the group is centred on the bar itself. */}
      <span className="tv-topnav-tail" aria-hidden="true" />
    </nav>
  );
}
