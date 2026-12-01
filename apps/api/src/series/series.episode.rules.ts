import type { Release } from '../db/types.js';
import { parsedEpisodes, parsedSeason } from '../releases/releases.coverage.js';

/**
 * The counting rules of one season (T9.10, T9.15).
 *
 * Pure predicates shared by the season planner and the row builder: which numbers are usable, how
 * far a season reaches, and which releases belong to it. `parsed` is opaque JSON, so every reader
 * below ignores a value it cannot trust instead of coercing it.
 */

export const isPositiveInteger = (value: number): boolean => Number.isInteger(value) && value > 0;

/**
 * `true` when AniList answered a usable episode count for the season, i.e. when that count — not the
 * airing schedule, not a release — decides where the list stops.
 */
export const hasKnownTotal = (episodesTotal: number | null): episodesTotal is number =>
  episodesTotal !== null && isPositiveInteger(episodesTotal);

/** The count the list is built from, `0` meaning "unknown". */
export const seasonTotal = (episodesTotal: number | null): number =>
  hasKnownTotal(episodesTotal) ? episodesTotal : 0;

export const numericMax = (values: readonly number[], fallback = 0): number =>
  values.reduce((max, value) => (value > max ? value : max), fallback);

/**
 * Episode numbers a release names, keeping only usable ones: `parsed` is opaque JSON, so a string,
 * a null, a fraction, a negative number or `Infinity` is ignored instead of coerced.
 */
export const namedNumbers = (release: Release): number[] =>
  parsedEpisodes(release.parsed).filter(isPositiveInteger);

/**
 * A release belongs to the series' season when it names no usable season, or exactly this one.
 * A positive integer of another season is a different cour and must not inflate this list.
 */
export const belongsToSeason = (release: Release, season: number): boolean => {
  const named = parsedSeason(release.parsed);
  return named === null || !isPositiveInteger(named) || named === season;
};

/** AniList status that can still produce a future episode (T10.1); no other one extends a season. */
export const RELEASING = 'RELEASING';
