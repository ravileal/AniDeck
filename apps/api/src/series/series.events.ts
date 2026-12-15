/**
 * Hub payloads published by the tracking endpoints (task T2.2).
 *
 * `media.added` and `series.removed` are pinned by docs/contracts.md §Hub event payloads. The
 * `file.removed` payload follows the existing Sonarr-derived `EpisodeFileDelete` shape the hub
 * routes today (plan §5: "existing shapes"), so downstream subscribers keep receiving the fields
 * they already read.
 */

export interface MediaAddedPayload {
  event: 'SeriesAdd';
  title: string;
  series_id: number;
  anilist_id: number;
  path: string;
}

/**
 * What the executor must do with the torrent once a library file is gone (T25.3).
 *
 * `keep` means the pack still has files in the library, so the executor only drops this file from
 * the selection and leaves the torrent running; `remove` means nothing the torrent produced is left
 * in the library, so the client may drop it (and its local data).
 */
export type TorrentAction = 'keep' | 'remove';

export interface FileRemovedPayload {
  event: 'EpisodeFileDelete';
  title: string;
  series_id: number;
  season: number;
  episodes: number[];
  path: string;
  /**
   * The torrent's own name for that file, relative to the download dir (T25.3). The library path is
   * a renamed copy, so `keep` cannot match the client's file list against `path`; this is the key it
   * unselects. Null for rows imported before T25.3, or when the file did not come from a torrent we
   * recorded — the executor then falls back to the basename of `path`.
   */
  torrent_path: string | null;
  /**
   * The torrent that produced the removed file, lower-case. Nullable because the Sonarr
   * `EpisodeFileDelete` payload has no hash; the executor skips the torrent removal when it is
   * absent instead of failing and making the hub retry forever.
   */
  info_hash: string | null;
  /** Queue row of that torrent (its uuid), or null when no row covers the episode. */
  download_id: string | null;
  /**
   * Pack-aware verdict of the delete (T25.3). A season pack backs several episodes, so removing one
   * file must not take the whole torrent down: `keep` tells the executor to deselect the file only,
   * while `remove` (the last surviving file, or an event with no hash) drops the torrent.
   */
  torrent_action: TorrentAction;
  /**
   * Whether dropping the torrent may also delete its local data (spec 50). An episode delete (and
   * a queue cancel) always publish `false`, even on `remove`: the file was already unlinked by
   * name and the rest of a pack stays on disk as cache for the next grab. A series delete
   * publishes `true` only on the last `remove` of each hash — the whole series is going away, so
   * its payloads go with it. The hub schema carries the field as optional so payloads written
   * before it existed still validate; every payload this api publishes now sets it.
   */
  torrent_delete_data: boolean;
}

export interface SeriesRemovedPayload {
  event: 'SeriesDelete';
  title: string;
  series_id: number;
  path: string;
  deleted_files: boolean;
}

/** Idempotency keys from docs/contracts.md §Hub event payloads. */
export const mediaAddedKey = (seriesId: number): string => `series:${seriesId}:added`;
export const seriesRemovedKey = (seriesId: number): string => `series:${seriesId}:removed`;
/** `file.removed` has no contract key; the file row id is stable for a single delete action. */
export const fileRemovedKey = (fileId: number): string => `file:${fileId}:removed`;
