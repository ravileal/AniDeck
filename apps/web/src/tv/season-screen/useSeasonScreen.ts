import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { currentSeasonWindow, fetchSeries } from '../../api/series';
import { useApi } from '../../state/useApi';
import type { AnimeMetadataDTO } from '../../api/types';
import { useTvReady } from '../TvShellPage';
import type { SeasonViewProps } from './SeasonView';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';
import { useSeasonAdd } from './useSeasonAdd';
import { useSeasonRingLoad, useSeasonSentinel } from './useSeasonLazyList';
import { useSeasonRing } from './useSeasonRing';
import { useSeasonRail } from './useSeasonRail';
import { useSeasonFocusScroll, useSeasonScrollMemory } from './useSeasonScrollMemory';
import { useSeasonWindows } from './useSeasonWindows';
import { pastSeasonWindows, seasonWindowFor, windowKey } from './seasonWindows';
import type { SeasonWindow, TvSeasonTab } from './seasonWindows';

/** Props of the screen itself (`gridColumns` is the tests' escape hatch, see `useSeasonRing`). */
export interface SeasonScreenOptions {
  gridColumns?: number;
}

/**
 * The orchestration of `/tv/season`: one clock, one ring, three windows and the lazy list over every
 * cour of the calendar (T63).
 *
 * The screen used to fetch the route's ceiling of 30 once and page *that answer* twelve at a time —
 * measured on FALL 2026, a cour of **117** entries ended up as **24** tiles (87 dropped by the
 * request cap, 6 more by a `status === 'RELEASING'` filter). Both cuts are gone: the route answers
 * one page of up to 50 and says whether the cour continues, so the screen walks pages 1..n of the
 * real cour and paints every entry it lists.
 *
 * Every window — **atual**, **próxima** and **passadas** (the four most recent cours before the
 * current one) — keeps its own pages, its own end-of-list and its own scroll position, so leaving a
 * cour halfway down and coming back puts the viewer where they were.
 *
 * Nothing here decides *what* the screen says: the state lives in the hooks beside this file
 * (`useSeasonWindows` for the pages, `useSeasonAdd` for the one write, `useSeasonRing` for the
 * remote, `useSeasonRail` for the capture-phase grammar, `useSeasonScrollMemory` for the per-cour
 * offset) and `SeasonView` paints the object this returns.
 */
export function useSeasonScreen({ gridColumns }: SeasonScreenOptions): SeasonViewProps {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [tab, setTab] = useState<TvSeasonTab>('current');
  // One clock for the mount: a cour and a calendar day do not change while the screen is open.
  const [now] = useState(() => new Date());
  const ready = useTvReady();

  const pasts = useMemo(() => pastSeasonWindows(now), [now]);

  /** The section is the page's scrollport (`.tv-home`): that is what the scroll pass moves. */
  const sectionRef = useRef<HTMLElement | null>(null);
  /** The painted wall, whose `grid-template-columns` is the column count of the grid row. */
  const gridRef = useRef<HTMLDivElement | null>(null);
  /** The element after the foot that the scroll trigger observes. */
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const season = useSeasonWindows(now);
  const {
    active,
    activeKey,
    loadMore,
    loadPage,
    selectWindow: moveWindow,
    selected,
    windows,
  } = season;

  useSeasonSentinel({
    hasEntries: active.entries.length > 0,
    sectionRef,
    sentinelRef,
    loadMore,
  });

  /* --- ownership ------------------------------------------------------------- */

  const library = useApi((signal) => fetchSeries({ signal }));
  const tracked = useMemo(
    () => new Set((library.data ?? []).map((series) => series.anilistId)),
    [library.data],
  );
  const visible = active.entries;
  const add = useSeasonAdd({ visible, tracked });

  /**
   * The shell's splash leaves on the first answer: this screen is a `/tv` destination too, and a
   * viewer who deep-links to /tv/season must not stare at the opening frame for a full second.
   * "Answered" includes answering with an error — the screen has something to say either way.
   */
  const reported = useRef(false);
  const initial = windows[windowKey(currentSeasonWindow(now))];
  useEffect(() => {
    if (reported.current) return;
    if (initial === undefined || (initial.loading && initial.page === 0)) return;
    reported.current = true;
    ready();
  }, [initial, ready]);

  /* --- the windows ----------------------------------------------------------- */

  const selectWindow = useCallback(
    (window: SeasonWindow): void => {
      moveWindow(window);
      add.setInAdd(null);
    },
    [add.setInAdd, moveWindow],
  );

  const selectTab = useCallback(
    (id: TvSeasonTab): void => {
      setTab(id);
      selectWindow(seasonWindowFor(id, now));
    },
    [now, selectWindow],
  );

  const openPreview = useCallback(
    (anime: AnimeMetadataDTO): void => {
      navigate({ pathname: `/tv/anilist/${anime.anilistId}`, search });
    },
    [navigate, search],
  );

  const leaveForShelf = useCallback((): void => {
    navigate({ pathname: '/tv', search });
  }, [navigate, search]);

  /* --- the ring -------------------------------------------------------------- */

  const { ring, stage, columnsForRow } = useSeasonRing({
    tab,
    pasts,
    visible,
    gridColumns,
    gridRef,
    selectTab,
    selectWindow,
    openPreview,
    leave: leaveForShelf,
  });

  const focusedRow = ring.focused?.row ?? -1;
  const focusedIndex = ring.focused?.index ?? -1;

  useSeasonRingLoad({ focused: ring.focused, tileCount: visible.length, loadMore });
  useSeasonScrollMemory({ activeKey, sectionRef, entryCount: visible.length });

  /** A move of the ring — or another window — puts the action away. */
  useEffect(() => {
    add.setInAdd(null);
  }, [activeKey, add.setInAdd, focusedIndex, focusedRow]);

  useSeasonRail({
    addIndex: add.inAdd,
    setAddIndex: add.setInAdd,
    visible,
    add: add.add,
    canAdd: add.canAdd,
    focused: ring.focused,
    columnsForRow,
    stage,
    sectionRef,
    focusStop: ring.focusOn,
  });

  useSeasonFocusScroll({ sectionRef, focusedRow, focusedIndex, tileCount: visible.length });

  const emptyLabel =
    active.error !== null
      ? `Não foi possível carregar a temporada: ${active.error}`
      : 'Nenhum anime nesta temporada.';

  /* The wall is being read and has nothing yet: the screen paints the mode's one loading block. */
  const loading = active.loading && visible.length === 0;

  const retry = useCallback((): void => {
    loadPage(selected, Math.max(1, active.page + 1));
  }, [active.page, loadPage, selected]);

  return {
    sectionRef,
    gridRef,
    sentinelRef,
    tab,
    pasts,
    selected,
    active,
    visible,
    ring,
    gridRow: TV_SEASON_STOP_ROWS.grid,
    emptyLabel,
    loading,
    addError: add.addError,
    adding: add.adding,
    inAdd: add.inAdd,
    isOwned: add.isOwned,
    onFocus: ring.focusOn,
    onSelectTab: selectTab,
    onSelectWindow: selectWindow,
    onOpen: openPreview,
    onAdd: add.add,
    onRetry: retry,
  };
}
