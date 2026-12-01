import type { Release } from '../db/types.js';
import { isPackOrBatch, parsedEpisodes, parsedSeason } from './releases.parsed.js';

export { parsedEpisodes, parsedSeason } from './releases.parsed.js';
import type { CoverageDto, CoverageEpisodeDto } from './releases.dto.js';

/**
 * Release coverage per episode (task T9.9).
 *
 * A read-only projection of two tables the api already owns: the season's episode rows and the
 * releases persisted for the series. It never searches, never writes and never reads a clock; the
 * caller prices the rows it hands in (T18.7: coverage runs the running rule), so the projection
 * itself stays the pure fold of what it was given.
 *
 * `parsed` is an opaque JSON column (the repository only guarantees the parser output round-trips),
 * so every key is read defensively — exactly like `keepForEpisode` in `releases.service.ts`.
 */

interface Totals {
  releaseCount: number;
  acceptedCount: number;
  bestScore: number | null;
}

const emptyTotals = (): Totals => ({ releaseCount: 0, acceptedCount: 0, bestScore: null });

const addRelease = (totals: Totals, release: Release): void => {
  totals.releaseCount += 1;
  if (release.verdict === 'accepted') totals.acceptedCount += 1;
  if (totals.bestScore === null || release.score > totals.bestScore) {
    totals.bestScore = release.score;
  }
};

/**
 * The fields summarising needs from an episode row. `Episode` and the episode list's
 * `EpisodeDto` both satisfy it, which keeps the coverage endpoint on the same complete list
 * (T9.10) without duplicating the row shape.
 */
export interface CoverageEpisodeSource {
  readonly seriesId: number;
  readonly season: number;
  readonly number: number;
  readonly hasFile: boolean;
}

/** The episode rows of one season (or all), ordered by season then number. */
const scopedEpisodes = (
  episodes: readonly CoverageEpisodeSource[],
  season: number | undefined,
): CoverageEpisodeSource[] =>
  (season === undefined ? episodes : episodes.filter((row) => row.season === season))
    .slice()
    .sort((left, right) => left.season - right.season || left.number - right.number);

interface CoverageAccumulator {
  readonly totals: Totals[];
  packs: number;
  unnumbered: number;
}

/** Attribute one release to the scoped episodes, or to one of the two season counters. */
const attribute = (
  accumulator: CoverageAccumulator,
  scoped: readonly CoverageEpisodeSource[],
  release: Release,
  season: number | undefined,
): void => {
  const releaseSeason = parsedSeason(release.parsed);
  // A row that says it belongs to another season is not this season's coverage.
  if (season !== undefined && releaseSeason !== null && releaseSeason !== season) return;

  if (isPackOrBatch(release.parsed)) {
    if (season !== undefined) accumulator.packs += 1;
    return;
  }

  const numbers = parsedEpisodes(release.parsed);
  if (numbers.length === 0) {
    if (season !== undefined) accumulator.unnumbered += 1;
    return;
  }

  scoped.forEach((episode, index) => {
    if (!numbers.includes(episode.number)) return;
    if (releaseSeason !== null && releaseSeason !== episode.season) return;
    const entry = accumulator.totals[index];
    if (entry !== undefined) addRelease(entry, release);
  });
};

/**
 * The coverage payload for one season — or for every season when `season` is absent.
 *
 * Rules (contracts `GET …/releases/coverage`):
 * 1. `episodes` lists the episode rows of that season ascending by number; an episode with no
 *    releases still appears.
 * 2. A release belongs to episode `n` when `parsed.episodes` contains `n` and it is not a season
 *    pack/batch. `releaseCount` counts every verdict, `acceptedCount` only `accepted`, and
 *    `bestScore` is the maximum score among them (`null` when there are none).
 * 3. Packs/batches are never attributed; when a season was requested they are counted once in
 *    `packs` (else `0`).
 * 4. Releases with no parsed episode number are never attributed; when a season was requested they
 *    are counted once in `unnumbered` (else `0`).
 *
 * A numeric `parsed.season` scopes attribution and the two counters, so a season-2 row can never
 * inflate season 1's column. Rows whose parser found no season stay attributable by episode number,
 * which is the only signal they offer.
 */
export const summariseCoverage = (
  episodes: readonly CoverageEpisodeSource[],
  releases: readonly Release[],
  season?: number,
  seriesId?: number,
): CoverageDto => {
  const scoped = scopedEpisodes(episodes, season);
  const accumulator: CoverageAccumulator = {
    totals: scoped.map(() => emptyTotals()),
    packs: 0,
    unnumbered: 0,
  };

  for (const release of releases) attribute(accumulator, scoped, release, season);

  const coverageEpisodes: CoverageEpisodeDto[] = scoped.map((episode, index) => {
    const entry = accumulator.totals[index] ?? emptyTotals();
    return {
      episode: episode.number,
      releaseCount: entry.releaseCount,
      acceptedCount: entry.acceptedCount,
      bestScore: entry.bestScore,
      hasFile: episode.hasFile,
    };
  });

  return {
    seriesId: seriesId ?? episodes[0]?.seriesId ?? releases[0]?.seriesId ?? 0,
    season: season ?? null,
    episodes: coverageEpisodes,
    packs: accumulator.packs,
    unnumbered: accumulator.unnumbered,
  };
};
