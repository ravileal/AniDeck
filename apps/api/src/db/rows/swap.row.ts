import { parseNumberArray } from '../codec.js';
import type { DownloadSwap } from '../types.js';
import { parseNullableObject } from './json-columns.js';
import { withDefault } from './row-values.js';
import type { DownloadSwapRecordRow } from './swap-record.row.js';

/** One row of the swap feed: the stored columns plus the two columns its joins derive. */
export interface DownloadSwapRow extends DownloadSwapRecordRow {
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
