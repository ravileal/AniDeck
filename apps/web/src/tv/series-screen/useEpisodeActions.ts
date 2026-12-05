import { useCallback, useRef } from 'react';
import type { RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { useWatchWait } from '../episode/useWatchWait';
import { allows } from '../episode/actions';
import { cancelDownload, watchEpisode } from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { patchEpisodeMonitored } from '../../api/series/episodes';
import type { PendingState } from './pending';
import { useOpenPlayer } from './useOpenPlayer';
import { watchFailureLine } from './watchFailure';
import { useStartWatch } from './useStartWatch';

export type { PendingState } from './pending';

/**
 * Everything the sofa can start for one episode: open the player, queue and wait, download without
 * leaving, cancel, retry (T38, T40 §5, T53, T67 T68, T81, T83 §1, T87). They are five writes that
 * differ in one thing each — whether the screen leaves, whether it re-reads the season, and what the
 * row paints — so they live here behind one `pending` state.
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
  /** The future episode's toggle: `PATCH …/episodes/:season/:number` with the opposite flag. */
  monitorRow: (row: TvEpisodeRow) => Promise<void>;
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
    onFailure: (key: string, message: string) =>
      setPending({ key, phase: 'error', action: 'watch', message }),
  });
  /** T87: a cancellation already on the wire takes no second DELETE from the same row. */
  const cancelInFlight = useRef<Set<string>>(new Set());
  /** The retry's own `POST …/watch` is one write per row: a second OK must not queue it again. */
  const retryInFlight = useRef<Set<string>>(new Set());
  /** The monitoring PATCH is one write per row: a double press must not flip it twice. */
  const monitorInFlight = useRef<Set<string>>(new Set());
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
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen** — the same `POST …/watch`,
   * minus the trip; the season is re-read before the wait clears (T53).
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      if (removingRef.current === row.key) return;
      // T68: the row is on its way out — the undo window takes no new write from it.
      if (noticeKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'download', message: 'Enfileirando…' });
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
   * `Cancelar` (T40 §5): the queue screen's action, from the sofa, behind the same `canCancel`
   * predicate the queue page uses — destructive, so it asks before it runs.
   */
  const cancelBlocked = useCallback(
    (row: TvEpisodeRow): boolean =>
      removingRef.current === row.key ||
      noticeKeyRef.current === row.key ||
      cancelInFlight.current.has(row.key),
    [noticeKeyRef, removingRef],
  );
  const cancelRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.cancelItemId === null || cancelBlocked(row)) return;
      cancelInFlight.current.add(row.key);
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'cancel', message: 'Cancelando…' });
      try {
        await cancelDownload(row.cancelItemId);
        if (!alive.current) return;
        setPending(null);
        subfocusRef.current?.answerCancel();
        setFlash('Download cancelado');
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          action: 'cancel',
          message: `não foi possível cancelar: ${toApiError(reason).message}`,
        });
      } finally {
        cancelInFlight.current.delete(row.key);
      }
    },
    [
      alive,
      cancelBlocked,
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
  /** `Tentar de novo`: a failed download refaz o `POST …/watch`; um arquivo recusado só relê. */
  const retryRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingRef.current === row.key) return;
      // B1: retry queues the episode again without leaving the screen; it is not the play path.
      if (row.card.kind === 'failed' && row.card.retryable === true) {
        // One retry per row on the wire: the big circle is a button, and two quick OKs must not
        // enqueue the same episode twice.
        if (retryInFlight.current.has(row.key)) return;
        retryInFlight.current.add(row.key);
        void downloadOnly(row).finally(() => retryInFlight.current.delete(row.key));
        return;
      }
      setPending(null);
      invalidate(row.episodeId);
    },
    [downloadOnly, invalidate, removingRef, setPending],
  );
  /** The OK of a row (T83 §1, T87): play through the answer it has, else ask the api for it. */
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

  /**
   * The future episode's monitoring toggle: one `PATCH …/episodes/:season/:number` with the flag the
   * card is not showing. The state of the write lives on the corner (`pending.action === 'monitor'`)
   * and the season is re-read on success, so the icon flips from what the api really stores.
   */
  const monitorRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null || row.card.kind !== 'upcoming') return;
      if (removingRef.current === row.key || noticeKeyRef.current === row.key) return;
      if (monitorInFlight.current.has(row.key)) return;
      const monitored = row.card.monitored !== true;
      monitorInFlight.current.add(row.key);
      setPending({
        key: row.key,
        phase: 'queuing',
        action: 'monitor',
        message: monitored ? 'Monitorando…' : 'Parando de monitorar…',
      });
      try {
        await patchEpisodeMonitored(seriesId, row.season, row.number, monitored);
        if (!alive.current) return;
        setPending(null);
        invalidate(row.episodeId);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          action: 'monitor',
          message: `não foi possível ${monitored ? 'monitorar' : 'parar de monitorar'}: ${toApiError(reason).message}`,
        });
      } finally {
        monitorInFlight.current.delete(row.key);
      }
    },
    [alive, invalidate, reload, removingRef, seriesId, setPending, noticeKeyRef],
  );

  return {
    openPlayer,
    startWatch,
    downloadOnly,
    cancelRow,
    retryRow,
    activateRow,
    monitorRow,
    stopPolling,
  };
}
