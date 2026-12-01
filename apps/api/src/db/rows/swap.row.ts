import { parseNumberArray } from '../codec.js';
import type { DownloadSwap } from '../types.js';
import { parseNullableObject } from './json-columns.js';
import { withDefault } from './row-values.js';

/** One row of `download_swaps` (T28.3). */
export interface DownloadSwapRow {
  id: string;
  download_id: string;
  next_download_id: string | null;
  series_id: number;
  season: number;
  episodes: string;
  from_info_hash: string | null;
  from_title: string;
  from_indexer: string | null;
  to_info_hash: string | null;
  to_title: string | null;
  to_indexer: string | null;
  reason: string;
  details: string | null;
  created_at: string;
  /** `COALESCE(queue_items.chain_id, queue_items.id)` from the join; `NULL` when the row is gone. */
  chain_id: string | null;
  series_title: string;
}

export const mapDownloadSwap = (row: DownloadSwapRow): DownloadSwap => ({
  id: row.id,
  downloadId: row.download_id,
  nextDownloadId: row.next_download_id,
  seriesId: row.series_id,
  seriesTitle: row.series_title,
  season: row.season,
  episodes: parseNumberArray(row.episodes),
  fromInfoHash: row.from_info_hash,
  fromTitle: row.from_title,
  fromIndexer: row.from_indexer,
  toInfoHash: row.to_info_hash,
  toTitle: row.to_title,
  toIndexer: row.to_indexer,
  reason: row.reason,
  details: parseNullableObject(row.details),
  createdAt: row.created_at,
  chainId: withDefault(row.chain_id, row.download_id),
});
