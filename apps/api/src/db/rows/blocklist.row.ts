/** One row of `blocklist`; `id` is the autoincrement the insert omits. */
export interface BlocklistRow {
  id: number;
  info_hash: string;
  series_id: number;
  release_id: number | null;
  reason: string;
  created_at: string;
}
