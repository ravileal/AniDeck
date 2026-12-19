import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { PlaybackDTO, TorrentProgressDTO } from '../../api/types';
import { indexProgress, openQueueStream } from '../../api/queueStream';
import {
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_STALL_MESSAGE,
  isPlaybackReadyForWatch,
  watchFailureReason,
  watchPollVerdict,
  watchProgressSample,
  watchProgressSignature,
} from '../focus/series/watch';
import type { TvDownloadSnapshot } from '../tvSeriesApi';
import { fetchDownloadSnapshot, fetchEpisodePlayback } from '../tvSeriesApi';
import { downloadSnapshotFromQueue } from '../watchReadiness';
import type { QueueSnapshotRow } from '../watchReadiness';

/**
 * "Assistir enquanto baixa": the wait for an episode the player does not serve yet (T38.1, T71).
 *
 * The screen used to carry this inline, in the middle of a 1 683-line component: five refs, a
 * budget, a fallback poll and the relay's own vocabulary. It is one concern — *wait until this
 * episode can be opened* — so it lives in one place, and the screen only says which episode and
 * what to do when it becomes playable.
 *
 * Three things arrive, and only one of them is a request: one initial `GET …/download` (a row that
 * is already terminal must not spin until the socket is up), the pushes (translated by
 * `downloadSnapshotFromQueue` and handed to `watchPollVerdict`), and the clock. The clock is **not**
 * a total budget: it is 2 min of silence. Every observation that proves movement — the row changing
 * phase, or the client's sample advancing its percent/bytes — restarts it, so a download that keeps
 * moving is waited on for as long as it takes. While the relay reports the hub as not live the wait
 * falls back to `fetchDownloadSnapshot` on `WATCH_FALLBACK_POLL_MS` — slow, so it is a safety net.
 */

/** The episode being waited for: the queue is asked by season and number, the player by id. */
export interface WatchTarget {
  /** The episode's row key, so a failure can be reported against the row that asked. */
  key: string;
  episodeId: number;
  season: number;
  number: number;
}

export interface UseWatchWaitOptions {
  seriesId: number;
  /**
   * `true` while the screen is mounted. A continuation that lands after unmount must not navigate,
   * must not write state — and a flag left `false` by a StrictMode cleanup is the bug this ref
   * exists for, so the screen owns it and sets it on every mount.
   */
  alive: RefObject<boolean>;
  /** The wait ended in failure: the row that asked, and the sentence to print under it. */
  onFailure: (key: string, message: string) => void;
}

export interface WatchWait {
  /** Starts the wait for one episode; `onPlayable` runs once the player can open it. */
  begin: (target: WatchTarget, onPlayable: (playback: PlaybackDTO) => void) => void;
  /**
   * Ends the wait: the subscription, both timers and the pending row. Idempotent on purpose — the
   * caller's own paths (opening the player, a terminal verdict, unmount) all call it.
   */
  stop: () => void;
}

