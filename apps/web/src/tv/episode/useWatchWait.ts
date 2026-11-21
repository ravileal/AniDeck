import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { PlaybackDTO } from '../../api/types';
import { openQueueStream } from '../../api/queueStream';
import { playbackTarget } from '../../player/playbackTarget';
import {
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_TIMEOUT_MESSAGE,
  watchFailureReason,
  watchPollVerdict,
} from '../seriesNavigation';
import type { TvDownloadSnapshot } from '../tvSeriesApi';
import { fetchDownloadSnapshot, fetchEpisodePlayback } from '../tvSeriesApi';
import { downloadSnapshotFromQueue } from '../watchReadiness';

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
 * `downloadSnapshotFromQueue` and handed to `watchPollVerdict`), and the budget (one `setTimeout`
 * that does not fetch). While the relay reports the hub as not live the wait falls back to
 * `fetchDownloadSnapshot` on `WATCH_FALLBACK_POLL_MS` — slow, so it is a safety net.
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
  /** The 2 min budget: one timer, and it never fetches. */
  const budgetTimer = useRef<number | null>(null);
  /** The fallback poll's single timer — armed only while the stream is not live. */
  const fallbackTimer = useRef<number | null>(null);
  /** `openQueueStream`'s idempotent close; `null` while nothing is being waited on. */
  const closeStream = useRef<(() => void) | null>(null);
  /** Whether the relay's last word was `hub: live`; the fallback's only switch. */
  const streamLive = useRef(false);
  /** The wait in flight, as a token: a second wait replaces the first instead of joining it. */
  const current = useRef<object | null>(null);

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
    if (close !== null) close();
  }, []);

  const begin = useCallback(
    (target: WatchTarget, onPlayable: (playback: PlaybackDTO) => void): void => {
      stop();
      const token = {};
      current.current = token;
      const startedAt = Date.now();

      const stillWatching = (): boolean => alive.current === true && current.current === token;

      function fail(message: string): void {
        stop();
        onFailure(target.key, message);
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
        const verdict = watchPollVerdict(snapshot, Date.now() - startedAt);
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
        if (playback !== null && playbackTarget(playback) !== null) {
          stop();
          onPlayable(playback);
          return;
        }
        // The row is imported but `/playback` has nothing to mount yet. The queue has no further
        // frame to send about it, so the fallback watches that last step (and the budget ends it).
        armFallback();
      }

      budgetTimer.current = window.setTimeout(
        () => fail(WATCH_TIMEOUT_MESSAGE),
        WATCH_POLL_TIMEOUT_MS,
      );
      void pollSnapshot();

      closeStream.current = openQueueStream({
        onQueue: (snapshot) => {
          if (!stillWatching()) return;
          void settle(
            downloadSnapshotFromQueue(snapshot.items, {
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
