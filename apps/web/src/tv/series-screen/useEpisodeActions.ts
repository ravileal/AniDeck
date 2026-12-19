import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import { awaitEpisodeAction } from '../../api/series';
import type { PlaybackDTO } from '../../api/types';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { TvEpisodeRow } from '../episode/row';
import { useWatchWait } from '../episode/useWatchWait';
import { allows } from '../episode/actions';
import {
  cancelDownload,
  cancelDownloadEpisode,
  deleteEpisodeFile,
  watchEpisode,
} from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { patchEpisodeMonitored } from '../../api/series/episodes';
import type { ActionContext } from '../episode/episode-card/service/actionContract';
import { runAction } from '../episode/episode-card/service/actionRunner';
import { buildEpisodeIntentRegistry } from '../episode/episode-card/service/intentRegistry';
import type {
  EpisodeIntentRegistry,
  SystemActionDeps,
} from '../episode/episode-card/service/intentRegistry';
import type { PendingState } from './pending';
import { useOpenPlayer } from './useOpenPlayer';
import { watchFailureLine } from './watchFailure';
import { useStartWatch } from './useStartWatch';

export type { PendingState } from './pending';

/** The one registry the TV writes dispatch through; card-only intents stay inert here (spec 03/4). */
function registryFor(overrides: Partial<SystemActionDeps>): EpisodeIntentRegistry {
  const inert = async (): Promise<void> => undefined;
  return buildEpisodeIntentRegistry({
    // The play intent is reached through `useStartWatch`, never through this registry.
    performWatch: inert,
    requestDownloadStart: inert,
    requestDownloadCancel: inert,
    deleteDownloadedFile: inert,
    removeDownloadedRecord: inert,
    restoreRemovedItem: inert,
    setMonitoring: inert,
    syncList: inert,
    openReasonDialog: inert,
    ...overrides,
  });
}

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
  /** Spec 58: re-verifies playback (fresh `/playback` probe + season verdict refresh). */
  reverify: (episodeId: number | null) => Promise<void>;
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
    reverify,
    reload,
    refreshDetail,
    playbackOf,
    setFlash,
    setPending,
  } = options;

  // The wait owns the stream; this screen only names the episode and how to report a failure.
  const wait = useWatchWait({
    seriesId,
    alive,
    // The wait's own sentence is the reason: keep it as the title and give the row a `detail` too.
    onFailure: (key: string, message: string) =>
      setPending({ key, phase: 'error', action: 'watch', message, detail: message }),
  });
  /** T87: a cancellation already on the wire takes no second DELETE from the same row. */
  const cancelInFlight = useRef<Set<string>>(new Set());
  /** The retry's own `POST …/watch` is one write per row: a second OK must not queue it again. */
  const retryInFlight = useRef<Set<string>>(new Set());
  /** The monitoring PATCH is one write per row: a double press must not flip it twice. */
  const monitorInFlight = useRef<Set<string>>(new Set());
  // A1/A5: cancel bumps this token; stale play/download continuations are checked against it.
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
  /** Spec 35: every continuation after an await re-checks the row is still this call's to finish. */
  const stillOwns = useCallback(
    (key: string, token: number): boolean =>
      alive.current === true && !cancelOwns(key) && tokenIs(key, token),
    [alive, cancelOwns, tokenIs],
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

  // One real signal for every write; unmount aborts the run instead of leaking four controllers.
  // The controller is created **by the effect**, not by the ref alone: StrictMode runs the effect,
  // its cleanup and the effect again on mount, and a controller created once would stay aborted for
  // the life of the screen — every `POST …/watch` of a dev build became a silent no-op (run
  // anime-tracker-ui-v4, measured: OK on a failed row wrote nothing).
  const actionAbort = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    actionAbort.current = controller;
    return () => controller.abort();
  }, []);
  const context = useCallback((): ActionContext => ({ signal: actionAbort.current.signal }), []);

  // `Baixar`: the same POST, without the trip; the season is re-read before the wait clears.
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
      const deps = {
        requestDownloadStart: async () => {
          await watchEpisode(seriesId, row.season, row.number);
        },
        // The read that paints the queue row is the awaited `refreshDetail` below, not a fire-and-
        // forget reload: the start line has to outlive the write and end on that answer.
        syncList: async () => {
          invalidate(row.episodeId);
        },
      };
      const action = registryFor(deps).download;
      try {
        const result = await runAction(action, context(), deps);
        if (!stillOwns(row.key, token)) return;
        if (result.status === 'error') throw result.error;
        /*
         * Spec 35: the `202` accepts the write, but the queue row is created behind it. The start
         * line stays up until the read that paints that row has landed — clearing on the `202` is
         * exactly what left the card on "pronto para baixar" while the download was on its way.
         */
        await refreshDetail();
        if (!stillOwns(row.key, token)) return;
        setPending(null);
      } catch (reason: unknown) {
        if (!stillOwns(row.key, token)) return;
        setPending(watchFailureLine(row.key, reason));
      }
    },
    [
      context,
      invalidate,
      refreshDetail,
      removingRef,
      seriesId,
      setPending,
      stillOwns,
      stopPolling,
      noticeKeyRef,
    ],
  );

  // `Cancelar`: destructive, so it asks first and waits for the season read to settle.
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
      // A1/A5: invalidate any in-flight watch/download continuation before stopping it.
      bumpToken(row.key);
      subfocusRef.current?.answerCancel();
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'cancel', message: 'Cancelando…' });

      const deps = {
        requestDownloadCancel: async () => {
          try {
            // Spec 51: a covering item with more than one episode loses only this episode;
            // a single-episode item keeps the whole-item cancel it always had.
            const covering = series?.episodes.find(
              (episode) => episode.season === row.season && episode.number === row.number,
            );
            if ((covering?.pack?.total ?? 0) > 1) {
              await cancelDownloadEpisode(row.cancelItemId as string, row.number);
            } else {
              await cancelDownload(row.cancelItemId as string);
            }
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
      };
      const action = registryFor(deps)['cancel-download'];

      try {
        const result = await runAction(action, context(), deps);
        if (!alive.current) return;
        if (result.status === 'error') throw result.error;
        // Keep the row blocked until the season read proves the cancel settled.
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
      context,
      invalidate,
      playbackOf,
      refreshDetail,
      reload,
      series,
      seriesId,
      setFlash,
      setPending,
      stopPolling,
      subfocusRef,
    ],
  );

  /**
   * `Tentar de novo`: a failed download refaz o `POST …/watch`; a file whose readiness is neutral or
   * was refused re-verifies playback (spec 58: fresh `/playback` probe + season verdict refresh,
   * clearing the cached answer keyed by the old verdict). The wait is visible while it runs.
   */
  const retryRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingRef.current === row.key) return;
      if (retryInFlight.current.has(row.key)) return;
      if (row.card.kind === 'failed' && row.card.retryable === true) {
        retryInFlight.current.add(row.key);
        const deps = {
          performWatch: async () => {
            await downloadOnly(row);
          },
        };
        const action = registryFor(deps).retry;
        void runAction(action, context(), deps).finally(() => {
          retryInFlight.current.delete(row.key);
        });
        return;
      }
      retryInFlight.current.add(row.key);
      setPending({
        key: row.key,
        phase: 'waiting',
        action: 'watch',
        message: 'Verificando o player…',
      });
      void reverify(row.episodeId)
        .catch(() => undefined)
        .finally(() => {
          retryInFlight.current.delete(row.key);
          if (alive.current === true) setPending(null);
        });
    },
    [alive, context, downloadOnly, removingRef, reverify, setPending],
  );
  /** The OK of a row (T83 §1, T87, spec 58): play only when ready; retry a neutral/refused file. */
  const activateRow = useCallback(
    (row: TvEpisodeRow): void => {
      if (cancelOwns(row.key)) return;
      if (allows(row.card, 'retry') && !allows(row.card, 'play')) {
        retryRow(row);
        return;
      }
      if (allows(row.card, 'play') && row.answer !== null) {
        openPlayer(row);
        return;
      }
      void startWatch(row);
    },
    [cancelOwns, openPlayer, retryRow, startWatch],
  );

  // The future episode's toggle: one PATCH, the row's corner shows the write, the season re-reads.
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
      const deps = {
        setMonitoring: async (on: boolean) => {
          await patchEpisodeMonitored(seriesId, row.season, row.number, on);
        },
        syncList: async () => {
          invalidate(row.episodeId);
          reload();
        },
      };
      const registry = registryFor(deps);
      const action = monitored ? registry.monitor : registry.unmonitor;
      try {
        const result = await runAction(action, context(), deps);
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
    [alive, context, invalidate, reload, removingRef, seriesId, setPending, noticeKeyRef],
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
