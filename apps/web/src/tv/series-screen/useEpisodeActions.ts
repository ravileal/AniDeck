import { useCallback, useRef } from 'react';
import type { RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import { awaitEpisodeAction } from '../../api/series';
import type { PlaybackDTO } from '../../api/types';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { useWatchWait } from '../episode/useWatchWait';
import { allows } from '../episode/actions';
import { cancelDownload, deleteEpisodeFile, watchEpisode } from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { patchEpisodeMonitored } from '../../api/series/episodes';
import { runAction } from '../episode/episode-card/service/actionRunner';
import {
  createCancelDownloadAction,
  createDownloadAction,
  createMonitorAction,
  createRetryAction,
  createUnmonitorAction,
} from '../episode/episode-card/service/intentFactories';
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
  /** The same read, answered: the answer a cancel waits for before it unblocks. */
  refreshDetail: () => Promise<TvSeriesDetail | null>;
  /** The answer the screen holds for one episode, identity included. */
  playbackOf: (episode: TvSeriesDetail['episodes'][number]) => PlaybackDTO | null;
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
    refreshDetail,
    playbackOf,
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
  /**
   * A1/A5: cancel owns the row. Any play/download continuation started before cancel must not
   * reopen the player, clear the cancel pending, or overwrite the row after cancel begins.
   * Bumped when cancel starts; checked after every awaited play/download step.
   */
  const actionToken = useRef<Map<string, number>>(new Map());
  const bumpToken = useCallback((key: string): number => {
    const next = (actionToken.current.get(key) ?? 0) + 1;
    actionToken.current.set(key, next);
    return next;
  }, []);
  const tokenIs = useCallback(
    (key: string, token: number): boolean => (actionToken.current.get(key) ?? 0) === token,
    [],
  );
  const cancelOwns = useCallback(
    (key: string): boolean => {
      const sub = subfocusRef.current as { isConfirming?: (k: string) => boolean } | null;
      const confirming = typeof sub?.isConfirming === 'function' ? sub.isConfirming(key) : false;
      return cancelInFlight.current.has(key) || confirming;
    },
    [subfocusRef],
  );
  const { stop: stopPolling, begin: beginWait } = wait;

  const rawOpenPlayer = useOpenPlayer({ seriesId, navigate, series, stopPolling, setPending });
  // A1/A5: a stale play continuation must not open the player after cancel took the row.
  const openPlayer = useCallback(
    (row: TvEpisodeRow): void => {
      if (cancelOwns(row.key)) return;
      rawOpenPlayer(row);
    },
    [cancelOwns, rawOpenPlayer],
  );
  const startWatch = useStartWatch({
    seriesId,
    alive,
    stopPolling,
    beginWait,
    setPending,
    openPlayer,
    removingRef,
    blocked: cancelOwns,
    captureToken: (key) => actionToken.current.get(key) ?? 0,
    tokenIs,
  });

  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen** — the same `POST …/watch`,
   * minus the trip; the season is re-read before the wait clears (T53).
  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen** — the same `POST …/watch`,
   * minus the trip; the season is re-read before the wait clears (T53).
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (
        row.episodeId === null ||
        removingRef.current === row.key ||
        noticeKeyRef.current === row.key
      )
        return;
      if (cancelOwns(row.key)) return;
      const token = actionToken.current.get(row.key) ?? 0;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'download', message: 'Enfileirando…' });
      const action = createDownloadAction({
        requestDownloadStart: async () => {
          await watchEpisode(seriesId, row.season, row.number);
        },
        syncList: async () => {
          invalidate(row.episodeId);
          reload();
        },
      });
      try {
        const result = await runAction(
          action,
          { signal: new AbortController().signal },
          undefined as never,
        );
        if (!alive.current || cancelOwns(row.key) || !tokenIs(row.key, token)) return;
        if (result.status === 'error') throw result.error;
        setPending(null);
      } catch (reason: unknown) {
        if (!alive.current || cancelOwns(row.key) || !tokenIs(row.key, token)) return;
        setPending(watchFailureLine(row.key, reason));
      }
    },
    [
      alive,
      cancelOwns,
      invalidate,
      reload,
      removingRef,
      seriesId,
      setPending,
      stopPolling,
      tokenIs,
      noticeKeyRef,
    ],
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
      const cancelItemId = row.cancelItemId;
      cancelInFlight.current.add(row.key);
      // A1/A5: invalidate any in-flight watch/download continuation before stopping it.
      bumpToken(row.key);
      subfocusRef.current?.answerCancel();
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'cancel', message: 'Cancelando…' });

      const action = createCancelDownloadAction({
        requestDownloadCancel: async () => {
          try {
            await cancelDownload(cancelItemId);
          } catch (reason: unknown) {
            const apiError = toApiError(reason);
            const lostRace =
              (apiError.code === 'not_cancellable' || apiError.code === 'wrong_state') &&
              row.episodeId !== null;
            if (!lostRace) throw new Error(`não foi possível cancelar: ${apiError.message}`);
            try {
              await deleteEpisodeFile(seriesId, row.season, row.number);
            } catch (deleteReason: unknown) {
              throw new Error(
                `não foi possível remover o arquivo: ${toApiError(deleteReason).message}`,
              );
            }
          }
        },
        syncList: async () => {
          invalidate(row.episodeId);
          reload();
        },
      });

      try {
        const result = await runAction(
          action,
          { signal: new AbortController().signal },
          undefined as never,
        );
        if (!alive.current) return;
        if (result.status === 'error') throw result.error;
        // Keep the row blocked until the season read proves the cancel settled,
        // the same way removal waits before it releases the row.
        let settlement = await awaitEpisodeAction(refreshDetail, {
          season: row.season,
          number: row.number,
          playbackFor: (episode) => playbackOf(episode),
        });
        if (!alive.current) return;
        if (settlement.action === null && row.episodeId !== null) {
          // Cancel won but the file landed in the race: remove it and re-read.
          try {
            await deleteEpisodeFile(seriesId, row.season, row.number);
          } catch {
            // Fall through to reload: the next read will show the real state.
          }
          invalidate(row.episodeId);
          settlement = await awaitEpisodeAction(refreshDetail, {
            season: row.season,
            number: row.number,
            playbackFor: (episode) => playbackOf(episode),
          });
          if (!alive.current) return;
        }
        if (settlement.action === null) {
          setPending(null);
          reload();
          return;
        }
        setPending(null);
        setFlash('Download cancelado');
      } catch (reason: unknown) {
        if (!alive.current) return;
        const message =
          reason instanceof Error
            ? reason.message
            : `não foi possível cancelar: ${toApiError(reason).message}`;
        setPending({ key: row.key, phase: 'error', action: 'cancel', message });
      } finally {
        cancelInFlight.current.delete(row.key);
      }
    },
    [
      alive,
      bumpToken,
      cancelBlocked,
      invalidate,
      playbackOf,
      refreshDetail,
      reload,
      seriesId,
      setFlash,
      setPending,
      stopPolling,
      subfocusRef,
    ],
  );

  /** `Tentar de novo`: a failed download refaz o `POST …/watch`; um arquivo recusado só relê. */
  const retryRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingRef.current === row.key) return;
      if (row.card.kind === 'failed' && row.card.retryable === true) {
        if (retryInFlight.current.has(row.key)) return;
        retryInFlight.current.add(row.key);
        const action = createRetryAction({
          performWatch: async () => {
            await downloadOnly(row);
          },
        });
        void runAction(
          action,
          { signal: new AbortController().signal },
          undefined as never,
        ).finally(() => {
          retryInFlight.current.delete(row.key);
        });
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
      if (cancelOwns(row.key)) return;
      if (allows(row.card, 'play') && row.answer !== null) {
        openPlayer(row);
        return;
      }
      void startWatch(row);
    },
    [cancelOwns, openPlayer, startWatch],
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
      const systemDeps = {
        setMonitoring: async (on: boolean) => {
          await patchEpisodeMonitored(seriesId, row.season, row.number, on);
        },
        syncList: async () => {
          invalidate(row.episodeId);
          reload();
        },
      };
      const action = monitored
        ? createMonitorAction(systemDeps)
        : createUnmonitorAction(systemDeps);
      try {
        const result = await runAction(
          action,
          { signal: new AbortController().signal },
          undefined as never,
        );
        if (!alive.current) return;
        if (result.status === 'error') throw result.error;
        setPending(null);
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
