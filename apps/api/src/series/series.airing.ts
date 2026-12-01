import type { AnimeMetadata } from '../metadata/index.js';

/**
 * Airing state of a series, derived from one AniList payload (task T10.1).
 *
 * Framework-free and pure: the add path (`SeriesService.create`) and the T10.2 scan need the same
 * answer, and a "is this still airing?" rule per call site is the defect this task removes.
 */

/** What the tracker knows about a series' airing state, derived from one AniList payload. */
export interface AiringState {
  airingStatus: string | null;
  nextEpisodeNumber: number | null;
  nextEpisodeAt: string | null;
}

/**
 * One row per AniList status: whether its schedule can still name a future episode. A releasing
 * season counts down to its next episode; an announced one has aired nothing, so its first
 * scheduled episode *is* the premiere.
 */
const SCHEDULE_RULES: Readonly<Record<string, boolean>> = {
  RELEASING: true,
  NOT_YET_RELEASED: true,
};

/** `true` when the status (or the absence of one) can still name a future episode. */
export const canSchedule = (airingStatus: string | null): boolean =>
  airingStatus !== null && SCHEDULE_RULES[airingStatus] === true;

/** Instant of an ISO-8601 string, or `null` when the string does not parse. */
const instantOf = (value: string): number | null => {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

/** One `airDates` entry before any rule: the episode key, its string and the instant it names. */
type Entry = { number: number; at: string; time: number | null };
/** The rows an entry has to survive: a numeric episode key, a parsable instant strictly after. */
const AIR_DATE_RULES: readonly ((candidate: Entry, now: number) => boolean)[] = [
  (candidate) => Number.isInteger(candidate.number),
  (candidate, now) => candidate.time !== null && candidate.time > now,
];

/** The smallest future episode number wins — never the earliest date, so a hole promotes none. */
const earliest = (best: Entry | null, candidate: Entry, now: number) => {
  if (!AIR_DATE_RULES.every((accepts) => accepts(candidate, now))) return best;
  return best === null || candidate.number < best.number ? candidate : best;
};

/**
 * `nextEpisode*` is the first episode whose `airDates` entry is strictly after `now`, `null` when
 * there is none or the status cannot have one. For `NOT_YET_RELEASED` that answer is the premiere.
 */
export const deriveAiring = (media: AnimeMetadata, now: Date = new Date()): AiringState => {
  const airingStatus = media.status ?? null;
  if (!canSchedule(airingStatus)) {
    return { airingStatus, nextEpisodeNumber: null, nextEpisodeAt: null };
  }

  const nowTime = now.getTime();
  const next = Object.entries(media.airDates ?? {})
    .map(([key, at]) => ({ number: Number(key), at, time: instantOf(at) }))
    .reduce<Entry | null>((best, candidate) => earliest(best, candidate, nowTime), null);
  if (next === null) return { airingStatus, nextEpisodeNumber: null, nextEpisodeAt: null };
  return { airingStatus, nextEpisodeNumber: next.number, nextEpisodeAt: next.at };
};

/** AniList statuses that are over: nothing of the series is still ahead of the user. */
const CLOSED = ['FINISHED', 'CANCELLED'] as const;

/** `true` when the series is over; `null` (unknown) is not "over", it is not a claim it ended. */
export const isClosedStatus = (airingStatus: string | null | undefined): boolean =>
  CLOSED.some((status) => status === airingStatus);

/**
 * `true` when episode `number` has already aired: its known date is at or before `now`, or it sits
 * before `airing.nextEpisodeNumber`. Nothing known is NOT aired — unless the series is closed
 * (T27), where nothing is left to come and AniList left the later rows undated.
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
