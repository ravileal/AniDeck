import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import { isInRail } from '../focus/dom';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import { useRowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import {
  focusScrollDelta,
  initialEpisodeIndex,
  TV_SERIES_LIST_SELECTOR,
} from '../seriesNavigation';
import { tvFocusMemory, tvSeriesFocus } from '../tvFocusMemory';
import { tvSeriesStopMap } from '../tvSeriesScreen';
import type { TvChip } from '../tvSeriesScreen';
import { useTvStage } from '../tvStage';
import { useTvFocus } from '../useTvFocus';
import type { TvFocus, TvFocusApi, TvStopMap } from '../useTvFocus';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { BACK_ROW, CHIP_ROW, EPISODE_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import { stopIndexOf } from './screenData';

/**
 * The ring of `/tv/series/:id`: four rows, their corners and the season's own scroll (T40 §1/§3,
 * T46 §1, T64, T70, T81, T83 §3).
 *
 * The screen used to wire this in its body — the remembered stop, the walk map, the sub-focus, the
 * centring and the pointer's two entry points, 90 lines interleaved with the writes. It is one
 * concern: *where the remote stands and what the corners of that row are*. The writes stay in their
 * own hooks and arrive here as callbacks, so a press is a ring move plus one call.
 */
export interface SeriesRingOptions {
  seriesId: number;
  /** `null` while the season is unread: the ring still listens, with empty rows. */
  series: TvSeriesDetail | null;
  /** Every row of the season, in display order. */
  rows: readonly TvEpisodeRow[];
  /** The situation chips, in ring order. */
  chips: readonly TvChip[];
  /** The row the removal owns (T70), if any. */
  removalKey: string | null;
  /** The row whose removal notice is up, if any. */
  noticeKey: string | null;
  /** The screen's own `disarmDelete`: any real ring move drops the armed trash (T64). */
  disarmDelete: () => void;
  /** The screen's OK, resolved against the stop the ring names. */
  activate: (focus: TvFocus, source?: 'key' | 'pointer') => void;
  /** The screen's `onBack`: `←` inside a corner, the shelf with nothing entered. */
  handleBack: () => void;
  /** The row's own control, written by this hook and read by the removal that must enter it. */
  subfocusRef: MutableRefObject<RowSubfocus | null>;
  /** The list element that scrolls: the focused episode is centred in it. */
  pageRef: RefObject<HTMLElement>;
  downloadOnly: (row: TvEpisodeRow) => Promise<void>;
  retryRow: (row: TvEpisodeRow) => void;
  cancelRow: (row: TvEpisodeRow) => Promise<void>;
  deleteRow: (row: TvEpisodeRow) => Promise<void>;
  monitorRow: (row: TvEpisodeRow) => Promise<void>;
  /** The failed row's info corner: opens the dialog that explains the reason. */
  openFailure: (key: string) => void;
  /** The explicit play corner (downloaded rows): same as card play. */
  activateRow: (row: TvEpisodeRow) => void;
}

/** What the screen paints and what its pointer calls, all of it the ring's answer. */
export interface SeriesRing {
  ring: TvFocusApi;
  /** The corners of the focused row, and the remote's grammar inside them. */
  subfocus: RowSubfocus;
  /** `row key → position among the rows`: the season's cards are registered by it. */
  stopIndex: ReadonlyMap<string, number>;
  /** The chip the ring is on, when it is on the chips row. */
  focusedChip: TvChip | null;
  /** The ring's row index, `-1` when nothing is focused (the disarm effect's key). */
  ringRow: number;
  /** The ring's row key, or `null` when nothing is focused. */
  ringKey: string | null;
  /** The ring is on the removal stop, which is the row below the first line (T46 §1). */
  removeStopFocused: boolean;
  /** Every press on a row's own control counts as the viewer taking the screen (T83 §3). */
  press: (action: () => void) => () => void;
  /** The pointer's press down: the ring follows the cursor and drops any sub-control. */
  focusByPointer: (focus: TvFocus) => void;
  /** The pointer's press up: it lands on the row, and on the row it activates the row. */
  activateByPointer: (focus: TvFocus) => void;
  /** The banner is a control (T40 §1): it focuses and activates the still it belongs to. */
  activateFromBanner: () => void;
}

export function useSeriesRing(options: SeriesRingOptions): SeriesRing {
  const {
    seriesId,
    series,
    rows,
    chips,
    removalKey,
    noticeKey,
    disarmDelete,
    activate,
    handleBack,
    subfocusRef,
    pageRef,
    downloadOnly,
    retryRow,
    cancelRow,
    deleteRow,
    monitorRow,
    openFailure,
    activateRow,
  } = options;

  /** The stop the viewer left, read once per screen: `remember()` is what the player wrote. */
  const remembered = useRef<string | null>(tvFocusMemory.recall(tvSeriesFocus(seriesId)));

  const initial = useMemo<TvFocus | null>(() => {
    if (rows.length === 0) return null;
    const rememberedKey = remembered.current;
    if (rememberedKey !== null) {
      const index = rows.findIndex((row) => row.key === rememberedKey);
      if (index >= 0) return { row: EPISODE_ROW, index };
    }
    // Where the viewer stopped: the last started episode, else the next one, else the first.
    return { row: EPISODE_ROW, index: initialEpisodeIndex(rows) };
  }, [rows]);

  /** Where each live row sits in the ring: the stop index is its position among the rows. */
  const stopIndex = useMemo<ReadonlyMap<string, number>>(() => stopIndexOf(rows), [rows]);

  const ringRows = useMemo<readonly number[]>(
    () => (series === null ? [0, 0, 0, 0] : [1, chips.length, 1, rows.length]),
    [chips.length, rows.length, series],
  );

  const ringMap = useMemo<TvStopMap>(
    () => tvSeriesStopMap(chips.length, rows.length),
    [chips.length, rows.length],
  );

  const ring = useTvFocus({
    rows: ringRows,
    layout: 'columns',
    map: ringMap,
    enabled: true,
    initial,
    onActivate: activate,
    onBack: handleBack,
  });

  /**
   * The bar above the screen (run anime-tracker-ui-v3): `↑` hands the ring to the navigation — on
   * the back row, and (run anime-tracker-ui-v6, defeito 4) on the **first episode**, so the seam
   * `episódio → barra` is the home's own `↑` on the first line.
   *
   * Before this, the bar was only reachable through the back arrow: the stop map's first row had
   * nothing above it, so `↑` clamped on the back button; and the episode row had no `up` at all, so
   * a viewer standing on EP1 could not climb either. Now `↑` on EP1 hands the ring over, exactly
   * like `↑` on the back row; on any other episode the same key keeps walking the list (the map's
   * `up`), which is the negative half of the contract.
   *
   * The press is claimed in the capture phase, like the season's grammar, so `useTvFocus` never
   * reads it; a press made *inside* the bar is the bar's (the guard `isInRail` answers for both
   * navigations), and `↑` inside a row's corner is the corner's, so the hand-over only happens on
   * the screen's own ring.
   */
  const stage = useTvStage();

  /**
   * The ring comes back from the bar (operator's v8 defect 3): while the bar owned it this screen
   * painted **no** row, so the bar's `↓` finds no painted card to focus. The counter is the seam —
   * the render that restores the paint also bumps `gridToken`, and the effect after it gives the
   * browser's focus back to the row the ring kept.
   */
  const answeredGrid = useRef(0);
  useEffect(() => {
    if (stage.gridToken === answeredGrid.current) return;
    answeredGrid.current = stage.gridToken;
    if (stage.gridToken === 0 || stage.gridIntent !== 'rail') return;
    pageRef.current
      ?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
      ?.focus({ preventScroll: true });
  }, [pageRef, stage.gridIntent, stage.gridToken]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'ArrowUp') return;
      if (isInRail(event.target)) return;
      if (subfocusRef.current?.current() !== null) return;
      const at = ring.focused;
      if (at === null) return;
      const atBack = at.row === BACK_ROW;
      const atFirstEpisode = at.row === EPISODE_ROW && at.index === 0;
      if (!atBack && !atFirstEpisode) return;
      event.preventDefault();
      event.stopPropagation();
      stage.enterRail(0);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [ring.focused, stage, subfocusRef]);

  /**
   * Every press on a row's own control counts as the viewer taking the screen (T83 §3).
   * The ring follows the screen's "on deck" episode until the first interaction, because the first
   * paint's answer is not the answer of a moment later. A press on a control moves nothing, so it
   * used to leave that flag down — and the season read that follows a removal could carry the ring
   * to another episode 375 ms in (measured on the TV). Pressing is steering; `claim` says so.
   */
  const press = useCallback(
    (action: () => void) => (): void => {
      ring.claim();
      action();
    },
    [ring.claim],
  );

  /** One click, one action (T40 §1): the pointer picks the stop, then activates exactly it. */
  const focusCard = ring.focusOn;
  const focusByPointer = useCallback(
    (focus: TvFocus): void => {
      const current = ring.focused;
      if (current?.row !== focus.row || current?.index !== focus.index) {
        subfocusRef.current?.clear();
      }
      focusCard(focus.row, focus.index);
    },
    [focusCard, ring.focused, subfocusRef],
  );
  const activateByPointer = useCallback(
    (focus: TvFocus): void => {
      // A pointer is never "inside" a sub-control: it lands on the row, and on the row it activates
      // the row. The body click also leaves the corners, even when the row was already focused.
      subfocusRef.current?.clear();
      focusCard(focus.row, focus.index);
      activate(focus, 'pointer');
    },
    [activate, focusCard, subfocusRef],
  );

  /**
   * The banner is a control now (T40 §1), not decoration: clicking the art focuses and activates the
   * still it belongs to — the one the ring is on, or the episode the screen would open on when the
   * ring is standing on a chip.
   */
  const activateFromBanner = useCallback((): void => {
    const at = ring.focused;
    const index = at !== null && at.row === EPISODE_ROW ? at.index : initialEpisodeIndex(rows);
    if (rows[index] === undefined) return;
    activateByPointer({ row: EPISODE_ROW, index });
  }, [activateByPointer, ring.focused, rows]);

  /* --- inside the row's actions --------------------------------------------- */

  /** Any real move of the ring leaves the sub-controls: the states must never disagree on screen. */
  const ringRow = ring.focused?.row ?? -1;
  const ringKey = ring.focused === null ? null : (rows[ring.focused.index]?.key ?? null);
  /** The ring is on the removal stop, which is the row below the first line (T46 §1). */
  const removeStopFocused = ring.focused !== null && ring.focused.row === REMOVE_ROW;
  useEffect(() => {
    // T64: an OK on any other item disarms the trash too — the question never outlives the press.
    // (The corners themselves are cleared by `useRowSubfocus`, on the same two values.)
    disarmDelete();
  }, [disarmDelete, ringKey, ringRow]);

  /**
   * The corners of a row, and the remote's grammar inside them (`→`, `OK`, `←`, the cancellation's
   * question). One state machine, one place to clear it.
   */
  const subfocus = useRowSubfocus({
    rows,
    focused: ring.focused,
    removalKey,
    noticeKey,
    rowAt: (index: number) => rows[index],
    episodeRow: EPISODE_ROW,
    claim: ring.claim,
    onDownload: (row: TvEpisodeRow) =>
      row.card.kind === 'failed' ? retryRow(row) : void downloadOnly(row),
    onCancel: (row: TvEpisodeRow) => void cancelRow(row),
    onDelete: (row: TvEpisodeRow) => void deleteRow(row),
    onMonitor: (row: TvEpisodeRow) => void monitorRow(row),
    onInfo: (row: TvEpisodeRow) => openFailure(row.key),
    onPlay: (row: TvEpisodeRow) => activateRow(row),
  });
  subfocusRef.current = subfocus;

  const focusedChip = ring.focused?.row === CHIP_ROW ? (chips[ring.focused.index] ?? null) : null;

  useSeriesCentre(pageRef, ring.focused, rows.length);

  return {
    ring,
    subfocus,
    stopIndex,
    focusedChip,
    ringRow,
    ringKey,
    removeStopFocused,
    press,
    focusByPointer,
    activateByPointer,
    activateFromBanner,
  };
}

/**
 * Keeps the focused episode **centred** in the season's band (T40 §3).
 *
 * One pass, on every stop, aiming at the middle of what the viewer sees (`focusScrollDelta`); at the
 * first and last episode the centre becomes the scroller's limit. It measures what is really painted
 * (`getBoundingClientRect`, transform included), and it is synchronous on purpose: a
 * `requestAnimationFrame` never fires on a page the compositor is not driving (measured in headless
 * Chromium), and the ring's own pass is synchronous too.
 */
function useSeriesCentre(
  pageRef: RefObject<HTMLElement>,
  focused: TvFocus | null,
  rowCount: number,
): void {
  const centreFocused = useCallback((): void => {
    const list = pageRef.current?.querySelector<HTMLElement>(TV_SERIES_LIST_SELECTOR);
    // `[data-tv-card]` and not any `data-focused`: the row's actions keep their own visible focus
    // (`data-download-focused`/`data-cancel-focused`), and measuring one would scroll by 40px of
    // nothing.
    const card = list?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    if (list == null || card == null) return;
    const delta = focusScrollDelta(card.getBoundingClientRect(), list.getBoundingClientRect(), {
      viewportHeight: window.innerHeight,
      scrollTop: list.scrollTop,
      maxScroll: list.scrollHeight - list.clientHeight,
    });
    if (delta !== 0) list.scrollTop += delta;
  }, [pageRef]);

  useEffect(() => {
    if (focused === null) return;
    // Synchronous on purpose: the ring's own pass is, and this must land in the same commit.
    centreFocused();
    // Two moments the browser moves the list without the ring asking: the panel being re-laid out,
    // and the document coming back from the player.
    window.addEventListener('resize', centreFocused);
    window.addEventListener('pageshow', centreFocused);
    return () => {
      window.removeEventListener('resize', centreFocused);
      window.removeEventListener('pageshow', centreFocused);
    };
  }, [centreFocused, focused, rowCount]);
}
