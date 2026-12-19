/**
 * Spec 58 — the file-on-disk half of `deriveEpisodeCardState`, kept in its own module so the state
 * table stays a table and this decision stays readable (and within the quality profile caps).
 *
 * Two truths, never collapsed: the file exists (`hasFile`), and the player proved it can open it
 * (`EpisodeDTO.playback.state === 'ready'` **and** a `/playback` answer with `enabled:true` and a
 * playable mode). Only both render `downloaded` (baixado/success seal/play):
 *
 * - `unverified` (or an absent DTO field) is neutral, never success: a playable `/playback` answer
 *   alone cannot upgrade it; a concrete negative answer (`file_missing`, `player_refused`,
 *   `player_unreachable`) is an alert with retry/delete.
 * - `player_unavailable` is an alert from the persisted reason, with retry/delete — no play.
 * - `no_file` on a row whose stored `has_file` is still true is the file-missing alert.
 * - `ready` needs the live `/playback` answer: a 502/timeout/absent answer is the neutral
 *   verification/retry row (error is never success), and `enabled:false` is the failure alert.
 */

/** Where playback stopped, as the api derives it (never recomputed here). */
export interface EpisodeProgress {
  positionSeconds: number;
  durationSeconds: number;
  watched: boolean;
}

/** Persisted playback readiness of an episode file (`EpisodeDTO.playback`, spec 58). */
export type EpisodeFilePlaybackState = 'no_file' | 'unverified' | 'player_unavailable' | 'ready';

/** The durable file × player verdict the list carries beside the live `/playback` answer. */
export interface EpisodeFilePlayback {
  state: EpisodeFilePlaybackState;
  reason?: string | null;
}

/** The api's playback answer, reduced to the two facts that decide playability. */
export interface EpisodePlaybackAnswer {
  /** `false` is the api saying it cannot serve this at all. */
  enabled: boolean;
  /** `file` needs the library file on disk; `live` is playable while the torrent still downloads. */
  mode: 'live' | 'file' | 'none';
  /** Why there is nothing to play (`no_release`, `player_refused`, `file_missing`, …). */
  reason?: string | null;
}

/** The structural episode slice the file step reads. */
export interface FilePlaybackEpisode {
  hasFile: boolean;
  progress?: EpisodeProgress | null;
  playback?: EpisodeFilePlayback | null;
}

export type FilePlaybackOutcome =
  | { kind: 'downloaded'; progress?: EpisodeProgress }
  | { kind: 'unanswered' }
  | { kind: 'failed'; reason: string; retryable: false; hasFile: true };

const codeOfToken = (token: string): string => {
  const colon = token.indexOf(':');
  return colon === -1 ? token : token.slice(0, colon);
};

/** The first reason code of the api's comma-separated note, normalized to its token prefix. */
const reasonCodeOf = (value: string | null | undefined): string | null => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') return null;
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const chosen = parts.find((part) => codeOfToken(part) !== 'library_file') ?? parts[0] ?? null;
  return chosen === null ? null : codeOfToken(chosen);
};

/** A file on disk whose persisted verdict says the player is unavailable (or the file is gone). */
const failedFile = (reason: string | null | undefined, fallback: string): FilePlaybackOutcome => ({
  kind: 'failed',
  reason: reasonCodeOf(reason) ?? fallback,
  retryable: false,
  // The file row exists: this failure is the one that can offer the trash/try-again (S8.1).
  hasFile: true,
});

const isNeutralReason = (reason: string): boolean =>
  reason === 'player_unverified' || reason === 'player_unavailable';

/** The api's explicit negative answer when the DTO verdict is unverified/absent. */
const unverifiedOutcome = (
  playback: EpisodePlaybackAnswer | null,
  answer: EpisodePlaybackAnswer | null,
): FilePlaybackOutcome => {
  const answerReason = reasonCodeOf(playback?.reason);
  if (playback === null || answer !== null || answerReason === null) return { kind: 'unanswered' };
  return isNeutralReason(answerReason)
    ? { kind: 'unanswered' }
    : failedFile(answerReason, 'player_unavailable');
};

/** A `ready` verdict still needs the live `/playback` answer (error/pending is never success). */
const readyOutcome = (
  episode: FilePlaybackEpisode,
  playback: EpisodePlaybackAnswer | null,
  answer: EpisodePlaybackAnswer | null,
): FilePlaybackOutcome => {
  if (answer !== null) {
    return episode.progress === null || episode.progress === undefined
      ? { kind: 'downloaded' }
      : { kind: 'downloaded', progress: episode.progress };
  }
  if (playback === null) return { kind: 'unanswered' };
  return failedFile(
    reasonCodeOf(playback.reason) ?? episode.playback?.reason,
    'player_unavailable',
  );
};

/**
 * The file-on-disk answer for the card, or `null` when the episode has no file.
 *
 * `answer` is the trimmed playable answer (`null` when `/playback` failed, timed out, is pending or
 * said `enabled:false`); `playback` is the raw answer as received (possibly an explicit refusal).
 */
export function filePlaybackStep(
  episode: FilePlaybackEpisode,
  playback: EpisodePlaybackAnswer | null,
  answer: EpisodePlaybackAnswer | null,
): FilePlaybackOutcome | null {
  if (episode.hasFile !== true) return null;
  const state = episode.playback?.state ?? 'unverified';
  if (state === 'player_unavailable') {
    return failedFile(
      episode.playback?.reason ?? reasonCodeOf(playback?.reason),
      'player_unavailable',
    );
  }
  if (state === 'no_file') {
    return failedFile(episode.playback?.reason, reasonCodeOf(playback?.reason) ?? 'no_file');
  }
  if (state !== 'ready') return unverifiedOutcome(playback, answer);
  return readyOutcome(episode, playback, answer);
}
