/**
 * Transmission RPC port (task T9.20).
 *
 * The api only *reads* the file list of a torrent; the actual selection is published as
 * `download.files-selected` and applied by the executor, so a slow or unreachable download client
 * never blocks the request path. `selectFiles` exists for the adapter's tests and for the day the
 * api needs a synchronous write — the routes below do not use it.
 */

/** DI token; inject with `@Inject(TRANSMISSION_PORT)`. */
export const TRANSMISSION_PORT = 'ANIME_TRACKER_TRANSMISSION_PORT';

/**
 * One file of a torrent. `wanted` comes from `fileStats`, which Transmission keeps index-aligned
 * with `files` (Transmission 4.x has no `wanted` inside `files` itself).
 */
export interface TorrentFile {
  /** 0-based index of the file inside the torrent. */
  index: number;
  name: string;
  size: number;
  bytesCompleted: number;
  wanted: boolean;
}

export interface TransmissionPort {
  /** Files of the torrent with this infohash; `[]` when the client does not have it. */
  listFiles(infoHash: string): Promise<TorrentFile[]>;
  /** `wanted` = indices to download; every other index is marked unwanted. */
  selectFiles(infoHash: string, wanted: readonly number[]): Promise<void>;
}
