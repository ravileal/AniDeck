import type { Release } from '../db/types.js';
import type { Episode } from '../db/types.js';
import { parsedEpisodes, parsedSeason } from '../releases/releases.coverage.js';
import type { EpisodeDto } from './series.dto.js';
import { toEpisodeDto } from './series.mapper.js';

/**
 * Complete episode list of a series (task T9.10).
 *
 * Rows only exist where `materialiseEpisodes` created them: season 1, `1..episodesTotal`, and
 * nothing at all when AniList reported no episode count. A release can still name an episode that
 * has no row, so the list the api returns is derived at read time as the union of the persisted
 * rows and the numbers the persisted releases prove exist:
 *
 * 1. Season 1 expects `1..N`, with `N` the maximum of `episodesTotal`, the highest persisted season-1
 *    number and the highest number named by a season-1 (or season-less) release.
 * 2. Any other season only expects the numbers already present as rows plus the numbers named by a
 *    release of that same `parsed.season` — `episodesTotal` describes season 1 and nothing else.
 * 3. A missing number becomes a synthetic row (`id: null`, `synthetic: true`), read-only by
 *    construction: there is no id to PATCH, no file, and the api never persists it.
 *
 * Nothing here writes, searches or reads a clock, and `parsed` is read defensively through the same
 * helpers `releases.coverage.ts` uses, so a garbage JSON column can never throw or invent an episode.
 */

/** Series-level facts a synthetic row cannot derive from a row or a release. */
export interface EpisodeListContext {
  seriesId: number;
  monitored: boolean;
}

const isPositiveInteger = (value: number): boolean => Number.isInteger(value) && value > 0;

/**
 * Episode numbers a release names, keeping only usable ones: `parsed` is opaque JSON, so a string,
 * a null, a fraction, a negative number or `Infinity` is ignored instead of coerced.
 */
const namedNumbers = (release: Release): number[] =>
  parsedEpisodes(release.parsed).filter(isPositiveInteger);

/**
 * The season a release belongs to, for episode-list purposes: a usable `parsed.season`, else season
 * 1. Season-less releases are the common shape for single-episode batches and must still be visible.
 */
const namedSeason = (release: Release): number => {
  const season = parsedSeason(release.parsed);
  return season !== null && isPositiveInteger(season) ? season : 1;
};

/** `episodesTotal` is an AniList count for season 1; anything unusable means "unknown". */
const seasonOneTotal = (episodesTotal: number | null): number =>
  episodesTotal !== null && isPositiveInteger(episodesTotal) ? episodesTotal : 0;

const numericMax = (values: readonly number[], fallback = 0): number =>
  values.reduce((max, value) => (value > max ? value : max), fallback);

const syntheticRow = (context: EpisodeListContext, season: number, number: number): EpisodeDto => ({
  id: null,
  seriesId: context.seriesId,
  season,
  number,
  title: null,
  airDate: null,
  monitored: context.monitored,
  hasFile: false,
  file: null,
  synthetic: true,
});

/**
 * The complete, ordered episode list: persisted rows win, expected numbers without a row become
 * synthetic rows, ordered by `season` then `number` ascending.
 *
 * `context` carries the series id and monitor flag the synthetic row needs; without it those two
 * fields fall back to the first persisted row (or release) so the builder stays usable on its own.
 */
export const buildEpisodeList = (
  rows: readonly Episode[],
  releases: readonly Release[],
  episodesTotal: number | null,
  context?: EpisodeListContext,
): EpisodeDto[] => {
  const seriesId = context?.seriesId ?? rows[0]?.seriesId ?? releases[0]?.seriesId ?? 0;
  const monitored = context?.monitored ?? rows[0]?.monitored ?? true;
  const seriesContext: EpisodeListContext = { seriesId, monitored };

  const rowNumbers = new Map<number, Map<number, Episode>>();
  for (const row of rows) {
    const season = rowNumbers.get(row.season) ?? new Map<number, Episode>();
    season.set(row.number, row);
    rowNumbers.set(row.season, season);
  }

  const releaseNumbers = new Map<number, Set<number>>();
  for (const release of releases) {
    const season = namedSeason(release);
    const numbers = releaseNumbers.get(season) ?? new Set<number>();
    for (const number of namedNumbers(release)) numbers.add(number);
    releaseNumbers.set(season, numbers);
  }

  const seasons = new Set<number>([1, ...rowNumbers.keys(), ...releaseNumbers.keys()]);
  const list: EpisodeDto[] = [];

  for (const season of [...seasons].sort((left, right) => left - right)) {
    const persisted = rowNumbers.get(season) ?? new Map<number, Episode>();
    const named = releaseNumbers.get(season) ?? new Set<number>();

    const expected = new Set<number>(persisted.keys());
    if (season === 1) {
      const total = numericMax(
        [seasonOneTotal(episodesTotal), numericMax([...persisted.keys()]), numericMax([...named])],
        0,
      );
      for (let number = 1; number <= total; number += 1) expected.add(number);
    } else {
      for (const number of named) expected.add(number);
    }

    for (const number of [...expected].sort((left, right) => left - right)) {
      const row = persisted.get(number);
      if (row === undefined) {
        list.push(syntheticRow(seriesContext, season, number));
        continue;
      }
      list.push(toEpisodeDto(row));
    }
  }

  return list;
};
