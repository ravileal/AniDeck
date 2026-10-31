/**
 * Hub payloads published by `POST /api/v1/queue` (task T4.2).
 *
 * Both shapes are pinned by docs/contracts.md §Hub event payloads and use `snake_case` on the
 * wire; `download_id` is the queue item's uuid, which is also the idempotency key of both events.
 */

/** `download.queued` — the release accepted by the app, consumed by `transmission-add`. */
export interface DownloadQueuedPayload {
  download_id: string;
  title: string;
  magnet: string | null;
  torrent_url: string | null;
  info_hash: string | null;
  series_id: number;
  series_title: string;
  season: number;
  episodes: number[];
  indexer: string;
  size: number;
  quality: string | null;
}

/**
 * `download.files-selected` — the user picked which files of a torrent pack should download
 * (task T9.20). `files` are 0-based indices, ascending; the executor applies them in Transmission.
 */
export interface DownloadFilesSelectedPayload {
  download_id: string;
  info_hash: string;
  files: number[];
}

/** `episode.grabbed` — Sonarr-shaped grab notification published right after the queue event. */
export interface EpisodeGrabbedPayload {
  event: 'Grab';
  title: string;
  series_id: number;
  season: number;
  episodes: number[];
  download_id: string;
  path: null;
}
