import type { ReleaseVerdict, SubtitleVerdict } from './core';

/**
 * A stored release and the parser fields the scorer reads (`ReleaseDTO.parsed`, T3.3).
 */

/** `ReleaseDTO.parsed` (T3.3 parser fields). */
export interface ParsedReleaseDTO {
  resolution: '480p' | '720p' | '1080p' | '2160p' | null;
  source: 'BD' | 'WEB' | 'TV' | 'DVD' | null;
  codec: 'h264' | 'h265' | 'av1' | null;
  audio: ('jpn' | 'eng' | 'ptbr' | 'multi')[];
  group: string | null;
  season: number | null;
  episodes: number[];
  isSeasonPack: boolean;
  isBatch: boolean;
  version: number;
  subs: SubtitleVerdict;
  confidence: number;
}

/** `ReleaseDTO`. */
export interface ReleaseDTO {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1); `0` means dead. */
  seeders: number | null;
  category: string | null;
  parsed: ParsedReleaseDTO;
  score: number;
  verdict: ReleaseVerdict;
  rejectedReason: string | null;
  reasons: string[];
  /**
   * The file this release fetches for the requested episode (task T20.1): named only for a
   * multi-episode row whose page names exactly one file; `null` everywhere else.
   */
  file?: string | null;
  /** Size in bytes of `file` (T22.2); `null` unless the row names a file with a known size. */
  fileSize?: number | null;
  /** The feed's release date (ISO-8601 UTC), or `null` when the indexer sent none. */
  publishedAt: string | null;
  fetchedAt: string;
}
