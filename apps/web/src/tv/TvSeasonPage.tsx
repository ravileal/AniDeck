import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toApiError } from '../api/client';
import {
  addAnimeToLibrary,
  currentSeasonWindow,
  fetchSeasonalAnimePage,
  fetchSeries,
  MEDIA_SEASONS,
  nextSeasonWindow,
  titleInitials,
  titleMetaCardLabel,
  TV_SEASON_DISCOVERY_LIMIT,
} from '../api/series';
import type { AnimeMetadataDTO, MediaSeason } from '../api/types';
import { useApi } from '../state/useApi';
import { useTvReady } from './TvShellPage';
import { useTvStage } from './tvStage';
import { columnOf, gridColumnsOf, lineOf, useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap, TvStopMapRow } from './useTvFocus';
import './tvSeason.css';

/**
 * `/tv/season` — «Lançamentos» (T51 §3), now a lazy list over every cour of the calendar (T63).
 *
 * The rail's fourth item is **not** a section of the library: it is the cour itself. The screen asks
 * the same discovery route the desktop's Temporada tab uses
 * (`GET /api/v1/metadata/season?season=&year=&limit=&page=`) and paints **every** entry the cour
 * lists, whether the tracker has it or not — that is the whole point of the entry.
 *
 * ## No pagination, no cut (T63 §1 and §4)
 *
 * The screen used to fetch the route's ceiling of 30 once and page *that answer* twelve at a time —
 * measured on FALL 2026, a cour of **117** entries ended up as **24** tiles (87 dropped by the
 * request cap, 6 more by a `status === 'RELEASING'` filter). Both cuts are gone:
 *
 * - the route now answers one page of up to 50 (AniList's own `perPage` ceiling) and says whether
 *   the cour continues (`x-season-has-next`), so the screen walks pages **1..n** of the real cour;
 * - nothing is filtered by status any more. A finished show AniList still lists in a cour *belongs*
 *   to the cour; the only filter left is "this season", which is what the request already says.
 *
 * Loading the next page is triggered two ways, because the screen is watched with a remote and with
 * a mouse: the sentinel after the wall is observed (`IntersectionObserver`, so scrolling to the end
 * loads more) and the ring's focus does it too — when the ring reaches the last tile the next page
 * is already in flight. Both go through the same guard, so a page costs exactly one request. When
 * the route answers "no more", the foot says «Fim da temporada» and nothing is asked again.
 *
 * ## Three windows (T63 §2)
 *
 * **Atual** (the calendar cour), **próxima** and **passadas** — the four most recent cours before
 * the current one, as a second row of chips that only exists while «Temporadas passadas» is on.
 * Every window keeps its own pages, its own end-of-list and its own scroll position: leaving a cour
 * halfway down and coming back puts the viewer where they were, which is the difference between a
 * selector and a reload.
 *
 * ## The remote
 *
 * The viewer watches on a television, so every control is a *stop* of the ring, stated as the
 * project's explicit map (`useTvFocus`, T37 §2 / T46 §1) instead of DOM order:
 *
 * ```
 *   row 0  tabs     ←/→ «Temporada atual» / «Próxima temporada» / «Temporadas passadas»
 *   row 1  pasts    ←/→ the four past cours (only while «passadas» is selected)
 *   row 2  wall     ←/→ walk the line, ↑/↓ change line by the *measured* column count
 * ```
 *
 * The pager is gone, and so are its stops: ↓ on the last line of the wall clamps (there is nothing
 * below to page), and reaching the last tile *is* how the remote asks for more.
 *
 * The one verb that does not fit a grid — "Adicionar", which belongs *inside* one tile — is reached
 * the way the series screen reaches `Baixar` (T40 §4): `→` at the right end of a line enters the
 * action of the tile the ring is on, `←` puts the ring back on the poster, and Enter there adds.
 *
 * Escape and webOS' back key (keyCode 461) leave for the shelf, which is the page one level up.
 */

/**
 * How many entries one request asks for: AniList's `perPage` ceiling, which the api clamps to.
 * Three pages for the 117-entry cour measured on 18/11/2026 — every one of them reachable here.
 */
export const TV_SEASON_LIMIT = TV_SEASON_DISCOVERY_LIMIT;

/** How many past cours the selector offers (T63 §2 asks for at least the last four). */
export const TV_SEASON_PAST_COUNT = 4;

export type TvSeasonTab = 'current' | 'next' | 'past';

