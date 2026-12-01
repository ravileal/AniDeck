import { isPositiveInteger, RELEASING } from './series.episode.rules.js';

/**
 * The airing schedule of one season (T10.1, T23.2).
 *
 * AniList dates the episodes it knows and stops; this module fills the gap for a releasing season
 * and answers where an unknown-count season stops, both by pure arithmetic over the payload the
 * caller read. No clock, no I/O.
 */

/** A day in milliseconds: the unit the cadence and the offset below are expressed in. */
const DAY_MS = 86_400_000;

/**
 * Cadence a schedule falls back to when it carries nothing to measure: a single dated episode, a
 * pair of identical dates, or dates going backwards. Never `0` — a projection that does not move
 * would put every future episode on the same day.
 */
const DEFAULT_CADENCE_DAYS = 7;

/** One episode AniList dated, in epoch milliseconds, ordered by episode number. */
interface DatedEpisode {
  number: number;
  time: number;
}

/** The usable entries of a schedule: a positive number key and a parseable date value. */
const datedEpisodes = (airDates: Record<number, string>): DatedEpisode[] => {
  const dated: DatedEpisode[] = [];
  for (const [key, value] of Object.entries(airDates)) {
    const number = Number(key);
    if (!isPositiveInteger(number)) continue;
    const time = new Date(value).getTime();
    if (Number.isNaN(time)) continue;
    dated.push({ number, time });
  }
  return dated.sort((left, right) => left.number - right.number);
};

/**
 * Median gap between consecutive dated episodes, in days. The median — not the mean — is what keeps
 * a break in the schedule (a skipped week, a recap) from stretching every projected date: one wild
 * gap moves the mean and not the median.
 */
const cadenceDays = (dated: readonly DatedEpisode[]): number => {
  const gaps: number[] = [];
  for (let index = 1; index < dated.length; index += 1) {
    const previous = dated[index - 1];
    const current = dated[index];
    if (previous === undefined || current === undefined) continue;
    const gap = (current.time - previous.time) / DAY_MS;
    // A repeated, backwards or unreadable pair says nothing about the cadence.
    if (Number.isFinite(gap) && gap > 0) gaps.push(gap);
  }
  return medianGap(gaps);
};

/** The median of the positive gaps, or the fallback cadence when there is nothing to measure. */
const medianGap = (gaps: readonly number[]): number => {
  if (gaps.length === 0) return DEFAULT_CADENCE_DAYS;

  const sorted = [...gaps].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) return DEFAULT_CADENCE_DAYS;
  const lower = sorted[middle - 1] ?? upper;
  const median = sorted.length % 2 === 1 ? upper : (lower + upper) / 2;
  return Number.isFinite(median) && median > 0 ? median : DEFAULT_CADENCE_DAYS;
};

/**
 * The last episode a season without a known count is still known to be going to have: the highest
 * number the airing schedule names, and the announced next episode. `0` when nothing is known, so
 * the season keeps the numbers it already had.
 */
export const announcedMax = (
  airDates: Record<number, string>,
  nextEpisodeNumber: number | null | undefined,
): number => {
  let highest = 0;
  for (const key of Object.keys(airDates)) {
    const number = Number(key);
    if (isPositiveInteger(number) && number > highest) highest = number;
  }
  if (
    nextEpisodeNumber !== null &&
    nextEpisodeNumber !== undefined &&
    isPositiveInteger(nextEpisodeNumber) &&
    nextEpisodeNumber > highest
  ) {
    highest = nextEpisodeNumber;
  }
  return highest;
};

/**
 * Whether this schedule can be projected at all: a `RELEASING` season with an announced next
 * episode and a bounded list. A `FINISHED`, `CANCELLED` or unknown series has no future to project.
 */
const canProject = (
  airingStatus: string | null | undefined,
  nextEpisodeNumber: number | null | undefined,
  upperBound: number | null | undefined,
): boolean =>
  airingStatus === RELEASING &&
  nextEpisodeNumber !== null &&
  nextEpisodeNumber !== undefined &&
  isPositiveInteger(nextEpisodeNumber) &&
  upperBound !== null &&
  upperBound !== undefined &&
  isPositiveInteger(upperBound);

/**
 * The schedule with a date filled in for every episode the season has not aired yet (T23.2).
 *
 * AniList dates the episodes it knows and stops: Tokyo Revengers S4 answers twelve dates for
 * thirteen episodes, so the last row had no date at all and `episodeStatus` answered `ready` — the
 * screen offered to download an episode that does not exist yet. The projection is the same fact
 * the sweep already trusts ("nothing at or beyond `nextEpisodeNumber` has aired") applied to the
 * schedule: each remaining episode sits one cadence after the previous one.
 *
 * Pure by contract: no clock and no I/O, so the tests pin the output and the caller keeps passing
 * the schedule it read. It acts only on a `RELEASING` season with an announced next episode and a
 * bounded list — a `FINISHED`, `CANCELLED` or unknown series has no future to project.
 *
 * The anchor is the highest dated episode below `nextEpisodeNumber`: episodes already above it are
 * dated by AniList itself, and a season with no dated episode before the cutoff has nothing to
 * measure a cadence on. A dated episode always wins — nothing in `airDates` is overwritten — and the
 * returned record carries both the original dates and the projected ones.
 */
export const projectAirDates = (
  airDates: Record<number, string>,
  nextEpisodeNumber: number | null | undefined,
  airingStatus: string | null | undefined,
  upperBound: number | null | undefined,
): Record<number, string> => {
  const unchanged = { ...airDates };
  if (!canProject(airingStatus, nextEpisodeNumber, upperBound)) return unchanged;
  if (nextEpisodeNumber === null || nextEpisodeNumber === undefined) return unchanged;
  if (upperBound === null || upperBound === undefined) return unchanged;

  const dated = datedEpisodes(airDates);
  const anchor = dated.filter((episode) => episode.number < nextEpisodeNumber).at(-1);
  if (anchor === undefined) return unchanged;

  const cadence = cadenceDays(dated);
  const known = new Set(dated.map((episode) => episode.number));
  const projected: Record<number, string> = { ...airDates };
  for (let number = nextEpisodeNumber; number <= upperBound; number += 1) {
    if (known.has(number)) continue;
    const offset = cadence * (number - anchor.number);
    projected[number] = new Date(anchor.time + offset * DAY_MS).toISOString();
  }
  return projected;
};
