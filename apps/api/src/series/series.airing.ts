import type { AnimeMetadata } from '../metadata/index.js';

/**
 * Airing state of a series, derived from one AniList payload (task T10.1).
 *
 * Framework-free and pure on purpose: the add path (`SeriesService.create`) and the T10.2 scan both
 * need the same answer, and inventing a "is this still airing?" rule per call site is exactly the
 * defect this task removes. Nothing here talks to knex, Nest or AniList — it only reads
 * `AnimeMetadata.status` / `AnimeMetadata.airDates`.
 */

/** What the tracker knows about a series' airing state, derived from one AniList payload. */
export interface AiringState {
  airingStatus: string | null;
  nextEpisodeNumber: number | null;
  nextEpisodeAt: string | null;
}

/**
 * AniList statuses whose schedule can still name a future episode. A releasing season counts down to
 * its next episode; an announced one has not aired anything yet, so the first episode that has not
 * aired *is* its premiere. Every other status (and a missing one) answers the `null` pair.
 */
const SCHEDULED: readonly string[] = ['RELEASING', 'NOT_YET_RELEASED'];

/** Instant of an ISO-8601 string, or `null` when the string does not parse. */
const instantOf = (value: string): number | null => {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

/**
 * `nextEpisode*` is the first episode whose `airDates` entry is strictly after `now`; both are `null`
 * when AniList reports no future episode or when the status cannot have one (finished, cancelled,
 * hiatus, unknown). For `NOT_YET_RELEASED` that same answer is the premiere — nothing of the season
 * has aired, so the first scheduled episode is the one the card counts down to.
 */
export const deriveAiring = (media: AnimeMetadata, now: Date = new Date()): AiringState => {
  const airingStatus = media.status ?? null;
  if (airingStatus === null || !SCHEDULED.includes(airingStatus)) {
    return { airingStatus, nextEpisodeNumber: null, nextEpisodeAt: null };
  }

  const nowTime = now.getTime();
  // The smallest episode number among the future entries wins — never the earliest date, so a hole
  // in AniList's schedule cannot promote episode 5 over a future episode 4.
  let nextEpisodeNumber: number | null = null;
  let nextEpisodeAt: string | null = null;

  for (const [key, value] of Object.entries(media.airDates ?? {})) {
    const number = Number(key);
    if (!Number.isInteger(number)) continue;
    const time = instantOf(value);
    // A missing or unparsable date is unknown, and an instant equal to `now` has already aired.
    if (time === null || time <= nowTime) continue;
    if (nextEpisodeNumber === null || number < nextEpisodeNumber) {
      nextEpisodeNumber = number;
      nextEpisodeAt = value;
    }
  }

  return { airingStatus, nextEpisodeNumber, nextEpisodeAt };
};

/** AniList statuses that are over: nothing of the series is still ahead of the user. */
const CLOSED = ['FINISHED', 'CANCELLED'] as const;

/**
 * `true` when the series is over, so no episode of it is still to come. `null` (unknown) is not
 * "over": an unknown status is not a claim that the show ended.
 */
export const isClosedStatus = (airingStatus: string | null | undefined): boolean =>
  CLOSED.some((status) => status === airingStatus);

/**
 * `true` when episode `number` has already aired: its known air date is at or before `now`, or it sits
 * before `airing.nextEpisodeNumber`. An episode with no date and no next-episode anchor is NOT aired —
 * unless the series is closed (T27), where nothing is left to come: AniList dates the premiere of a
 * finished season and leaves the rest empty, and those rows still aired.
 */
export const isAired = (
  number: number,
  airDate: string | null,
  airing: Pick<AiringState, 'nextEpisodeNumber'> & Pick<Partial<AiringState>, 'airingStatus'>,
  now: Date = new Date(),
): boolean => {
  if (isClosedStatus(airing.airingStatus)) return true;

  if (typeof airDate === 'string' && airDate.trim() !== '') {
    const time = instantOf(airDate);
    // An unparsable date is unknown, never aired: fall through to the next-episode anchor.
    if (time !== null && time <= now.getTime()) return true;
  }

  const anchor = airing.nextEpisodeNumber;
  return anchor !== null && number < anchor;
};
