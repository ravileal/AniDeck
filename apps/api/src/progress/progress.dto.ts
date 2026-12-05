import { resolveWatchedRemainingRatio } from '../db/config.js';
import type { EpisodeProgress } from '../db/types.js';

/**
 * The watched verdict of T37 F5 (`/tmp/t37-f5-contract.md` §Progresso de episódio).
 *
 * It is a pure function of facts the api already holds, on purpose: `watched` is derived on every
 * read instead of being stored, so changing `WATCHED_REMAINING_RATIO` — which lives in
 * `db/config.ts`, next to the other storage-adjacent settings — re-judges the whole library without
 * a migration and without a backfill.
 */

/**
 * The position floor of a report (lane `player-progress`).
 *
 * A play-and-leave of a few seconds used to leave a row with a tiny position, which painted the
 * episode as "almost watched" and could erase a legitimate earlier position. A report at or below
 * this floor is not recorded at all — the row keeps whatever it had, or stays absent. The boundary
 * is strict: 10 s exactly is still below the floor and 11 s is recorded (A2).
 */
export const PLAYER_PROGRESS_FLOOR_SECONDS = 10;

/** `true` when a report is far enough into the file to advance the stored position. */
export const countsAsProgress = (positionSeconds: number): boolean =>
  Number.isFinite(positionSeconds) && positionSeconds > PLAYER_PROGRESS_FLOOR_SECONDS;

/**
 * `watched = duration > 0 && (1 - position/duration) <= ratio`.
 *
 * A zero (or negative, or non-finite) duration is *not* watched: there is no ratio to judge, and
 * claiming "watched" for a file the player never read would hide the episode from the continue
 * list. A position at or past the end leaves nothing remaining, so it is watched by the same
 * expression — no special case, and no clamp that could turn `position > duration` into a lie.
 */
export const isWatched = (
  positionSeconds: number,
  durationSeconds: number,
  ratio: number = resolveWatchedRemainingRatio(),
): boolean => {
  if (!Number.isFinite(positionSeconds) || !Number.isFinite(durationSeconds)) return false;
  if (durationSeconds <= 0) return false;
  // Remaining *time* over the duration, not `1 - position/duration`: the two are the same number
  // algebraically, but the subtraction first answers 0.15000000000000002 for exactly 15% remaining,
  // which would exclude the contract's own boundary from an inclusive `<=`.
  const remaining = (durationSeconds - positionSeconds) / durationSeconds;
  return remaining <= ratio;
};

/** The wire shape of one episode's progress inside the episode list (`progress` in `EpisodeDto`). */
export interface EpisodeProgressDto {
  positionSeconds: number;
  durationSeconds: number;
  watched: boolean;
}

/** `GET /api/v1/episodes/:id/progress`: the same three facts plus the report instant. */
export interface EpisodeProgressReportDto extends EpisodeProgressDto {
  /** ISO-8601 UTC of the report that wrote the row. */
  updatedAt: string;
}

/**
 * One stored row as the DTO spells it; `null` for an episode nobody played yet.
 *
 * The ratio is a parameter instead of a fresh environment read so one request derives every episode
 * with the same number — a list cannot answer half of its rows with the old threshold.
 */
export const progressOf = (
  progress: EpisodeProgress | null | undefined,
  ratio: number = resolveWatchedRemainingRatio(),
): EpisodeProgressDto | null => {
  if (progress === null || progress === undefined) return null;
  return {
    positionSeconds: progress.positionSeconds,
    durationSeconds: progress.durationSeconds,
    watched: isWatched(progress.positionSeconds, progress.durationSeconds, ratio),
  };
};
