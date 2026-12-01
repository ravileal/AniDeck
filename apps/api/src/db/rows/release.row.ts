import { parseObject, parseStringArray, parseVerdict } from '../codec.js';
import type { ParsedReleaseData, Release, ReleaseVerdict } from '../types.js';

export interface ReleaseRow {
  id: number;
  series_id: number;
  indexer: string;
  title: string;
  guid: string;
  info_hash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1). */
  seeders: number | null;
  category: string | null;
  parsed: string;
  score: number;
  verdict: ReleaseVerdict;
  rejected_reason: string | null;
  reasons: string;
  published_at: string | null;
  fetched_at: string;
}

export const mapRelease = (row: ReleaseRow): Release => ({
  id: row.id,
  seriesId: row.series_id,
  indexer: row.indexer,
  title: row.title,
  guid: row.guid,
  infoHash: row.info_hash,
  size: row.size,
  seeders: row.seeders,
  category: row.category,
  parsed: parseObject(row.parsed) as ParsedReleaseData,
  score: row.score,
  verdict: parseVerdict(row.verdict),
  rejectedReason: row.rejected_reason,
  reasons: parseStringArray(row.reasons),
  publishedAt: row.published_at,
  fetchedAt: row.fetched_at,
});
