/**
 * Transmission RPC port (task T9.20).
 *
 * The api only *reads* the client: the file list of a torrent for the selection and the list of
 * torrents it holds for the queue reconcile (T-orphan). The selection itself is published as
 * `download.files-selected` and applied by the executor, so a slow or unreachable download client
 * never blocks the request path.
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
  /** `hashString` of every torrent the client holds; `[]` is an answer, a throw is not (T-orphan). */
  listTorrentHashes(): Promise<string[]>;
  /** `wanted` = indices to download; every other index is marked unwanted. */
  selectFiles(infoHash: string, wanted: readonly number[]): Promise<void>;
  /** Removes the torrent and, optionally, the payload it wrote; an unknown torrent is no error. */
  removeTorrent(infoHash: string, deleteLocalData: boolean): Promise<void>;
  /**
   * `torrent-stop` (T43): pauses the transfer without removing anything. A torrent the client does
   * not have (yet) is **not** an error — the row is `queued` until the executor adds it. A client
   * that cannot answer still throws: that is the case where the row must not claim a pause.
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
