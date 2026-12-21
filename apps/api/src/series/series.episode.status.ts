import type { PlayerFileVerdict } from '../player/player.port.js';
import type { EpisodePlayerDto, EpisodeStatus } from './series.dto.js';
import type { EpisodeDownloadMatch } from './series.episode.types.js';

/**
 * The derived state of one episode (T9.17, T20.1, T23.2, T26.1, T47).
 *
 * Pure rules over facts the caller already holds: the file, the monitor flag, the covering
 * download, the air date, the clock and the player verdict. Nothing here reads a clock or talks to
 * the player, which is what lets the unit tests pin every branch.
 */

/**
 * `true` only when `airDate` parses to a date after `now` (T20.1). `null`, empty and unparseable
 * values are not upcoming: an unknown date is "ready", because the tracker can grab it and the
 * airing scan is what knows better.
 */
export const isUpcoming = (airDate: string | null, now: Date): boolean => {
  if (airDate === null || airDate.trim() === '') return false;
  const at = new Date(airDate);
  if (Number.isNaN(at.getTime()) || Number.isNaN(now.getTime())) return false;
  return at.getTime() > now.getTime();
};

/**
 * The T47/spec 58 state of one episode: `no_file` (nothing on disk), `unverified` (a file row with
 * no durable verdict / a replaced identity), `player_unavailable` (the file is in place but the
 * last probe says the player could not open it) or `ready` (verified).
 *
 * `file_missing` is the one reason that describes the *file*, not the player: the probe proved the
 * path is not a regular file any more, so the row is `no_file` and not a player problem. Absence of
 * a verdict is never readiness (spec 58).
 */
export const playerStateOf = (
  hasFile: boolean,
  verdict: PlayerFileVerdict | null | undefined,
  hasFileRow = true,
): EpisodePlayerDto => {
  if (!hasFile || !hasFileRow) return { state: 'no_file', reason: null };
  if (verdict === null || verdict === undefined) return { state: 'unverified', reason: null };
  if (!verdict.ok) {
    if (verdict.reason === 'file_missing') return { state: 'no_file', reason: 'file_missing' };
    return { state: 'player_unavailable', reason: verdict.reason ?? 'player_unreachable' };
  }
  return { state: 'ready', reason: null };
};

/** A row that already failed for this episode: there is nothing in flight to override it. */
const isFailedDownload = (match: EpisodeDownloadMatch | null): boolean =>
  match !== null && match.item.state === 'failed';

/** The answer once no file and no download decides it: the monitor flag, then the air date. */
const pendingStatus = (
  monitored: boolean,
  airDate: string | null,
  now: Date,
  unaired: boolean,
): EpisodeStatus => {
  if (!monitored) return 'untracked';
  if (unaired) return 'upcoming';
  return isUpcoming(airDate, now) ? 'upcoming' : 'ready';
};

/** The facts `episodeStatusOf` reads; a caller that has them all states them once. */
export interface EpisodeStatusFacts {
  hasFile: boolean;
  monitored: boolean;
  match: EpisodeDownloadMatch | null;
  airDate: string | null;
  now: Date;
  /** The caller's fact that the episode has not aired yet (T23.2). */
  unaired?: boolean;
  /** The T47 player verdict, when the row has a file. */
  player?: EpisodePlayerDto | null;
}

/**
 * Contract order (T9.17, extended by T20.1, T23.2 and T47): file wins, then an active download, then
 * a failed queue row, then the monitor flag, and only then the air date splits `ready` from
 * `upcoming`.
 *
 * `unaired` is the caller's fact that the episode has not aired yet — its number is at or beyond
 * the announced next episode of a releasing season (T23.2). It answers `upcoming` even with no date
 * at all: a schedule that ran out is not an episode that already aired, so the deadline branch
 * belongs to the episodes whose air date is genuinely unknown.
 *
 * `player` is the T47/spec 58 verdict: a file in place that is not `ready` (unverified or a failed
 * player probe) is a **preparation/readiness failure**, not `imported`, so the row can never be
 * painted "pronto" over a file nobody proved playable.
 */
export const episodeStatusOf = (facts: EpisodeStatusFacts): EpisodeStatus => {
  const { hasFile, monitored, match, airDate, now, unaired = false, player = null } = facts;
  if (hasFile) return player?.state === 'ready' ? 'imported' : 'failed';
  if (match?.active === true) return 'downloading';
  if (isFailedDownload(match)) return 'failed';
  return pendingStatus(monitored, airDate, now, unaired);
};