export function useWatchWait({ seriesId, alive, onFailure }: UseWatchWaitOptions): WatchWait {
  /** The silence clock: one timer, re-armed by every progress, and it never fetches. */
  const budgetTimer = useRef<number | null>(null);
  /** The fallback poll's single timer — armed only while the stream is not live. */
  const fallbackTimer = useRef<number | null>(null);
  /** `openQueueStream`'s idempotent close; `null` while nothing is being waited on. */
  const closeStream = useRef<(() => void) | null>(null);
  /** Whether the relay's last word was `hub: live`; the fallback's only switch. */
  const streamLive = useRef(false);
  /** The wait in flight, as a token: a second wait replaces the first instead of joining it. */
  const current = useRef<object | null>(null);
  /** The latest `event: queue` rows — the other half of the join against a progress sample. */
  const rows = useRef<readonly QueueSnapshotRow[]>([]);
  /** The latest `download.progress` torrents, keyed by lowercase infohash. */
  const torrents = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());
  /** When the last observation proving movement arrived; the clock runs from here. */
  const progressAt = useRef(0);
  /** The last observation's fingerprint: equal means silence, different means progress. */
  const progressKey = useRef<string | null>(null);

  const stop = useCallback((): void => {
    if (budgetTimer.current !== null) {
      window.clearTimeout(budgetTimer.current);
      budgetTimer.current = null;
    }
    if (fallbackTimer.current !== null) {
      window.clearTimeout(fallbackTimer.current);
      fallbackTimer.current = null;
    }
    const close = closeStream.current;
    closeStream.current = null;
    streamLive.current = false;
    current.current = null;
    rows.current = [];
    torrents.current = new Map();
    progressKey.current = null;
    if (close !== null) close();
  }, []);

  const begin = useCallback(
    (target: WatchTarget, onPlayable: (playback: PlaybackDTO) => void): void => {
      stop();
      const token = {};
      current.current = token;
      rows.current = [];
      torrents.current = new Map();
      progressKey.current = null;
      progressAt.current = Date.now();

      const stillWatching = (): boolean => alive.current === true && current.current === token;

      function fail(message: string): void {
        stop();
        onFailure(target.key, message);
      }

      /** Arm the silence clock; every call replaces the pending one, so progress restarts it. */
      function armBudget(): void {
        if (budgetTimer.current !== null) window.clearTimeout(budgetTimer.current);
        budgetTimer.current = window.setTimeout(() => {
          budgetTimer.current = null;
          fail(WATCH_STALL_MESSAGE);
        }, WATCH_POLL_TIMEOUT_MS);
      }

      /**
       * Fold one observation into the clock: a changed phase/state or an advancing client sample is
       * progress and restarts the 2 min window. Silence leaves the pending timer alone.
       */
      function noteProgress(snapshot: TvDownloadSnapshot | null): void {
        const sample = watchProgressSample(rows.current, torrents.current, {
          seriesId,
          season: target.season,
          episode: target.number,
        });
        const key = watchProgressSignature(snapshot, sample);
        if (key === progressKey.current) return;
        progressKey.current = key;
        progressAt.current = Date.now();
        armBudget();
      }

      function armFallback(): void {
        if (fallbackTimer.current !== null) return;
        fallbackTimer.current = window.setTimeout(() => {
          fallbackTimer.current = null;
          void pollSnapshot();
        }, WATCH_FALLBACK_POLL_MS);
      }

      async function pollSnapshot(): Promise<void> {
        const snapshot = await fetchDownloadSnapshot(seriesId, target.season, target.number).catch(
          () => null,
        );
        await settle(snapshot);
      }

      async function settle(snapshot: TvDownloadSnapshot | null): Promise<void> {
        if (!stillWatching()) return;
        noteProgress(snapshot);
        const verdict = watchPollVerdict(snapshot, Date.now() - progressAt.current);
        if (verdict === 'failed') {
          fail(watchFailureReason(snapshot));
          return;
        }
        if (verdict === 'wait') {
          // `wait` issues nothing here: a push has already said everything there is to say.
          if (!streamLive.current) armFallback();
          return;
        }

        // The wait ends on a **fresh** read of `/playback`: the answer held before the download
        // started is the one that said there was nothing to open.
        const playback = await fetchEpisodePlayback(target.episodeId);
        if (!stillWatching()) return;
        // Spec 58: `imported`/`has_file=true` only earns the `/playback` read; the player opens
        // only on a ready answer (enabled:true, mountable target, no unverified/refused reason).
        if (isPlaybackReadyForWatch(playback)) {
          stop();
          onPlayable(playback);
          return;
        }
        // The row is imported but `/playback` has nothing to mount yet. The queue has no further
        // frame to send about it, so the fallback watches that last step (and the budget ends it).
        armFallback();
      }

      armBudget();
      void pollSnapshot();

      closeStream.current = openQueueStream({
        onQueue: (snapshot) => {
          if (!stillWatching()) return;
          rows.current = snapshot.items;
          void settle(
            downloadSnapshotFromQueue(snapshot.items, {
              seriesId,
              season: target.season,
              episode: target.number,
            }),
          );
        },
        onProgress: (envelope) => {
          if (!stillWatching()) return;
          // The sample proves the client is moving; it never decides a verdict on its own (a
          // terminal row still has to come through the queue frame).
          torrents.current = indexProgress(envelope.payload.torrents);
          noteProgress(
            downloadSnapshotFromQueue(rows.current, {
              seriesId,
              season: target.season,
              episode: target.number,
            }),
          );
        },
        onState: (state) => {
          if (!stillWatching()) return;
          streamLive.current = state === 'live';
          if (streamLive.current) {
            if (fallbackTimer.current !== null) {
              window.clearTimeout(fallbackTimer.current);
              fallbackTimer.current = null;
            }
            return;
          }
          armFallback();
        },
        onConnection: (connection) => {
          // A closed link can deliver no frame at all until `EventSource` reconnects.
          if (!stillWatching() || connection !== 'closed') return;
          streamLive.current = false;
          armFallback();
        },
      });
    },
    [alive, onFailure, seriesId, stop],
  );

  // A wait never outlives the screen: the subscription and both timers go with it.
  useEffect(() => () => stop(), [stop]);

  return { begin, stop };
}
