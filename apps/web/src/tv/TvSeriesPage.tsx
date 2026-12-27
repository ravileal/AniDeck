import { useCallback, useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useEpisodeData } from './episode/useEpisodeData';
import type { RowSubfocus } from './episode/useRowSubfocus';
import { SeriesView } from './series-screen/SeriesView';
import { useEpisodeActions } from './series-screen/useEpisodeActions';
import { usePendingState } from './series-screen/pending';
import { useSeasonRefresh } from './series-screen/useSeasonRefresh';
import { useSeriesRemoval } from './series-screen/useSeriesRemoval';
import { useSeriesScreen } from './series-screen/useSeriesScreen';
import { useSeriesSituation } from './series-screen/useSeriesSituation';
import { useTvRefreshHandler } from './pullToRefresh';
import { useTvPageHistory } from './tvPageHistory';
import './tvSeries.css';

/**
 * `/tv/series/:id` — one series on the television, laid out like a media server (T37 F5, S4).
 *
 * This file is the screen's **orchestration**: it reads the season, wires the four hooks that own
 * the screen's state (the situation, the episode actions, the removal, the ring) and hands them to
 * `SeriesView`, which paints them. Everything a row *decides* lives in `apps/web/src/tv/episode/` —
 * the union (`state.ts`), the action table (`actions.ts`), the data (`useEpisodeData.ts`) and the
 * card (`EpisodeCard.tsx`) — and everything this screen adds lives in `series-screen/`, one concern
 * per module. `docs/plans/episode-item-refactor.md` has the measured history; the four rules that
 * survive it are:
 *
 * 1. **The list opens where the viewer stopped** (`initialEpisodeIndex`, from the api's `progress`).
 * 2. **`watched` is the api's word.** The screen only re-reads the season when it comes back into
 *    view (`pageshow`), which is how the number is fresh after a whole-page trip to the player.
 * 3. **An episode with nothing to play still opens the player** — `POST …/watch`, a spinner on the
 *    row, and a wait driven by the queue's own SSE with a 2 min budget while the torrent finds peers.
 * 4. **The player is a route of this app** (`/tv/play`), never a modal: remote keys do not cross an
 *    iframe.
 *
 * The removal (T44/T54/T64/T67/T70/T74) is the screen's one long-running state: the DELETE, the
 * proof (`confirmEpisodeRemoval`), the read that paints the answer (`awaitEpisodeAction`) and the
 * undo window all wear the same key — `useSeriesRemoval` owns it.
 */
export function TvSeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const seriesId = Number(id);
  const navigate = useNavigate();
  const history = useTvPageHistory();

  /**
   * The screen's one way out (S2, pedido 2): the round button, Escape and the webOS back key all
   * leave the screen. S57: they unwind the session's visit stack — the page actually visited
   * before this one (shelf, season, preview…), not a fixed destination.
   *
   * Not `history.back()`: the library is a *route* of this app, and a viewer who arrived from a
   * deep link (or from the player) has no browser entry that leads there. The stack's fallback
   * keeps that promise: with only this page recorded, the shelf is still the way out.
   */
  const leaveToLibrary = useCallback((): void => {
    navigate(history.popReturn('/'));
  }, [history, navigate]);

  /**
   * The season and every answer: one hook, one truth (onda 3). `episodes` is already in display
   * order; `playbackOf` refuses an answer whose identity the episode has left (the end of the
   * `playable` ghost).
   */
  const data = useEpisodeData(seriesId);
  const {
    series,
    episodes,
    reload,
    refresh: refreshDetail,
    playbackOf,
    invalidate,
    reverify,
  } = data;

  const refreshScreen = useCallback(async (): Promise<void> => {
    await refreshDetail();
  }, [refreshDetail]);
  useTvRefreshHandler(refreshScreen);

  /** A whole-page trip to the player and back is a fresh document: `pageshow` re-reads it. */
  useSeasonRefresh(reload);

  /** The chips' one truth, and the screen's two messages (`notice`, `flash`). */
  const situation = useSeriesSituation(seriesId, series);

  /**
   * The screen is alive while it is mounted. The flag is set on **every** mount, not only on the
   * first: React (StrictMode, and any re-mount of the same document) runs the cleanup once without
   * unmounting the screen for good, and a flag left `false` by that pass quietly turned every async
   * continuation of this screen into a no-op.
   */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** The row's own line, written by the wait and by the removal's failure. */
  const { pending, setPending } = usePendingState();
  /** The removal key and the undo key, read by callbacks that outlive the render that made them. */
  const removingRef = useRef<string | null>(null);
  const noticeKeyRef = useRef<string | null>(null);
  /** The corner the trash must enter: written by the ring, read by the removal. */
  const subfocusRef = useRef<RowSubfocus | null>(null);
  /** The section that scrolls: the season's band, measured to centre the focused still. */
  const pageRef = useRef<HTMLElement>(null);

  /** Play, wait, download, cancel, retry: the five writes the remote can start for one episode. */
  const actions = useEpisodeActions({
    seriesId,
    alive,
    navigate,
    series,
    subfocusRef,
    removingRef,
    noticeKeyRef,
    invalidate,
    reverify,
    reload,
    refreshDetail,
    playbackOf,
    setPending,
    setFlash: situation.setFlash,
  });

  /** The removal: the armed trash, the write, the proof, the read and the notice (T70/T85). */
  const removal = useSeriesRemoval({
    seriesId,
    alive,
    navigate,
    reload,
    refreshDetail,
    invalidate,
    playbackOf,
    stopPolling: actions.stopPolling,
    setPending,
    setNotice: situation.setNotice,
    clearMessages: situation.clearMessages,
    subfocusRef,
    removingRef,
    noticeKeyRef,
  });

  /** The rows, the chips, the ring and the left column's words: the paint, never a write. */
  const state = useSeriesScreen({
    seriesId,
    series,
    episodes,
    playbackOf,
    loading: data.loading,
    error: data.error,
    answered: data.answered,
    reload,
    situation,
    actions,
    removal,
    subfocusRef,
    pageRef,
    pending,
    leaveToLibrary,
  });

  return (
    <SeriesView
      pageRef={pageRef}
      state={state}
      series={series}
      removal={removal}
      actions={actions}
      situation={situation}
      status={{
        error: data.error === null ? null : data.error.message,
        loading: data.loading && series === null,
      }}
      pending={pending}
      removingSeries={removal.removingSeries}
      leaveToLibrary={leaveToLibrary}
    />
  );
}

/** Re-exported for the screen's callers and its tests (the row is derived, never re-decided). */
export { episodeRow } from './episode/row';
export type { TvEpisodeRow, EpisodeControl } from './episode/row';

/**
 * The screen's vocabulary, re-exported where its callers and its tests already import it: the chips,
 * the stop graph the remote walks, and the two timings the removal shares with the toast. The
 * definitions live in `tvSeriesScreen.ts` since T83 §6 — this file is the orchestration.
 */
export {
  BACK_ROW,
  CHIP_ROW,
  EPISODE_ROW,
  REMOVE_ROW,
  REMOVAL_ANIMATION_MS,
  removalNotice,
  seriesChips,
  tvSeriesStopMap,
} from './tvSeriesScreen';
export type { TvChip } from './tvSeriesScreen';
/** The armed window is the shared one (T64): `DELETE_ARM_MS` in `components/undo`. */
export { DELETE_ARM_MS } from '../components/undo';
