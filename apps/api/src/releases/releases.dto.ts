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
  seeders: number;
  category: string | null;
  parsed: ParsedRelease;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /** ISO-8601 UTC with milliseconds, exactly as stored (contracts §HTTP conventions). */
  fetchedAt: string;
}
