import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent as ReactFocusEvent, ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTvStage } from '../tvStage';
import {
  claimSearchOrigin,
  claimTvSearchRequest,
  discardSearchOrigin,
  discardTvSearchRequest,
  rememberSearchOrigin,
  requestTvSearch,
} from '../tvSearchReturn';
import { useTvSearch } from '../tvSearch';
import { useTvPageHistory } from '../tvPageHistory';
import { LaunchIcon, LibraryIcon, SearchIcon } from './TvRailIcons';
import { TvRailSearch } from './TvRailSearch';
import { ArrowLeftIcon, GearIcon } from '../logs/LogsIcons';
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
/** Existing routes keep their marker; `/logs` is settings-style and marks none (spec 56). */
const currentFor = (pathname: string): DestinationId | null => {
  if (pathname === '/logs') return null;
  if (pathname === '/season') return 'season';
  return 'library';
};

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
      aria-label={label}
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
 * to the wall, `s` opens the search field from anywhere, and `Enter` (the remote's OK) activates the
 * item that carries the ring — read from the focused element and swallowed inside the bar, so the
 * wall behind it never answers the same press. The way **in** is the wall's: the shelf and the season
 * screen call `stage.enterRail` on `↑`/`←` and this bar answers `railToken` by focusing the item of
 * the **current route** (Biblioteca on `/tv`, Lançamentos on `/tv/season`) — the same counters the
 * rail used, so no screen had to learn a second protocol.
 *
 * ## The focus
 *
 * Focus is a filled block: the item takes the text token as its background and the page token as its
 * ink, with a soft halo and a small scale. «Where I am» is a different signal — an accent marker under
 * the word — and the two never compete: while the ring is in the bar, the marker is painted only on
 * the item that also carries the block. Moving the ring off an item takes its marker with it, so one
 * press never leaves two items looking selected (run anime-tracker-ui-v6, operator's defect 3).
 */
export function TvTopNav({ onPick }: TvTopNavProps): ReactElement {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const stage = useTvStage();
  const claimRing = stage.claimRing;
  const tvSearch = useTvSearch();
  const { popReturn } = useTvPageHistory();
  const { setBrowsing } = tvSearch;
  const [fieldOpen, setFieldOpen] = useState(false);
  /**
   * The bar item that carries the ring, mirrored from the DOM focus (run anime-tracker-ui-v6,
   * defect 3). «Where the ring is» and «where I am» are two signals; the moment they sit on two
   * different items the previous stop stays painted as selected. While the bar has the ring, the
   * marker of the current screen is only painted on the item that also carries the block of light.
   */
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The wall card the bar took the ring from, so `↓` can hand it back without a query. */
  const lastCard = useRef<HTMLElement | null>(null);
  /** The item the field's arrow gives the ring back to, next render (operator's v7 defect 6). */
  const returnToItem = useRef<string | null>(null);
  /** Escape closed the field: the ring goes back to the wall card next render. */
  const returnToWall = useRef(false);
  /** The item that opened the field, so its arrow lands where the viewer pressed. */
  const openedFrom = useRef<string | null>(null);
  /** The last `railToken` this bar answered, so one hand-over is one landing. */
  const answeredRail = useRef(0);
  /** The last close-field token answered (S54): the wall asked, the bar closes once. */
  const answeredCloseField = useRef(0);

  /*
   * The wall paints the cour while the field is open and empty (operator's correction 8, run
   * anime-tracker-ui-v5), and the wall lives in another subtree: the one flag is published here.
   */
  useEffect(() => {
    setBrowsing(fieldOpen);
  }, [fieldOpen, setBrowsing]);

  const current = currentFor(pathname);
  const isLogs = pathname === '/logs';
  /** The phone bottom pill belongs to the home shelf; other screens keep the compact top bar. */
  const isHome = pathname === '/' || pathname === '/tv';
  /**
   * Spec 81: `/series/:id` and `/anilist/:id` are the detail shell on a phone — its bar becomes an
   * overlay with the gear corner and the same floating bottom pill as the shelf, while the pane
   * itself owns the round back arrow over the art.
   */
  const isDetail = pathname.startsWith('/series/') || pathname.startsWith('/anilist/');
  /** The item the route of the screen marks; the way in lands here, never on the first item. */
  const currentIndex = Math.max(
    0,
    DESTINATIONS.findIndex((destination) => destination.id === current),
  );

  /**
   * The index of an item by id, or the route's destination when the id is not (or no longer) in the
   * bar. `search` is the last item, after the two destinations.
   */
  const indexOfItem = useCallback(
    (id: string | null): number => {
      if (id === 'search') return DESTINATIONS.length;
      const found = DESTINATIONS.findIndex((destination) => destination.id === id);
      return found < 0 ? currentIndex : found;
    },
    [currentIndex],
  );

  /*
   * The ring, mirrored. React's focus events bubble, so one pair of handlers on the bar follows
   * every item. Leaving the bar (↓/Escape to the wall, the field taking the caret) clears the id,
   * which is what gives the screen marker back to the item that owns the route.
   */
  const onBarFocus = useCallback((event: ReactFocusEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement | null;
    const item = target?.closest<HTMLElement>('[data-item-id]') ?? null;
    setFocusedId(item?.getAttribute('data-item-id') ?? null);
  }, []);

  const onBarBlur = useCallback((event: ReactFocusEvent<HTMLElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && event.currentTarget.contains(next)) return;
    setFocusedId(null);
  }, []);

  /* The items unmount behind the field: no id may survive into the next render of the bar. */
  useEffect(() => {
    if (fieldOpen) setFocusedId(null);
  }, [fieldOpen]);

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

  const openSearch = useCallback(
    (fromItem: string | null = null): void => {
      openedFrom.current = fromItem;
      /*
       * The answers are painted by the shelf's wall, and only `/tv` renders it (run
       * anime-tracker-ui-v3). On the season, the series and the preview the field would open with
       * nowhere to show its answers, so the press goes home first and the bar that mounts there
       * answers the request.
       */
      if (pathname !== '/') {
        requestTvSearch();
        // Voltar with this search open owes the viewer the route they were browsing (defect 9).
        rememberSearchOrigin(`${pathname}${search}`);
        navigate({ pathname: '/', search });
        return;
      }
      claimRing('field');
      setFieldOpen(true);
    },
    [claimRing, navigate, pathname, search],
  );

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
    if (pathname !== '/') {
      discardTvSearchRequest();
      /*
       * The trip ended away from the wall (a result opened a preview, a series card was picked):
       * an origin nobody will claim must not hijack a later close.
       */
      discardSearchOrigin();
      setFieldOpen(false);
      claimRing('grid');
      return;
    }
    if (!claimTvSearchRequest()) return;
    returnToItem.current = null;
    claimRing('field');
    setFieldOpen(true);
  }, [claimRing, pathname]);

  const closeField = useCallback((): void => {
    /*
     * The field was closed from inside it (Escape on an empty term): the search is over, so the
     * ring goes back to **the wall**, on the card the shelf still paints as focused (run
     * anime-tracker-ui-v4). Landing on the bar's first item left the viewer one stop above the
     * screen they were browsing.
     *
     * A search opened from **another route** was a trip to the wall to find its answers (defect 9,
     * run anime-tracker-ui-v6): closing it gives the route back instead of leaving the viewer on
     * `/tv`, one screen away from where they pressed «Buscar».
     */
    setFieldOpen(false);
    claimRing('grid');
    const origin = claimSearchOrigin();
    if (origin !== null && origin !== `${pathname}${search}`) {
      /* S57: returning to the origin pops the search trip off the visit stack, same landing. */
      navigate(popReturn(origin));
      return;
    }
    /*
     * The card is painted again only after this render (the wall stops painting it while the field
     * owns the ring), so the landing is the effect below, not a selector read now.
     */
    returnToWall.current = true;
  }, [claimRing, currentIndex, focusItem, navigate, pathname, popReturn, search]);

  /**
   * The field's arrow: the menu returns with the ring on «Buscar» (S54 item 2, superseding the
   * v7 landing on the route's item) — back from the search lands where the viewer was searching.
   */
  const backToMenu = useCallback((): void => {
    openedFrom.current = null;
    returnToItem.current = 'search';
    setFieldOpen(false);
    claimRing('bar');
  }, [claimRing]);

  /*
   * The way in: a grid handed the ring to the rail (`stage.enterRail`), and the bar — which is the
   * rail now — takes it on its first item. Item refs are painted after this render, hence the effect.
   */
  useEffect(() => {
    if (stage.railToken === answeredRail.current) return;
    answeredRail.current = stage.railToken;
    if (stage.railToken === 0 || fieldOpen) return;
    focusItem(currentIndex);
  }, [currentIndex, fieldOpen, focusItem, stage.railToken]);

  /*
   * The items are unmounted while the field is open, so the ring can only be handed back after the
   * render that brings them back — one effect, one flag, no timer. The landing is the item that
   * opened the field (`Buscar`, say) or the destination of the route, never a hardcoded first item.
   */
  useEffect(() => {
    if (fieldOpen || returnToItem.current === null) return;
    const target = returnToItem.current;
    returnToItem.current = null;
    focusItem(indexOfItem(target));
  }, [fieldOpen, focusItem, indexOfItem]);

  /*
   * Escape's landing: the field is gone, so the wall paints its card again in this same commit —
   * and the ring goes back to it, exactly where the viewer left it (run anime-tracker-ui-v4).
   *
   * When the wall has not repainted a card yet (the term was cleared and the cour is still empty),
   * nothing here takes the ring: the shelf's own default stop lands it as soon as a card exists. A
   * fallback to the bar would put the ring on a menu item the viewer did not choose.
   */
  useEffect(() => {
    if (fieldOpen || !returnToWall.current) return;
    returnToWall.current = false;
    document
      .querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
      ?.focus({ preventScroll: true });
  }, [fieldOpen]);

  /* The wall asked to close the field (S54 item 3): same landing as Escape — back to the wall. */
  useEffect(() => {
    if (stage.closeFieldToken === answeredCloseField.current) return;
    answeredCloseField.current = stage.closeFieldToken;
    if (stage.closeFieldToken === 0 || !fieldOpen) return;
    returnToWall.current = true;
    setFieldOpen(false);
  }, [fieldOpen, stage.closeFieldToken]);

  const activate = useCallback(
    (id: string): void => {
      if (id === 'search') {
        openSearch('search');
        return;
      }
      /*
       * Picking a destination is the bar keeping the ring (operator's v7 defect 4): the screen the
       * item opens paints its own content, and the bar item stays the one selection instead of the
       * fresh wall lighting its first card under a menu that is already focused.
       */
      claimRing('bar');
      if (id === 'season') {
        navigate({ pathname: '/season', search });
        return;
      }
      /* S54 item 3: «Biblioteca» while the search owns the wall leaves the search — clear +
       * close, and the shelf's own restore puts the library back as it was. */
      if (tvSearch.active || tvSearch.browse) {
        tvSearch.clear();
        setFieldOpen(false);
        return;
      }
      onPick('library');
    },
    [claimRing, navigate, onPick, openSearch, search, tvSearch],
  );

  const onNavKeyDown = useTopNavRemote({
    itemRefs,
    focusItem,
    openSearch,
    onBack: backToWall,
    onActivate: activate,
  });

  const searchIndex = DESTINATIONS.length;

  return (
    <nav
      className={`tv-topnav${isLogs ? ' tv-topnav--logs' : ''}${isHome ? ' tv-topnav--home' : ''}${isDetail ? ' tv-topnav--detail' : ''}`}
      aria-label="Seções da TV"
      data-tv-topnav
      data-search-open={fieldOpen ? 'true' : 'false'}
      onKeyDown={onNavKeyDown}
      onFocus={onBarFocus}
      onBlur={onBarBlur}
    >
      <div className="tv-topnav-left">
        {isLogs ? (
          <button
            type="button"
            className="tv-topnav-round"
            aria-label="Voltar"
            data-tv-topnav-back
            onClick={() => navigate('/')}
          >
            <ArrowLeftIcon />
          </button>
        ) : null}
        <span className="tv-topnav-brand" aria-hidden="true">
          {/* Responsive brand (operator): the full wordmark paints above phone widths; near
              mobile only the D mark fits beside the centred destinations. */}
          <img
            className="tv-topnav-brand-img tv-topnav-brand-wordmark"
            src="/brand/anideck-wordmark.webp"
            alt=""
          />
          <img
            className="tv-topnav-brand-img tv-topnav-brand-mark"
            src="/brand/anideck-mark.webp"
            alt=""
          />
        </span>
      </div>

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
              current={
                destination.id === current && (focusedId === null || focusedId === destination.id)
              }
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
      <div className="tv-topnav-tail">
        <button
          type="button"
          className="tv-topnav-round tv-topnav-settings"
          aria-label="Configurações"
          aria-current={isLogs ? 'page' : undefined}
          data-active={String(isLogs)}
          onClick={() => navigate({ pathname: '/logs', search })}
        >
          <GearIcon />
        </button>
      </div>
    </nav>
  );
}