/** The three halves of the calendar, named the way a viewer reads them. */
export const TV_SEASON_TABS: Readonly<Record<TvSeasonTab, string>> = Object.freeze({
  current: 'Temporada atual',
  next: 'Próxima temporada',
  past: 'Temporadas passadas',
});

/** The tabs in ring order (object key order is an implementation detail of the map above). */
export const TV_SEASON_TAB_IDS: readonly TvSeasonTab[] = Object.freeze<TvSeasonTab[]>([
  'current',
  'next',
  'past',
]);

const SEASON_LABELS: Record<MediaSeason, string> = {
  WINTER: 'Inverno',
  SPRING: 'Primavera',
  SUMMER: 'Verão',
  FALL: 'Outono',
};

/** One cour of the calendar: what the route is asked for and what the chips name. */
export interface SeasonWindow {
  season: MediaSeason;
  year: number;
}

/** A window's identity in the per-window state map (`FALL:2026`). */
export const windowKey = (window: SeasonWindow): string => `${window.season}:${window.year}`;

/** Same cour, by value (the windows are rebuilt on every render). */
export const sameWindow = (left: SeasonWindow, right: SeasonWindow): boolean =>
  left.season === right.season && left.year === right.year;

/**
 * The window a tab asks the route for; the calendar is the only clock in the decision.
 *
 * `past` has no single answer — it opens on the most recent past cour, and the chips below the tabs
 * let the viewer walk the rest (`pastSeasonWindows`).
 */
export function seasonWindowFor(tab: TvSeasonTab, now: Date = new Date()): SeasonWindow {
  if (tab === 'current') return currentSeasonWindow(now);
  if (tab === 'next') return nextSeasonWindow(now);
  return pastSeasonWindows(now)[0] ?? currentSeasonWindow(now);
}

/**
 * The `count` cours before the current one, newest first: from FALL 2026 that is SUMMER 2026,
 * SPRING 2026, WINTER 2026 and FALL 2025. The ordinal (`year * 4 + seasonIndex`) is what makes the
 * walk cross the year boundary without special cases.
 */
export function pastSeasonWindows(
  now: Date = new Date(),
  count: number = TV_SEASON_PAST_COUNT,
): SeasonWindow[] {
  const current = currentSeasonWindow(now);
  const index = MEDIA_SEASONS.indexOf(current.season);
  const base = current.year * MEDIA_SEASONS.length + (index < 0 ? 0 : index);

  const windows: SeasonWindow[] = [];
  for (let step = 1; step <= count; step += 1) {
    const ordinal = base - step;
    const season =
      MEDIA_SEASONS[
        ((ordinal % MEDIA_SEASONS.length) + MEDIA_SEASONS.length) % MEDIA_SEASONS.length
      ];
    if (season === undefined) continue;
    windows.push({ season, year: Math.floor(ordinal / MEDIA_SEASONS.length) });
  }
  return windows;
}

/** `Verão de 2026` — the line under the title and the label of a past-cour chip. */
export function seasonWindowLabel(window: SeasonWindow): string {
  return `${SEASON_LABELS[window.season]} de ${window.year}`;
}

/* --- the stops of the screen -------------------------------------------------- */

/** The rows the ring walks, exported so a test reads the same statement the screen uses. */
export const TV_SEASON_STOP_ROWS = Object.freeze({ tabs: 0, past: 1, grid: 2 });

/**
 * The explicit stop map of the page (T46 §1's map, T51 §3's `grid` row, T63's window rows).
 *
 * - **tabs**: three stops on one line; ↓ is the past chips row when it exists, else the wall.
 * - **pasts**: the four past cours, one line; ↑ is the tabs, ↓ is the wall. An empty row (no past
 *   selected, or a calendar with no past) holds no stop and is simply skipped by the map.
 * - **wall**: `tileCount` posters in lines of the measured column count. ↑ on its first line is the
 *   row above it, and there is nothing below: the pager row is gone with the pagination.
 *
 * Exported as a pure function of what the page holds: no counts are hidden inside the component.
 */
