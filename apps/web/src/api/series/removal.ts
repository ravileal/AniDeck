import type { RequestOptions } from '../client';
import { getPlayback } from '../playback';
import type { EpisodeDTO, PlaybackDTO, SeriesDetailDTO } from '../types';
import { fetchSeriesDetail } from './library';

/**
 * Proving that an episode removal really finished (T64, T67).
 *
 * The golden rule of the episode controls is that the client never decides by itself that a
 * removal is over: it asks the api. `DELETE …/file` answers `204` for "the write was accepted";
 * what the viewer needs is that the *episode* really has nothing left — no library file, no
 * progress row and no playback the player would still serve.
 */

/**
 * `PUT`/`DELETE`-side proof of a removal (T64).
 *
 * The `204` of `DELETE …/file` says the write was accepted; what the viewer needs is that the
 * *episode* really has nothing left. This type is that question, in the same words the screen
 * prints when the answer is "not yet".
 */
export interface EpisodeRemovalTarget {
  seriesId: number;
  season: number;
  number: number;
  /** `episodes.id`, so the player can be asked about the same episode (`null`: no such route). */
  episodeId: number | null;
}

/** Why the api would not confirm a removal. Each one is a different sentence on the screen. */
export type EpisodeRemovalBlocker =
  'file_still_there' | 'progress_still_there' | 'player_still_plays' | 'unanswered';

export type EpisodeRemovalProof =
  { removed: true } | { removed: false; reason: EpisodeRemovalBlocker };

/** How many times the proof is asked for, and the pause between two asks, in ms. */
export const REMOVAL_CONFIRM_ATTEMPTS = 4;
export const REMOVAL_CONFIRM_DELAY_MS = 250;

/** How many times the screen's own read is asked before the removal stops waiting for it (T67). */
export const REMOVAL_SETTLE_READS = 3;

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * A playback that can be opened right now — the same rule the TV's player uses, kept here so this
 * module has no dependency on a screen.
 */
const PLAYABLE = (playback: { enabled?: boolean; mode?: string }): boolean =>
  playback.enabled === true && playback.mode !== 'none';

/** One attempt's answer: the final proof, or the blocker the next attempt should retry. */
type RemovalAttempt = { done: EpisodeRemovalProof } | { retryWith: EpisodeRemovalBlocker };

/**
 * One read of the season, reduced to the three facts that decide a removal. `file_still_there` is
 * final — the api writes those three facts in one transaction, so a file that is still reported is
 * not a write in flight but a removal that did not happen.
 */
const attemptRemoval = async (
  target: EpisodeRemovalTarget,
  signal: AbortSignal | null | undefined,
): Promise<RemovalAttempt> => {
  let detail: SeriesDetailDTO;
  try {
    detail = await fetchSeriesDetail(target.seriesId, { signal });
  } catch {
    // A season that cannot be read is not proof of anything; the last answer stands.
    return { retryWith: 'unanswered' };
  }

  const row = detail.episodes.find(
    (episode) => episode.season === target.season && episode.number === target.number,
  );
  // The row itself is gone: there is nothing left that could be played or re-downloaded from it.
  if (row === undefined) return { done: { removed: true } };
  if (row.hasFile) return { done: { removed: false, reason: 'file_still_there' } };
  if (row.progress !== null && row.progress !== undefined) {
    return { retryWith: 'progress_still_there' };
  }
  if (target.episodeId === null) return { done: { removed: true } };

  try {
    const playback = await getPlayback('episode', target.episodeId, { signal });
    if (PLAYABLE(playback)) return { retryWith: 'player_still_plays' };
  } catch {
    // A player that does not answer is not blocking by itself (T52): the file is gone, and the
    // screen already dropped the answer it held, so nothing here can be opened any more.
  }
  return { done: { removed: true } };
};

/**
 * Asks the api whether a removal finished: file, progress and player session.
 *
 * The three non-final answers are retried for a short budget: an `ENOENT` unlink, a database beat
 * and the player's own session release are three separate machines.
 */
