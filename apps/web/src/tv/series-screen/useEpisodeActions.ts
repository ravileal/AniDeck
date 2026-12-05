import { useCallback } from 'react';
import type { RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { useWatchWait } from '../episode/useWatchWait';
import { allows } from '../episode/actions';
import { cancelDownload, watchEpisode } from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import type { PendingState } from './pending';
import { useOpenPlayer } from './useOpenPlayer';
import { watchFailureLine } from './watchFailure';
import { useStartWatch } from './useStartWatch';

export type { PendingState } from './pending';

/**
 * Everything the sofa can start for one episode: open the player, queue and wait, download without
 * leaving, cancel, retry (T38, T40 §5, T53, T67 T68, T81, T83 §1).
 *
 * These are five writes that look alike and differ in one thing each — whether the screen leaves,
 * whether it re-reads the season, and what it prints on the row that asked. They used to be inline
 * in the screen's render, next to the ring and the removal; here they are one hook with one
 * `pending` state, and the ring only says *which* row was pressed. The two heavy halves have their
 * own modules (`useOpenPlayer`, `useStartWatch`); what stays here is the wait's lifetime and the
 * three writes that never leave the screen.
 */

/** What the actions need from the screen: the series, the season's data and the write guards. */
export interface EpisodeActionOptions {
  seriesId: number;
  /** `true` while the screen is mounted; a continuation after unmount navigates and writes nothing. */
  alive: RefObject<boolean>;
  navigate: NavigateFunction;
  /** The season, for the player's title line. */
  series: TvSeriesDetail | null;
  /** The row's own control the removal has to enter, when it runs from the card. */
  subfocusRef: RefObject<RowSubfocus | null>;
  /** The row the removal owns (T67): an OK there is ignored, never a download of a dying file. */
  removingRef: RefObject<string | null>;
  /** The row whose undo window is open (T68): it takes no new write. */
  noticeKeyRef: RefObject<string | null>;
  /** Forgets one episode's answer, because the write just changed it. */
  invalidate: (episodeId: number | null) => void;
  /** Re-reads the season: the row then paints the download that really exists. */
  reload: () => void;
  /** What the screen just did, in the accent tone. */
  setFlash: (value: string | null) => void;
  /** The row's own line: shared with the removal, which fails in the same place. */
  setPending: (state: PendingState | null) => void;
}

/** The actions, and the one wait they share. */
export interface EpisodeActions {
  /** Opens the player on this app's route (T38), after remembering the row for the return. */
  openPlayer: (row: TvEpisodeRow) => void;
  /** `POST …/watch` and wait for the player to open it, or the sentence why it will not. */
  startWatch: (row: TvEpisodeRow) => Promise<void>;
  /** `Baixar` (S2, pedido 6): queue the episode and stay on the screen. */
  downloadOnly: (row: TvEpisodeRow) => Promise<void>;
  /** `Cancelar` (T40 §5): the queue screen's action, from the sofa. */
  cancelRow: (row: TvEpisodeRow) => Promise<void>;
  /** `Tentar de novo` on a file the player refused: forget the answer and read it again. */
  retryRow: (row: TvEpisodeRow) => void;
  /** The OK of a row (T83 §1): play through the answer it has, else ask the api for it. */
  activateRow: (row: TvEpisodeRow) => void;
  /** Ends the wait: every path that leaves the row does it first. */
  stopPolling: () => void;
}

export function useEpisodeActions(options: EpisodeActionOptions): EpisodeActions {
  const {
    seriesId,
    alive,
    navigate,
    series,
    subfocusRef,
    removingRef,
    noticeKeyRef,
    invalidate,
    reload,
    setFlash,
    setPending,
  } = options;

  /**
   * "Assistir enquanto baixa", from the sofa: the wait lives in its own hook (`useWatchWait.ts`),
   * so the screen only says which episode and what to do when the player can finally open it.
   */
  const wait = useWatchWait({
    seriesId,
    alive,
    onFailure: (key: string, message: string) => setPending({ key, phase: 'error', message }),
  });
  const { stop: stopPolling, begin: beginWait } = wait;

  const openPlayer = useOpenPlayer({ seriesId, navigate, series, stopPolling, setPending });
  const startWatch = useStartWatch({
    seriesId,
    alive,
    stopPolling,
    beginWait,
    setPending,
    openPlayer,
    removingRef,
  });

  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen**.
   *
   * Same `POST …/watch` the OK key uses, minus the trip. T53: the answer is a queue row, so the
   * season is re-read before the spinner clears — the row then shows the download that really
   * exists instead of looking like nothing happened.
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      if (removingRef.current === row.key) return;
      // T68: the row is on its way out — the undo window takes no new write from it.
      if (noticeKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Enfileirando…' });
      try {
        await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        setPending(null);
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending(watchFailureLine(row.key, reason));
      }
    },
    [alive, invalidate, reload, removingRef, seriesId, setPending, stopPolling, noticeKeyRef],
  );

  /**
   * `Cancelar` (T40 §5): the queue screen's action, from the sofa. Same route and same predicate
   * (`canCancel`) as the queue page, so the screen never offers a cancel the api would refuse — it
   * is destructive, which is why the action asks the viewer to confirm before it runs.
   */
  const cancelRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.cancelItemId === null) return;
      if (removingRef.current === row.key) return;
      if (noticeKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Cancelando…' });
      try {
        await cancelDownload(row.cancelItemId);
        if (!alive.current) return;
        setPending(null);
        // T81: the question is answered, so it is dropped — but the sub-focus is **not** cleared
        // here. `Cancelar` is still painted until the read lands, and when `Baixar` takes its place
        // the layout effect moves the focus into the new control; clearing it here is exactly what
        // used to leave the returned `Baixar` unreachable from the remote.
        subfocusRef.current?.answerCancel();
        setFlash('Download cancelado');
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível cancelar: ${toApiError(reason).message}`,
        });
      }
    },
    [
      alive,
      invalidate,
      reload,
      removingRef,
      setFlash,
      setPending,
      stopPolling,
      subfocusRef,
      noticeKeyRef,
    ],
  );

  /**
   * `Tentar de novo` on a file the player refused: the answer is the only thing that can change, so
   * the row forgets it and reads it again (onda 3's per-entry invalidation, in its smallest use).
   */
  const retryRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingRef.current === row.key) return;
      setPending(null);
      invalidate(row.episodeId);
    },
    [invalidate, removingRef, setPending],
  );

  /**
   * The OK of a row (T83 §1): a file the player has not answered for **grants** `play` — the absence
   * of an answer is not a refusal — and there is no URL to open yet. The press then asks the api for
   * the episode (`POST …/watch`, the same request `Baixar` makes) instead of doing nothing at all.
   */
  const activateRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (allows(row.card, 'play') && row.answer !== null) {
        openPlayer(row);
        return;
      }
      void startWatch(row);
    },
    [openPlayer, startWatch],
  );

  return { openPlayer, startWatch, downloadOnly, cancelRow, retryRow, activateRow, stopPolling };
}
