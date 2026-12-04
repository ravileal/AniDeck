/**
 * Answer of `DELETE /api/v1/series/:id` (T49, extended by T96).
 *
 * `deletedFiles` is the count the library screen prints; the other three name what the same call did
 * on the download side, so a client that refused to drop a torrent is visible instead of silent.
 * Always `0`/empty when `deleteFiles=false` — the default leaves every file on disk.
 */
export interface RemoveSeriesResultDTO {
  /** Library files the removal actually unlinked. */
  deletedFiles: number;
  /** Torrent payload copies unlinked below `DOWNLOADS_PATH` (T96). */
  deletedPayloads: number;
  /** Lower-case infohashes the client confirmed it dropped (T96). */
  torrentsRemoved: string[];
  /** Torrents that stayed in the client, with the reason the api saw (T96). */
  torrentsFailed: { infoHash: string; error: string }[];
}