export const confirmEpisodeRemoval = async (
  target: EpisodeRemovalTarget,
  {
    attempts = REMOVAL_CONFIRM_ATTEMPTS,
    delayMs = REMOVAL_CONFIRM_DELAY_MS,
    signal,
  }: RequestOptions & { attempts?: number; delayMs?: number } = {},
): Promise<EpisodeRemovalProof> => {
  let verdict: EpisodeRemovalProof = { removed: false, reason: 'unanswered' };
  const budget = Math.max(1, attempts);

  for (let attempt = 0; attempt < budget; attempt += 1) {
    if (attempt > 0 && delayMs > 0) await pause(delayMs);
    const outcome = await attemptRemoval(target, signal);
    if ('done' in outcome) return outcome.done;
    verdict = { removed: false, reason: outcome.retryWith };
  }

  return verdict;
};

/**
 * What an episode accepts right now, once the api has answered about it (T67).
 *
 * Two answers are coherent, and they are mutually exclusive: a file remains and the player opens it
 * (`play`), or there is no file left and the episode can be downloaded again (`download`). Anything
 * else — a file the player will not open, a deleted file the player still serves — is `null`, and
 * `null` is exactly the state that must keep a removal indicator up: the card would be painted as a
 * dead button.
 */
export type EpisodeAction = 'play' | 'download';

export const episodeAction = (
  episode: Pick<EpisodeDTO, 'hasFile'>,
  playback: PlaybackDTO | null,
): EpisodeAction | null => {
  if (episode.hasFile !== true) return 'download';
  return playback !== null && PLAYABLE(playback) ? 'play' : null;
};

/**
 * The episode as the screen paints it, after a removal (T67).
 *
 * The `204` of the DELETE and {@link confirmEpisodeRemoval}'s verdict are about the disk; the card is
 * only usable when the *read that feeds it* has landed, because that is the data its buttons are
 * drawn from. This is that read, asked through the caller's own loader — the same one the screen
 * paints — and answered only when the episode is coherently actionable again:
 *
 * - the row left the season → `download` (there is nothing left to play or grab);
 * - no file → `download`, the same offer the screen paints for a deleted episode;
 * - the file is still reported → `file_still_there`, a removal the api did not perform;
 * - the read never lands → `unanswered`, after {@link REMOVAL_SETTLE_READS} attempts.
 *
 * The caller keeps its removal indicator up for the whole of it and ends it on this answer, never
 * before: the window the user felt as "travado" is exactly the gap between the write's `204` and
 * this read.
 */
export interface EpisodeSettlement {
  /** What the episode accepts now; `null` when it accepts nothing yet (a failed removal). */
  action: EpisodeAction | null;
  /** Why there is no action, when there is none. */
  reason: EpisodeRemovalBlocker | null;
  /** The season the read returned (the caller paints it), or `null` when no read landed. */
  detail: SeriesDetailDTO | null;
}

export interface EpisodeSettlementTarget {
  season: number;
  number: number;
  /**
   * The playback answer the screen holds for an episode, when it holds one. A row that still has a
   * file is only actionable if that answer says the player opens it.
   */
  playbackFor?: (episode: EpisodeDTO) => PlaybackDTO | null;
}

export const awaitEpisodeAction = async (
  read: () => Promise<SeriesDetailDTO | null>,
  target: EpisodeSettlementTarget,
  attempts: number = REMOVAL_SETTLE_READS,
): Promise<EpisodeSettlement> => {
  const budget = Math.max(1, attempts);
  const playbackFor = target.playbackFor ?? ((): PlaybackDTO | null => null);
  let settlement: EpisodeSettlement = { action: null, reason: 'unanswered', detail: null };

  for (let attempt = 0; attempt < budget; attempt += 1) {
    const detail = await read();
    if (detail === null) {
      // The screen has nothing fresh to paint: asking again is the only honest answer.
      settlement = { action: null, reason: 'unanswered', detail: null };
      continue;
    }

    const episode =
      detail.episodes.find((row) => row.season === target.season && row.number === target.number) ??
      null;
    if (episode === null) return { action: 'download', reason: null, detail };

    const playback = episode.hasFile === true ? playbackFor(episode) : null;
    const action = episodeAction(episode, playback);
    if (action === null) return { action: null, reason: 'file_still_there', detail };
    return { action, reason: null, detail };
  }

  return settlement;
};
