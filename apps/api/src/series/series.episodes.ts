import type { Episode, Release } from '../db/types.js';
import { parsedEpisodes, parsedSeason } from '../releases/releases.coverage.js';
import type { EpisodeDto } from './series.dto.js';
import { toEpisodeDto } from './series.mapper.js';

/**
 * Complete episode list of one season (tasks T9.10, T9.15).
 *
 * One tracked item **is** one season of the franchise — the season it was when it was added
 * (`context.season`). The list therefore never leaves that season:
 *
 * 1. Only persisted rows of `context.season` are read; rows of any other season are invisible.
 * 2. Releases whose `parsed.season` is a positive integer other than `context.season` are ignored
 *    entirely: they contribute no number and no expected episode. Releases with no usable season
 *    belong to `context.season` (the common shape for season-less single-episode batches and
 *    movies).
 * 3. `episodesTotal` is the AniList episode count of this season and is authoritative whenever it
 *    is a positive integer: the season expects `1..episodesTotal`, and a number a release names
 *    above it — another cour, a franchise pack or a parse defect — never extends the list. Only
 *    when the total is unknown (`null` or zero) do the numbers a same-season release names extend
 *    the season, up to the highest of them. Persisted rows of the season are always listed,
 *    whatever their number.
 * 4. A missing number becomes a synthetic row (`id: null`, `synthetic: true`), read-only by
 *    construction: there is no id to PATCH, no file, and the api never persists it.
 *
 * Nothing here writes, searches or reads a clock, and `parsed` is read defensively through the same
 * helpers `releases.coverage.ts` uses, so a garbage JSON column can never throw or invent an episode.
 */

/** Series-level facts a synthetic row cannot derive from a row or a release. */
export interface EpisodeListContext {
  seriesId: number;
  monitored: boolean;
  /** The only season this series owns (T9.15). */
  season: number;
}

const isPositiveInteger = (value: number): boolean => Number.isInteger(value) && value > 0;

/**
 * Episode numbers a release names, keeping only usable ones: `parsed` is opaque JSON, so a string,
 * a null, a fraction, a negative number or `Infinity` is ignored instead of coerced.
 */
const namedNumbers = (release: Release): number[] =>
  parsedEpisodes(release.parsed).filter(isPositiveInteger);

/**
 * A release belongs to the series' season when it names no usable season, or exactly this one.
 * A positive integer of another season is a different cour and must not inflate this list.
 */
const belongsToSeason = (release: Release, season: number): boolean => {
  const named = parsedSeason(release.parsed);
  return named === null || !isPositiveInteger(named) || named === season;
};

/** `episodesTotal` is an AniList count for this season; anything unusable means "unknown". */
const seasonTotal = (episodesTotal: number | null): number =>
  episodesTotal !== null && isPositiveInteger(episodesTotal) ? episodesTotal : 0;

const numericMax = (values: readonly number[], fallback = 0): number =>
  values.reduce((max, value) => (value > max ? value : max), fallback);

const syntheticRow = (context: EpisodeListContext, number: number): EpisodeDto => ({
  id: null,
  seriesId: context.seriesId,
  season: context.season,
  number,
  title: null,
  airDate: null,
  monitored: context.monitored,
  hasFile: false,
  file: null,
  synthetic: true,
});

/**
 * The complete, ordered episode list of the series' season: persisted rows win, expected numbers
 * without a row become synthetic rows, ordered by `number` ascending.
 */
export const buildEpisodeList = (
  rows: readonly Episode[],
  releases: readonly Release[],
  episodesTotal: number | null,
  context: EpisodeListContext,
): EpisodeDto[] => {
  const seriesContext: EpisodeListContext = {
    seriesId: context.seriesId,
    monitored: context.monitored,
    season: isPositiveInteger(context.season) ? context.season : 1,
  };
  const season = seriesContext.season;

  const persisted = new Map<number, Episode>();
  for (const row of rows) {
    if (row.season !== season) continue;
    persisted.set(row.number, row);
  }

  const named = new Set<number>();
  for (const release of releases) {
    if (!belongsToSeason(release, season)) continue;
    for (const number of namedNumbers(release)) named.add(number);
  }

  // A usable AniList total bounds the season: a release naming more than that cannot add an
  // episode of this season. Without one, release numbers keep extending the list as before.
  const total = seasonTotal(episodesTotal);
  const upperBound =
    total > 0 ? total : numericMax([numericMax([...persisted.keys()]), numericMax([...named])], 0);

  const expected = new Set<number>(persisted.keys());
  for (let number = 1; number <= upperBound; number += 1) expected.add(number);

  return [...expected]
    .sort((left, right) => left - right)
    .map((number) => {
      const row = persisted.get(number);
      return row === undefined ? syntheticRow(seriesContext, number) : toEpisodeDto(row);
    });
};
