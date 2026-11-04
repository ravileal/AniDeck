import type { ParsedRelease } from '@ravileal/anime-tracker-indexers';
import type { ReleaseVerdict } from '../db/types.js';

/**
 * Response shape of `GET /api/v1/series/:id/releases` (task T9.1).
 *
 * Mirrors `ReleaseDTO` in docs/contracts.md field for field. The repository stores `parsed`
 * opaquely (it only guarantees the parser output round-trips as JSON), so the DTO re-states the
 * parser's shape without re-implementing it.
 */
export interface ReleaseDto {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no count: unknown, kept distinct from `0` (T23.1). */
  seeders: number | null;
  category: string | null;
  parsed: ParsedRelease;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /**
   * The file this release would fetch for the requested episode (T20.1), named only when the query
   * carried `episode`, the row covers several episodes and its release page names exactly one file.
   * `null` for a series-level read, a single-episode row, an unread page or an ambiguous page.
   */
  file?: string | null;
  /**
   * Size in bytes of `file` as the release page states it (T22.2); `null` unless the row names a
   * file and the page carries that file's size.
   */
  fileSize?: number | null;
  /** The feed's release date (ISO-8601 UTC), or `null` when the indexer did not send one. */
  publishedAt: string | null;
  /** ISO-8601 UTC with milliseconds, exactly as stored (contracts §HTTP conventions). */
  fetchedAt: string;
}

/** One episode row of `GET /api/v1/series/:id/releases/coverage` (task T9.9). */
export interface CoverageEpisodeDto {
  episode: number;
  releaseCount: number;
  acceptedCount: number;
  bestScore: number | null;
  hasFile: boolean;
}

/**
 * Response shape of `GET /api/v1/series/:id/releases/coverage`.
 *
 * `season` echoes the requested season, or `null` when the request covered every season; `packs`
 * and `unnumbered` are only counted for a season request (they are `0` otherwise).
 */
export interface CoverageDto {
  seriesId: number;
  season: number | null;
  episodes: CoverageEpisodeDto[];
  packs: number;
  unnumbered: number;
}