export function tvSeasonStopMap(input: { tiles: number; pastCount: number }): TvStopMap {
  const above = input.pastCount > 0 ? TV_SEASON_STOP_ROWS.past : TV_SEASON_STOP_ROWS.tabs;
  const rows: TvStopMapRow[] = [
    {
      axis: 'horizontal',
      count: TV_SEASON_TAB_IDS.length,
      down: input.pastCount > 0 ? TV_SEASON_STOP_ROWS.past : TV_SEASON_STOP_ROWS.grid,
    },
    {
      axis: 'horizontal',
      count: Math.max(0, input.pastCount),
      up: TV_SEASON_STOP_ROWS.tabs,
      down: TV_SEASON_STOP_ROWS.grid,
    },
    { axis: 'grid', count: Math.max(0, input.tiles), up: above },
  ];
  return rows;
}

/* --- one window's state ------------------------------------------------------- */

/** Everything one cour remembers while the viewer is elsewhere on the screen. */
export interface SeasonWindowState {
  entries: readonly AnimeMetadataDTO[];
  /** Last page that arrived; `0` until the first answer. */
  page: number;
  /** Whether the route said the cour continues (`x-season-has-next`). */
  hasNext: boolean;
  loading: boolean;
  error: string | null;
}

const emptyWindow = (): SeasonWindowState => ({
  entries: [],
  page: 0,
  hasNext: false,
  loading: false,
  error: null,
});

/** Appends a page, dropping entries the cour already showed (AniList can shift between pages). */
export function mergeEntries(
  current: readonly AnimeMetadataDTO[],
  page: readonly AnimeMetadataDTO[],
): AnimeMetadataDTO[] {
  const seen = new Set(current.map((anime) => anime.anilistId));
  return [...current, ...page.filter((anime) => !seen.has(anime.anilistId))];
}

export interface TvSeasonPageProps {
  /**
   * How many posters share a line, when the page must not measure them. Omitted — the app's case —
   * means "read the tracks off the painted wall"; a number exists for the tests, which run in jsdom
   * and therefore have no grid layout to measure (the same escape hatch `TvShelfPage` offers).
   */
  gridColumns?: number;
}

