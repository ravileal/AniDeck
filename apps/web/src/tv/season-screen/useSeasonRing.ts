import { useCallback, useMemo } from 'react';
import type { RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import { useTvStage } from '../tvStage';
import type { TvStage } from '../tvStage';
import { gridColumnsOf, useTvFocus } from '../useTvFocus';
import type { TvFocus, TvFocusApi, TvStopMap } from '../useTvFocus';
import { TV_SEASON_STOP_ROWS, tvSeasonStopMap } from './seasonStopMap';
import { TV_SEASON_TAB_IDS } from './seasonWindows';
import type { SeasonWindow, TvSeasonTab } from './seasonWindows';

/** The ring of `/tv/season`: the focus itself, the stage it is mounted in and the wall's width. */
export interface SeasonRingApi {
  ring: TvFocusApi;
  stage: TvStage;
  /** The column count of a row: the wall's measured tracks, or 1 for the header lines. */
  columnsForRow: (row: number) => number;
}

/**
 * The remote's ring over the screen's explicit stop map (`tvSeasonStopMap`): three tabs, the four
 * past cours while «passadas» is selected, and the wall.
 *
 * The ring is installed for the whole life of the screen: a press made while the cour is in flight
 * is buffered by the hook and replayed on the first render that has a poster. Where it opens is the
 * first poster, because the cour is what the viewer came for; with no poster at all (a load, an
 * empty cour) it parks on the tab they are on, so the header is still reachable and the screen is
 * never dead.
 */
export function useSeasonRing(input: {
  tab: TvSeasonTab;
  pasts: readonly SeasonWindow[];
  /** The entries on the wall. */
  visible: readonly AnimeMetadataDTO[];
  /**
   * How many posters share a line, when the page must not measure them. Omitted — the app's case —
   * means "read the tracks off the painted wall"; a number exists for the tests, which run in jsdom
   * and therefore have no grid layout to measure (the same escape hatch `TvShelfPage` offers).
   */
  gridColumns?: number;
  /** The painted wall, whose `grid-template-columns` is the column count of the grid row. */
  gridRef: RefObject<HTMLDivElement>;
  selectTab: (id: TvSeasonTab) => void;
  selectWindow: (window: SeasonWindow) => void;
  openPreview: (anime: AnimeMetadataDTO) => void;
  /** Escape and the webOS back key: the shelf, which is the page one level up. */
  leave: () => void;
}): SeasonRingApi {
  const { gridColumns, gridRef, leave, openPreview, pasts, selectTab, selectWindow, tab, visible } =
    input;
  const stage = useTvStage();

  const columnsForRow = useCallback(
    (row: number): number =>
      row === TV_SEASON_STOP_ROWS.grid ? (gridColumns ?? gridColumnsOf(gridRef.current)) : 1,
    [gridColumns, gridRef],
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

  const ringInitial = useMemo<TvFocus>(
    () =>
      visible.length > 0
        ? { row: TV_SEASON_STOP_ROWS.grid, index: 0 }
        : { row: TV_SEASON_STOP_ROWS.tabs, index: TV_SEASON_TAB_IDS.indexOf(tab) },
    [tab, visible.length],
  );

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
    onBack: leave,
  });

  return { ring, stage, columnsForRow };
}
