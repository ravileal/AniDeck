import type { ParsedRelease } from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import type { ReleaseDto } from './releases.dto.js';

/**
 * Domain → DTO mapping for the releases endpoint (task T9.1).
 *
 * `parsed` is returned as a plain object (never a JSON string) and `fetchedAt` is passed through
 * untouched, so the ISO-8601 string the repository stored is what the web UI receives.
 *
 * The assertion is safe by the T1.1 contract: `releases.parsed` only ever holds the output of
 * `parseRelease`, which the repository round-trips through JSON.
 */
export const toReleaseDto = (
  release: Release,
  file: string | null = null,
  fileSize: number | null = null,
): ReleaseDto => ({
  id: release.id,
  seriesId: release.seriesId,
  indexer: release.indexer,
  title: release.title,
  guid: release.guid,
  infoHash: release.infoHash,
  size: release.size,
  seeders: release.seeders,
  category: release.category,
  parsed: release.parsed as unknown as ParsedRelease,
  score: release.score,
  verdict: release.verdict,
  rejectedReason: release.rejectedReason,
  reasons: [...release.reasons],
  file,
  fileSize,
  publishedAt: release.publishedAt,
  fetchedAt: release.fetchedAt,
});
