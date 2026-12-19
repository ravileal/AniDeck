import { useCallback } from 'react';
import type { RefObject } from 'react';
import { isPlaybackReadyForWatch } from '../focus/series/watch';
import { PREPARING_PLAYER_COPY } from '../episode/episode-card/service/copy';
import type { TvEpisodeRow } from '../episode/row';
import type { WatchWait } from '../episode/useWatchWait';
import { watchEpisode } from '../tvSeriesApi';
import type { PendingState } from './pending';
import { watchFailureLine } from './watchFailure';

/**
 * "Assistir enquanto baixa" (T38.1, T53, T67, T71): queue the episode and wait for the player to be
 * able to open it.
 *
 * The POST is the slow half, so the spinner starts before the request; a playable playback in the
 * answer opens the player immediately (the player's own "Aguardando dados" is the right overlay).
 * When the answer has nothing to play yet, the wait is handed to `useWatchWait` — the queue's own
 * SSE with a 2 min budget — and the player opens on the playback that finally mounts.
 */
export interface StartWatchOptions {
  seriesId: number;
  /** `true` while the screen is mounted: a continuation after unmount writes nothing. */
  alive: RefObject<boolean>;
  /** Ends any previous wait: a second press replaces the first. */
  stopPolling: () => void;
  /** The wait itself (`useWatchWait`), created by the screen so every action can stop it. */
  beginWait: WatchWait['begin'];
  setPending: (state: PendingState | null) => void;
  /** Opens the player on the answer that finally mounts. */
  openPlayer: (row: TvEpisodeRow) => void;
  /** The row the removal owns (T67): an OK there is ignored, never a download of a dying file. */
  removingRef: RefObject<string | null>;
  /** A1/A5: cancel owns the row — stale watch continuations must not write after it. */
  blocked?: (key: string) => boolean;
  /** A1/A5: token captured at start; a mismatch means a newer action (cancel) took over. */
  captureToken?: (key: string) => number;
  tokenIs?: (key: string, token: number) => boolean;
}

/** The one sentence both halves of the wait speak — and nothing on the pixel (T87). */
const WAITING = PREPARING_PLAYER_COPY;

export function useStartWatch(options: StartWatchOptions): (row: TvEpisodeRow) => Promise<void> {
  const { seriesId, alive, stopPolling, beginWait, setPending, openPlayer, removingRef } = options;
  const blocked = options.blocked ?? (() => false);
  const captureToken = options.captureToken ?? (() => 0);
  const tokenIs = options.tokenIs ?? (() => true);

  /** Starts the wait for one row, opening the player on the answer that finally mounts. */
  const beginWatch = useCallback(
    (row: TvEpisodeRow, token: number): void => {
      if (row.episodeId === null) return;
      if (blocked(row.key) || !tokenIs(row.key, token)) return;
      const episodeId: number = row.episodeId;
      beginWait({ key: row.key, episodeId, season: row.season, number: row.number }, (playback) => {
        if (blocked(row.key) || !tokenIs(row.key, token) || !alive.current) return;
        openPlayer({ ...row, answer: playback });
      });
    },
    [alive, beginWait, blocked, openPlayer, tokenIs],
  );

  return useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      if (removingRef.current === row.key) return;
      if (blocked(row.key)) return;
      const token = captureToken(row.key);
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', action: 'watch', message: WAITING });
      try {
        const answer = await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        if (blocked(row.key) || !tokenIs(row.key, token)) return;
        if (isPlaybackReadyForWatch(answer.playback)) {
          openPlayer({ ...row, answer: answer.playback });
          return;
        }
        if (blocked(row.key) || !tokenIs(row.key, token)) return;
        setPending({ key: row.key, phase: 'waiting', action: 'watch', message: WAITING });
        beginWatch(row, token);
      } catch (reason: unknown) {
        if (!alive.current) return;
        if (blocked(row.key) || !tokenIs(row.key, token)) return;
        setPending(watchFailureLine(row.key, reason));
      }
    },
    [
      alive,
      beginWatch,
      blocked,
      captureToken,
      openPlayer,
      removingRef,
      seriesId,
      setPending,
      stopPolling,
      tokenIs,
    ],
  );
}
