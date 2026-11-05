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

export interface FileRemovedPayload {
  event: 'EpisodeFileDelete';
  title: string;
  series_id: number;
  season: number;
  episodes: number[];
  path: string;
  /**
   * The torrent that produced the removed file, lower-case. Nullable because the Sonarr
   * `EpisodeFileDelete` payload has no hash; the executor skips the torrent removal when it is
   * absent instead of failing and making the hub retry forever.
   */
  info_hash: string | null;
  /** Queue row of that torrent (its uuid), or null when no row covers the episode. */
  download_id: string | null;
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
