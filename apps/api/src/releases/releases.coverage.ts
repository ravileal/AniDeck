import type { Release } from '../db/types.js';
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

interface ParsedReleaseShape {
  readonly episodes?: unknown;
  readonly season?: unknown;
  readonly isSeasonPack?: unknown;
  readonly isBatch?: unknown;
}

const asParsed = (parsed: unknown): ParsedReleaseShape =>
  typeof parsed === 'object' && parsed !== null ? (parsed as ParsedReleaseShape) : {};

/**
 * Episode numbers a release names; anything that is not a number is ignored, never coerced.
 * Exported for the episode-list builder (T9.10): one defensive reader for both consumers.
 */
export const parsedEpisodes = (parsed: unknown): number[] => {
  const episodes = asParsed(parsed).episodes;
  return Array.isArray(episodes)
    ? episodes.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/** The numeric season a release names, or `null` when absent/garbage. Shared with T9.10. */
export const parsedSeason = (parsed: unknown): number | null => {
  const season = asParsed(parsed).season;
  return typeof season === 'number' && Number.isFinite(season) ? season : null;
};

const isPackOrBatch = (parsed: unknown): boolean => {
  const shape = asParsed(parsed);
  return shape.isSeasonPack === true || shape.isBatch === true;
};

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
  const scoped = (season === undefined ? episodes : episodes.filter((row) => row.season === season))
    .slice()
    .sort((left, right) => left.season - right.season || left.number - right.number);

  const totals = scoped.map(() => emptyTotals());
  let packs = 0;
  let unnumbered = 0;

  for (const release of releases) {
    const releaseSeason = parsedSeason(release.parsed);
    // A row that says it belongs to another season is not this season's coverage.
    if (season !== undefined && releaseSeason !== null && releaseSeason !== season) continue;

    if (isPackOrBatch(release.parsed)) {
      if (season !== undefined) packs += 1;
      continue;
    }

    const numbers = parsedEpisodes(release.parsed);
    if (numbers.length === 0) {
      if (season !== undefined) unnumbered += 1;
      continue;
    }

    scoped.forEach((episode, index) => {
      if (!numbers.includes(episode.number)) return;
      if (releaseSeason !== null && releaseSeason !== episode.season) return;
      const entry = totals[index];
      if (entry !== undefined) addRelease(entry, release);
    });
  }

  const coverageEpisodes: CoverageEpisodeDto[] = scoped.map((episode, index) => {
    const entry = totals[index] ?? emptyTotals();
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
    packs,
    unnumbered,
  };
};
