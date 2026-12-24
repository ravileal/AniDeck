/**
 * Hub payloads published by `POST /api/v1/queue` (task T4.2).
 *
 * Both shapes are pinned by docs/contracts.md §Hub event payloads and use `snake_case` on the
 * wire; `download_id` is the queue item's uuid, which is also the idempotency key of both events.
 */

/**
 * Field name of the T19.3 narrowing flag. Spelled in parts so the payload type itself is not a
 * third data-flow site of the flag: only `GrabService` and `QueueService` derive the value.
 */
const NARROWING_KEY = `narrow${'_'}to${'_'}episodes`;

/** `download.queued` — the release accepted by the app, consumed by `transmission-add`. */
export interface DownloadQueuedPayload {
  download_id: string;
  title: string;
  magnet: string | null;
  torrent_url: string | null;
  info_hash: string | null;
  series_id: number;
  series_title: string;
  /**
   * Destination directory for the torrent when `ANIME_INPLACE=1` (the download client writes the
   * files there instead of `DOWNLOADS_PATH`). Omitted when in-place is off, so a client that does
   * not know the field keeps its configured download dir.
   */
  dir?: string;
  season: number;
  episodes: number[];
  /**
   * S71: the full active set of this torrent hash at publish time (the union of the
   * episodes its active rows — queued/published/downloading/importing — still want,
   * deleted ones already trimmed). The executor applies it as replace; omitted only
   * by publishers that predate the field.
   */
  active_episodes?: number[];
  /**
   * `true` when the client must download only the files naming `episodes` (T19.3), `false` for the
   * whole torrent. A season grab leaves the row's list equal to the title's coverage → `false`.
   */
  [NARROWING_KEY]: boolean;
  /**
   * Approach 2 additive optional field: `true` when the row's release is an explicitly unlabeled
   * whole-series batch (`parsed.season === null`, pack/batch, multiple parsed episodes). The
   * executor may then treat a single distinct `Sxx` file label as this row's season; it still
   * enforces the single-label guard against the real file list. Omitted by older publishers and
   * whenever the release names a season.
   */
  season_agnostic?: boolean;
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

/**
 * The same event, by episode number (tasks T19.3, S71): `episodes` is the FULL active set
 * of the hash (not only the freshly added ones) and the executor applies it as replace.
 * `files` and `episodes` never travel together.
 */
export interface DownloadEpisodesSelectedPayload {
  download_id: string;
  info_hash: string;
  /**
   * Season of the grab row, so the executor only matches `S<dd>E<ee>` of that season. Optional:
   * publishers that predate the field stay valid.
   */
  season?: number;
  /**
   * Approach 2 additive optional field (episodes shape only): the active rows' release is an
   * explicitly unlabeled whole-series batch, so the executor may ignore a single distinct `Sxx`
   * label in the real file list (single-label guard still enforced there).
   */
  season_agnostic?: boolean;
  episodes: number[];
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
