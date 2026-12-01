/** The stored columns of `download_swaps` (T28.3); the feed adds the two its joins derive. */
export interface DownloadSwapRecordRow {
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
}
