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
  /**
   * Removes the torrent from the client, optionally deleting the payload it wrote (T25.1). A
   * torrent the client no longer has is **not** an error: the payload is gone either way.
   */
  removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void>;
  /**
   * `torrent-stop` (T43): pauses the transfer without removing anything. A torrent the client does
   * not have (yet) is **not** an error — the queue row is `queued` until the executor adds it, and
   * the stop then has nothing to stop. A client that cannot answer still throws, because that is
   * the one case where the row must not claim it was paused.
   */
  stopTorrent(infoHash: string): Promise<void>;
  /** `torrent-start` (T43): the other half of a pause; also a no-op for an unknown torrent. */
  startTorrent(infoHash: string): Promise<void>;
  /**
   * `queue-move-top`: puts the torrent at the front of the client's download queue. A torrent the
   * client does not hold (yet) answers `false` and is not an error — the row is still `queued`.
   */
  moveToTop(infoHash: string): Promise<boolean>;
}
