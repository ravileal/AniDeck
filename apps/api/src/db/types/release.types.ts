import type { ReleaseVerdict } from './states.js';

/**
 * Parsed release metadata (`releases.parsed`). The concrete shape belongs to the parser (T3.3);
 * the repository only guarantees it round-trips as JSON, so it is intentionally opaque here.
 */
export type ParsedReleaseData = Record<string, unknown>;

export interface Release {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /**
   * The count the indexer reported, or `null` when its feed carries none (T23.1). `0` is a measured
   * dead torrent; `null` is unknown and is **not** dead.
   */
  seeders: number | null;
  category: string | null;
  parsed: ParsedReleaseData;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /** The feed's release date as ISO-8601 UTC, or `null` for a row persisted before T9.17. */
  publishedAt: string | null;
  fetchedAt: string;
}

export interface NewRelease {
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash?: string | null;
  size: number;
  /** Verbatim from the feed, `null` included: unknown is not zero (T23.1). */
  seeders?: number | null;
  category?: string | null;
  parsed?: ParsedReleaseData;
  score?: number;
  verdict?: ReleaseVerdict;
  rejectedReason?: string | null;
  reasons?: string[];
  /** Indexer-parsed feed date; the service converts the parsed `Date` to its ISO string. */
  publishedAt?: string | null;
  fetchedAt?: string;
}

/**
 * The repriced tuple of one stored row (T18.6). Deliberately narrower than `NewRelease`: the
 * reprice pass rewrites what a rule generation decides — `parsed`, `score`, `verdict`,
 * `rejected_reason` and `reasons` — and nothing the feed owns (title, seeders, size, category) or
 * the TTL/tiebreak clock (`fetched_at`).
 */
export interface ReleasePriceUpdate {
  id: number;
  parsed: ParsedReleaseData;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
}