export function TvSeasonPage({ gridColumns }: TvSeasonPageProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [tab, setTab] = useState<TvSeasonTab>('current');
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  /** The tile whose "Adicionar" action the ring stepped into; `null` while it is on the poster. */
  const [inAdd, setInAdd] = useState<number | null>(null);
  // One clock for the mount: a cour and a calendar day do not change while the screen is open.
  const [now] = useState(() => new Date());
  const ready = useTvReady();

  const pasts = useMemo(() => pastSeasonWindows(now), [now]);
  /** The cour on screen; the tabs choose its family, the past chips choose inside «passadas». */
  const [selected, setSelected] = useState<SeasonWindow>(() => currentSeasonWindow(now));

  /**
   * Every window the viewer has opened, by `season:year` (T63 §2): pages, end-of-list, error and
   * whether a request is in flight all live here, so coming back to a cour costs no request.
   */
  const [windows, setWindows] = useState<Record<string, SeasonWindowState>>({});

  const activeKey = windowKey(selected);
  const active = windows[activeKey] ?? emptyWindow();

  /** The section is the page's scrollport (`.tv-home`): that is what the scroll pass moves. */
  const sectionRef = useRef<HTMLElement | null>(null);
  /** The painted wall, whose `grid-template-columns` is the column count of the grid row. */
  const gridRef = useRef<HTMLDivElement | null>(null);

  /** Requests in flight, by `window#page`: the one guard both triggers share (T63 §1). */
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadPage = useCallback((window: SeasonWindow, page: number): void => {
    const key = windowKey(window);
    const token = `${key}#${String(page)}`;
    if (inFlight.current.has(token)) return;
    inFlight.current.add(token);

    setWindows((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyWindow()), loading: true, error: null },
    }));

    void fetchSeasonalAnimePage(window, { page, limit: TV_SEASON_LIMIT }).then(
      ({ entries, hasNext }) => {
        inFlight.current.delete(token);
        if (!mounted.current) return;
        setWindows((current) => {
          const previous = current[key] ?? emptyWindow();
          return {
            ...current,
            [key]: {
              entries: page <= 1 ? [...entries] : mergeEntries(previous.entries, entries),
              page,
              hasNext,
              loading: false,
              error: null,
            },
          };
        });
      },
      (reason: unknown) => {
        inFlight.current.delete(token);
        if (!mounted.current) return;
        setWindows((current) => ({
          ...current,
          [key]: {
            ...(current[key] ?? emptyWindow()),
            loading: false,
            error: toApiError(reason).message,
          },
        }));
      },
    );
  }, []);

  /* --- the lazy list --------------------------------------------------------- */

  const activeRef = useRef(active);
  activeRef.current = active;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  /** The next page of the cour on screen — the one trigger the mouse, the sentinel and the ring use. */
  const loadMore = useCallback((): void => {
    const state = activeRef.current;
    if (state.loading || !state.hasNext || state.error !== null || state.page === 0) return;
    loadPage(selectedRef.current, state.page + 1);
  }, [loadPage]);

  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  /** First page of a window that was never opened (or whose last attempt failed before page 1). */
  useEffect(() => {
    const state = windows[activeKey];
    if (state !== undefined && (state.page > 0 || state.loading || state.error !== null)) return;
    loadPage(selected, 1);
  }, [activeKey, loadPage, selected, windows]);

  const hasEntries = active.entries.length > 0;
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  /**
   * The mouse/scroll trigger: the sentinel sits after the foot of the list, so "the viewer scrolled
   * to the end" is exactly "the sentinel entered the scrollport". jsdom has no
   * `IntersectionObserver` — the ring's focus trigger and the tests' fake observer cover it there.
   */
  useEffect(() => {
    if (!hasEntries) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const target = sentinelRef.current;
    if (target === null) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) loadMoreRef.current();
      },
      { root: sectionRef.current, rootMargin: '240px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasEntries]);

  /* --- ownership ------------------------------------------------------------- */

  const library = useApi((signal) => fetchSeries({ signal }));

  /**
   * The shell's splash leaves on the first answer: this screen is a `/tv` destination too, and a
   * viewer who deep-links to /tv/season must not stare at the opening frame for a full second.
   * "Answered" includes answering with an error — the screen has something to say either way.
   */
  const reported = useRef(false);
  const initialKey = windowKey(currentSeasonWindow(now));
  const initial = windows[initialKey];
  useEffect(() => {
    if (reported.current) return;
    if (initial === undefined || (initial.loading && initial.page === 0)) return;
    reported.current = true;
    ready();
  }, [initial, ready]);

  const tracked = useMemo(
    () => new Set((library.data ?? []).map((series) => series.anilistId)),
    [library.data],
  );
  const addedSet = useMemo(() => new Set(added), [added]);

  const visible = active.entries;

  const hasAdd = useCallback(
    (index: number): boolean => {
      const anime = visible[index];
      if (anime === undefined) return false;
      return !tracked.has(anime.anilistId) && !addedSet.has(anime.anilistId);
    },
    [addedSet, tracked, visible],
  );

  const handleAdd = useCallback(
    (anime: AnimeMetadataDTO): void => {
      if (adding !== null) return;
      setAdding(anime.anilistId);
      setAddError(null);
      void addAnimeToLibrary(anime.anilistId, 'future').then(
        () => {
          setAdding(null);
          setInAdd(null);
          setAdded((current) =>
            current.includes(anime.anilistId) ? current : [...current, anime.anilistId],
          );
        },
        (reason: unknown) => {
          setAdding(null);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding],
  );

  const openPreview = useCallback(
    (anime: AnimeMetadataDTO): void => {
      navigate({ pathname: `/tv/anilist/${anime.anilistId}`, search });
    },
    [navigate, search],
  );

  /* --- the windows ----------------------------------------------------------- */

  const selectWindow = useCallback((window: SeasonWindow): void => {
    setSelected((current) => (sameWindow(current, window) ? current : window));
    setInAdd(null);
  }, []);

  const selectTab = useCallback(
    (id: TvSeasonTab): void => {
      setTab(id);
      selectWindow(seasonWindowFor(id, now));
    },
    [now, selectWindow],
  );

  const emptyLabel =
    active.error !== null
      ? `Não foi possível carregar a temporada: ${active.error}`
      : active.loading
        ? 'Carregando…'
        : 'Nenhum anime nesta temporada.';

  /* --- the ring -------------------------------------------------------------- */

  const stage = useTvStage();

  const columnsForRow = useCallback(
    (row: number): number =>
      row === TV_SEASON_STOP_ROWS.grid ? (gridColumns ?? gridColumnsOf(gridRef.current)) : 1,
    [gridColumns],
  );

  const ringRows = useMemo<readonly number[]>(
    () => [TV_SEASON_TAB_IDS.length, tab === 'past' ? pasts.length : 0, visible.length],
    [pasts.length, tab, visible.length],
  );

  const ringMap = useMemo<TvStopMap>(
    () =>
      tvSeasonStopMap({
        tiles: visible.length,
        pastCount: tab === 'past' ? pasts.length : 0,
      }),
    [pasts.length, tab, visible.length],
  );

  /**
   * Where the screen opens: the first poster, because the cour is what the viewer came for. With no
   * poster at all (a load, an empty cour) the ring parks on the tab they are on, so the header is
   * still reachable and the screen is never dead.
   */
  const ringInitial = useMemo<TvFocus>(
    () =>
      visible.length > 0
        ? { row: TV_SEASON_STOP_ROWS.grid, index: 0 }
        : { row: TV_SEASON_STOP_ROWS.tabs, index: TV_SEASON_TAB_IDS.indexOf(tab) },
    [tab, visible.length],
  );

  const leaveForShelf = useCallback((): void => {
    navigate({ pathname: '/tv', search });
  }, [navigate, search]);

  const activate = useCallback(
    (focus: TvFocus): void => {
      if (focus.row === TV_SEASON_STOP_ROWS.tabs) {
        const id = TV_SEASON_TAB_IDS[focus.index];
        if (id !== undefined) selectTab(id);
        return;
      }
      if (focus.row === TV_SEASON_STOP_ROWS.past) {
        const window = pasts[focus.index];
        if (window !== undefined) selectWindow(window);
        return;
      }
      const anime = visible[focus.index];
      if (anime === undefined) return;
      openPreview(anime);
    },
    [openPreview, pasts, selectTab, selectWindow, visible],
  );

  const ring = useTvFocus({
    rows: ringRows,
    columns: columnsForRow,
    map: ringMap,
    // Installed for the whole life of the screen: a press made while the cour is in flight is
    // buffered by the hook and replayed on the first render that has a poster.
    enabled: true,
    initial: ringInitial,
    onActivate: activate,
    onBack: leaveForShelf,
  });

  /** The click's way in (T40 §1): a pointer press picks the stop it landed on, then does the thing. */
  const focusStop = ring.focusOn;

  /**
   * The remote's lazy-loading trigger (T63 §1): when the ring lands on the last tile, the cour has
   * more to show and the page is already being fetched — one request, because `loadMore` refuses
   * while one is in flight. The viewer never has to "scroll" to the end with a remote: walking
   * there is the gesture.
   */
  const gridRow = TV_SEASON_STOP_ROWS.grid;
  const focusedRow = ring.focused?.row ?? -1;
  const focusedIndex = ring.focused?.index ?? -1;
  useEffect(() => {
    if (focusedRow !== gridRow || focusedIndex < 0) return;
    if (focusedIndex < visible.length - 1) return;
    loadMore();
  }, [focusedIndex, focusedRow, gridRow, loadMore, visible.length]);

  /* --- per-window scroll ----------------------------------------------------- */

  /**
   * Where each window was left (T63 §2). Kept outside React state: it is a scroll offset, not a
   * reason to re-render, and it is read/written exactly when the window changes.
   */
  const scrollMemory = useRef(new Map<string, number>());
  const previousKey = useRef(activeKey);
  const pendingRestore = useRef<string | null>(null);

  useEffect(() => {
    const element = sectionRef.current;
    const previous = previousKey.current;
    if (previous === activeKey) return;
    if (element !== null) scrollMemory.current.set(previous, element.scrollTop);
    previousKey.current = activeKey;

    const remembered = scrollMemory.current.get(activeKey) ?? 0;
    pendingRestore.current = remembered > 0 ? activeKey : null;
    if (element !== null) element.scrollTop = 0;
  }, [activeKey]);

  /** The first page of the window we just returned to lands after the switch: restore then. */
  useEffect(() => {
    if (pendingRestore.current !== activeKey) return;
    if (active.entries.length === 0) return;
    const element = sectionRef.current;
    pendingRestore.current = null;
    if (element !== null) element.scrollTop = scrollMemory.current.get(activeKey) ?? 0;
  }, [active.entries.length, activeKey]);

  /* --- the add action inside a tile ------------------------------------------ */

  /** The line `←` handed to the rail; the rail's `→` lands back on it (T66 §1). */
  const handedOver = useRef(0);
  const answeredToken = useRef(0);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (inAdd !== null) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const anime = visible[inAdd];
          if (anime !== undefined && hasAdd(inAdd)) handleAdd(anime);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInAdd(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      const focused = ring.focused;
      if (focused === null) return;

      /*
       * The left edge of the wall is the rail (T66 §1): `←` on the first column of a line hands the
       * ring over and remembers the line, and the rail's `→` brings it back to that same line. The
       * press is taken in the capture phase so the ring never sees it and never clamps on the edge.
       */
      if (event.key === 'ArrowLeft' && focused.row === gridRow && stage.hasRail) {
        const width = columnsForRow(gridRow);
        if (columnOf(focused.index, width) === 0) {
          event.preventDefault();
          event.stopPropagation();
          handedOver.current = lineOf(focused.index, width);
          stage.enterRail(handedOver.current);
          return;
        }
      }

      if (event.key !== 'ArrowRight' || focused.row !== gridRow) return;
      if (!hasAdd(focused.index)) return;
      // Only the right end of a line hands over: everywhere else `→` walks the wall.
      const width = columnsForRow(gridRow);
      const atLineEnd =
        columnOf(focused.index, width) === width - 1 || focused.index === visible.length - 1;
      if (!atLineEnd) return;
      event.preventDefault();
      event.stopPropagation();
      setInAdd(focused.index);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [columnsForRow, gridRow, handleAdd, hasAdd, inAdd, ring.focused, stage, visible]);

  /** A move of the ring — or another window — puts the action away. */
  useEffect(() => {
    setInAdd(null);
  }, [focusedIndex, focusedRow, activeKey]);

  /**
   * The ring comes back from the rail (T66 §1): `→` on a rail item lands on the leftmost poster of
   * the line that handed over. The element is focused directly as well — landing on the tile the
   * ring was already on is a no-op state update, and the browser's focus would stay in the rail.
   */
  useEffect(() => {
    if (stage.gridToken === answeredToken.current) return;
    answeredToken.current = stage.gridToken;
    if (stage.gridToken === 0 || stage.gridIntent !== 'rail') return;
    if (visible.length === 0) return;

    const width = columnsForRow(gridRow);
    const index = Math.min(handedOver.current * width, visible.length - 1);
    focusStop(gridRow, index);
    const anime = visible[index];
    if (anime === undefined) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(
      `[data-card-id="season:${String(anime.anilistId)}"]`,
    );
    card?.focus({ preventScroll: true });
  }, [columnsForRow, focusStop, gridRow, stage.gridIntent, stage.gridToken, visible]);

  /** Keeps the focused stop inside the page's band (the section is its own scrollport). */
  useEffect(() => {
    if (focusedRow < 0) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(
      '[data-tv-card][data-focused="true"]',
    );
    if (card === null || card === undefined) return;
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [focusedIndex, focusedRow, visible.length]);

  /* --- paint ----------------------------------------------------------------- */

  return (
    <section className="tv-home tv-season" aria-label="Lançamentos" data-tv-season ref={sectionRef}>
      <header className="tv-season-head">
        <div className="tv-season-titles">
          <h2 className="tv-home-heading">Lançamentos</h2>
          <p className="tv-season-subtitle">
            {`${seasonWindowLabel(selected)} · todos os animes da temporada, estejam na biblioteca ou não`}
          </p>
        </div>
        <div className="tv-season-windows">
          <div className="tv-season-tabs" role="group" aria-label="Temporada">
            {TV_SEASON_TAB_IDS.map((id, index) => (
              <button
                key={id}
                type="button"
                className="tv-season-tab"
                data-tv-card
                data-card-id={`tab:${id}`}
                data-active={tab === id ? 'true' : 'false'}
                data-focused={ring.isFocused(TV_SEASON_STOP_ROWS.tabs, index) ? 'true' : 'false'}
                aria-pressed={tab === id}
                ref={ring.registerCard(TV_SEASON_STOP_ROWS.tabs, index)}
                onPointerDown={() => focusStop(TV_SEASON_STOP_ROWS.tabs, index)}
                onClick={() => {
                  focusStop(TV_SEASON_STOP_ROWS.tabs, index);
                  selectTab(id);
                }}
              >
                {TV_SEASON_TABS[id]}
              </button>
            ))}
          </div>

          {tab === 'past' ? (
            <div
              className="tv-season-tabs tv-season-pasts"
              role="group"
              aria-label="Temporadas passadas"
            >
              {pasts.map((window, index) => (
                <button
                  key={windowKey(window)}
                  type="button"
                  className="tv-season-tab"
                  data-tv-card
                  data-card-id={`past:${windowKey(window)}`}
                  data-active={sameWindow(window, selected) ? 'true' : 'false'}
                  data-focused={ring.isFocused(TV_SEASON_STOP_ROWS.past, index) ? 'true' : 'false'}
                  aria-pressed={sameWindow(window, selected)}
                  ref={ring.registerCard(TV_SEASON_STOP_ROWS.past, index)}
                  onPointerDown={() => focusStop(TV_SEASON_STOP_ROWS.past, index)}
                  onClick={() => {
                    focusStop(TV_SEASON_STOP_ROWS.past, index);
                    selectWindow(window);
                  }}
                >
                  {seasonWindowLabel(window)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </header>

      {addError === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível adicionar à biblioteca: {addError}
        </p>
      )}

      {active.error !== null && hasEntries ? (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar mais lançamentos: {active.error}
        </p>
      ) : null}

      {visible.length === 0 ? (
        <p className="tv-home-status" role="status">
          {emptyLabel}
        </p>
      ) : null}

      {visible.length === 0 ? null : (
        <div className="tv-home-grid" data-tv-grid data-tv-season-grid ref={gridRef}>
          {visible.map((anime, index) => {
            const owned = tracked.has(anime.anilistId) || addedSet.has(anime.anilistId);
            const busy = adding === anime.anilistId;
            const meta = titleMetaCardLabel({
              format: anime.format,
              year: anime.year,
              episodesTotal: anime.episodesTotal,
            });
            return (
              <div className="tv-tile-slot tv-season-slot" key={anime.anilistId}>
                <button
                  type="button"
                  className="tv-tile"
                  data-tv-card
                  data-card-id={`season:${anime.anilistId}`}
                  data-owned={owned ? 'true' : 'false'}
                  data-focused={ring.isFocused(gridRow, index) ? 'true' : 'false'}
                  ref={ring.registerCard(gridRow, index)}
                  onPointerDown={() => focusStop(gridRow, index)}
                  onClick={() => {
                    focusStop(gridRow, index);
                    openPreview(anime);
                  }}
                  aria-label={[anime.titleRomaji, meta].filter(Boolean).join(', ')}
                >
                  <span className="tv-tile-thumb">
                    {anime.coverImage === null ? (
                      <span className="tv-tile-initials" aria-hidden="true">
                        {titleInitials(anime.titleRomaji)}
                      </span>
                    ) : (
                      <img src={anime.coverImage} alt="" loading="lazy" />
                    )}
                    {owned ? (
                      <span className="tv-season-owned" data-tv-season-owned>
                        Na biblioteca
                      </span>
                    ) : null}
                  </span>
                  <span className="tv-tile-title">{anime.titleRomaji}</span>
                  <span className="tv-tile-meta">{meta}</span>
                </button>
                {owned ? null : (
                  <button
                    type="button"
                    className="tv-season-add"
                    data-tv-season-add={anime.anilistId}
                    data-focused={inAdd === index ? 'true' : 'false'}
                    disabled={adding !== null && !busy}
                    onClick={() => handleAdd(anime)}
                    aria-label={`Adicionar ${anime.titleRomaji} à biblioteca`}
                  >
                    {busy ? 'Adicionando…' : 'Adicionar'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {visible.length === 0 ? null : (
        <div className="tv-season-foot" data-tv-season-foot>
          {active.loading ? (
            <p className="tv-season-loading" role="status" data-tv-season-loading>
              Carregando mais lançamentos…
            </p>
          ) : null}
          {active.error === null && !active.loading && active.hasNext ? (
            <p className="tv-season-more" role="status" data-tv-season-more>
              Desça até o fim para carregar mais
            </p>
          ) : null}
          {!active.hasNext && !active.loading ? (
            <p className="tv-season-end" role="status" data-tv-season-end>
              {`Fim da temporada · ${String(visible.length)} ${
                visible.length === 1 ? 'anime' : 'animes'
              }`}
            </p>
          ) : null}
          {active.error !== null ? (
            <button
              type="button"
              className="tv-season-retry"
              onClick={() => loadPage(selected, Math.max(1, active.page + 1))}
            >
              Tentar de novo
            </button>
          ) : null}
        </div>
      )}

      <div
        ref={sentinelRef}
        className="tv-season-sentinel"
        aria-hidden="true"
        data-tv-season-sentinel
      />
    </section>
  );
}
