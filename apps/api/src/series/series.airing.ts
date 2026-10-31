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

/** AniList status that can still have a future episode. Every other value answers `null` pair. */
const RELEASING = 'RELEASING';

/** Instant of an ISO-8601 string, or `null` when the string does not parse. */
const instantOf = (value: string): number | null => {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

/**
 * `nextEpisode*` is the first episode whose `airDates` entry is strictly after `now`; both are `null`
 * when AniList reports no future episode or when the status is not `RELEASING`.
 */
export const deriveAiring = (media: AnimeMetadata, now: Date = new Date()): AiringState => {
  const airingStatus = media.status ?? null;
  if (airingStatus !== RELEASING) {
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

/**
 * `true` when episode `number` has already aired: its known air date is at or before `now`, or it sits
 * before `airing.nextEpisodeNumber`. An episode with no date and no next-episode anchor is NOT aired.
 */
export const isAired = (
  number: number,
  airDate: string | null,
  airing: Pick<AiringState, 'nextEpisodeNumber'>,
  now: Date = new Date(),
): boolean => {
  if (typeof airDate === 'string' && airDate.trim() !== '') {
    const time = instantOf(airDate);
    // An unparsable date is unknown, never aired: fall through to the next-episode anchor.
    if (time !== null && time <= now.getTime()) return true;
  }

  const anchor = airing.nextEpisodeNumber;
  return anchor !== null && number < anchor;
};
