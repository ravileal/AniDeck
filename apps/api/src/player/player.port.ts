import type { PlayerFileVerdict } from './player.failures.js';

/**
 * Player (liveplay) port — task T36 frente B.
 *
 * The api never talks to the torrent client or to ffmpeg: the player service of the media-stack
 * owns both, and this port is the only surface the tracker needs from it. Keeping it an interface
 * (with the HTTP adapter in `player.client.ts`) is what lets the playback specs run with fakes and
 * no network, as the task requires.
 *
 * Three player routes are in the contract (docs/contracts.md §Playback):
 *   GET  /api/torrents                              → the live torrent list (percentDone + files)
 *   GET  /api/torrents/{hash}/{index}/subtitle-info  → the segmenter's own probe
 *   POST /api/torrents/{hash}/{index}/translate      → live pt-BR for that pair (idempotent)
 *
 * `PLAYBACK_TRANSLATION_PORT` is the second, permanent path: when playback starts on a file with no
 * PT-BR track, the api queues a translation job in the control plane for the next play.
 *
 * The failure vocabulary (what each non-2xx answer means, and the per-file verdict) lives in
 * `player.failures.ts` and is re-exported here: consumers keep importing it from the port.
 */
export * from './player.failures.js';

/** DI token; inject with `@Inject(PLAYER_PORT)`. */
export const PLAYER_PORT = 'ANIDECK_PLAYER_PORT';

/** DI token of the file-verdict store; inject with `@Inject(PLAYER_FILE_VERDICTS)` (T47). */
export const PLAYER_FILE_VERDICTS = 'ANIDECK_PLAYER_FILE_VERDICTS';

/**
 * DI token of the player session port; inject with `@Inject(PLAYER_SESSION_PORT)` (T52).
 *
 * The delete of a library file has a third side beside the database and the disk: the copy the
 * player keeps of that file (its own session and cached HLS segments). This port is the only way
 * the api can ask for it to go away, and it is deliberately best-effort — see
 * `PlayerSessionPort.releaseSessions`.
 */
export const PLAYER_SESSION_PORT = 'ANIDECK_PLAYER_SESSION_PORT';

/** DI token of the permanent-translation dispatcher; inject with `@Inject(PLAYBACK_TRANSLATION_PORT)`. */
export const PLAYBACK_TRANSLATION_PORT = 'ANIDECK_PLAYBACK_TRANSLATION_PORT';

/** One file of a played torrent, exactly as the player reports it (Transmission's own field names). */
export interface PlayerFile {
  /** 0-based position inside the torrent — the `{index}` every player route takes. */
  index: number;
  /** Path inside the torrent (`[SubsPlease] Show - 03 (1080p).mkv`). */
  name: string;
  length: number;
  bytesCompleted: number;
}

export interface PlayerTorrent {
  /** Lower-case infohash, as the player keys everything. */
  hash: string;
  name: string;
  /** 0..1; `< 1` is the live-download window the playback route exists for. */
  percentDone: number;
  files: PlayerFile[];
}

export interface PlayerSubtitleTrack {
  /** Absolute stream index inside the container (what the player's own routes take). */
  index: number;
  lang: string;
  title: string;
  /** `true` when the track carries text the segmenter can translate (image tracks cannot). */
  text: boolean;
  /** The engine's own pick for the track the player must start on (T41). */
  default?: boolean;
}

export interface PlayerSubtitleInfo {
  tracks: PlayerSubtitleTrack[];
  /** A pt-BR track already sits in the file — playback serves it as is. */
  ptbr: boolean;
  source: 'embedded' | 'none';
  /**
   * Zero-based position of the engine's default track inside `tracks`, or `null` when the file has
   * none (T41). This is the ordinal the bundle selects; `defaultIndex` is the same track's absolute
   * stream index and `defaultLang` its language tag.
   */
  defaultOrdinal?: number | null;
  defaultIndex?: number | null;
  defaultLang?: string;
  /** The engine's own "this file needs a translation" verdict (never a substitute for `ptbr`). */
  translate?: boolean;
}

/** Answer of `POST …/translate` when the player accepted the pair. */
export interface LiveTranslation {
  enabled: boolean;
  /** e.g. `index_vtt_pt.m3u8`, reported for logs; the api always plays `master.m3u8`. */
  playlist: string | null;
}

/**
 * The per-file player verdict (T47).
 *
 * `verifyLibraryFile` is the probe the importer runs after placing the bytes and the retry the
 * series screen triggers — it answers and *remembers* the verdict. `verdictFor` is what the episode
 * list reads, once per row and without touching the network, so a card can never paint "pronto" for
 * a file whose last probe failed. `forgetFiles` is the delete path: the verdict of a file that no
 * longer exists must not survive the removal.
 */
export interface PlayerFileVerdictPort {
  /**
   * Probes a library file and returns its verdict, or `null` when no judgment was possible (the
   * stack has no player / no public playback URL). The caller owns persisting it where needed;
   * `file_missing` is a verdict about the file, not a player failure.
   */
  verifyLibraryFile(path: string): Promise<PlayerFileVerdict | null>;
  /** The remembered verdict of a path, or `null` when it was never probed / the file changed. */
  verdictFor(path: string): PlayerFileVerdict | null;
  /** Drops the verdict and the cached probe of the paths a delete just removed. */
  forgetFiles(paths: readonly (string | null | undefined)[]): Promise<void>;
}

export interface PlayerPort {
  /** `GET /api/torrents`; throws `PlayerUnreachableError`. */
  listTorrents(): Promise<PlayerTorrent[]>;
  /**
   * `POST /api/torrents` — hand the player a magnet (T37 F6 S3).
   *
   * `true` only when the player answered 2xx; a 400 (a magnet it refuses), a 401 and a transport
   * error are all `false`, and this method never throws. It is also the slowest call in the api:
   * the player waits for metadata before answering, which is why the adapter bounds it with its
   * own short timeout and the caller re-reads the list before deciding the add did not land.
   */
  addTorrent(magnet: string): Promise<boolean>;
  /** Throws `PlayerUnreachableError`, or `PlayerUnknownTorrentError` on a 404. */
  subtitleInfo(hash: string, index: number): Promise<PlayerSubtitleInfo>;
  /**
   * `GET /api/local/subtitle-info?ref=<base64url>` — the same probe for a library file (T41).
   *
   * The ref is the absolute path in base64url (`libraryRef`), the same value `/hls/local/…` takes.
   * The player answers the identical `{tracks,ptbr,default,…}` shape, so a library file can carry a
   * subtitle verdict instead of the blind `{state:"none"}` it used to answer.
   */
  localSubtitleInfo(ref: string): Promise<PlayerSubtitleInfo>;
  /**
   * `POST …/translate`. `null` means the player refused (409 no text track, 503 probe pending, or a
   * transport error) — a live subtitle that cannot be switched on never fails the playback.
   */
  enableLiveTranslation(hash: string, index: number): Promise<LiveTranslation | null>;
  /**
   * `DELETE /api/local/session?ref=<base64url>` — stop the player's session of a library file and
   * drop its cached HLS segments (T52).
   *
   * `true` only when the player confirmed it (2xx). A player that does not know the route (404), one
   * that answers an error and one that does not answer at all are all `false`, and this method never
   * throws: the delete of a library file must not fail because the player could not be told.
   */
  stopLibrarySession(ref: string): Promise<boolean>;
  /**
   * `DELETE /api/torrents/{hash}/{index}/purge` — drop the player's cached thumbnails of one
   * torrent file (spec 49).
   *
   * `true` only when the player confirmed it (2xx). Same never-throws rule as
   * `stopLibrarySession`: the episode delete keeps a refused purge pending instead of failing.
   */
  purgeTorrentIndex(hash: string, index: number): Promise<boolean>;
}

/** What became of one delete's request to drop the player's copy of the removed files (T52). */
export interface PlayerSessionRelease {
  /** Refs the player confirmed it stopped. */
  stopped: number;
  /** Refs the player could not be told about; retried on the next cycle. */
  pending: number;
  /** `true` when at least one ref is still pending after the attempt. */
  incomplete: boolean;
}

/**
 * The player's own copy of a library file (T52).
 *
 * Deleting an episode used to be two-sided — disk and database — while the player kept its session
 * and cached segments, so "play" still started the file the user had just deleted. This port is the
 * third side: `releaseSessions` tells the player to forget the copy, and it **never throws**.
 *
 * A player that is down is not a failed delete: the paths stay pending in memory and the next cycle
 * (the next delete, the next playback read) retries them. What the api must never do is claim the
 * removal is complete — and it cannot, because the episode has no file row and `…/playback` refuses
 * it whatever the player still caches.
 */
export interface PlayerSessionPort {
  /**
   * Stops the player's session (and cached HLS) of the library files a delete just removed.
   *
   * `paths` are the recorded `episode_files` paths (and their `source_path`), not refs: the adapter
   * builds the ref and validates the path against `LIBRARY_PATH`. Returns what the player answered
   * plus the number of refs still pending, and never throws.
   */
  releaseSessions(paths: readonly (string | null | undefined)[]): Promise<PlayerSessionRelease>;
  /**
   * Purges the player's thumbnails of one torrent file of a deleted episode (spec 49).
   *
   * `true` only when the player confirmed it. A refusal stays in the same persisted pending set as
   * the session stops, and `retryPendingSessions` retries it; never throws.
   */
  purgeTorrentIndex(infoHash: string, index: number): Promise<boolean>;
  /**
   * Retries the stops an unreachable player refused, and answers how many are still pending.
   * Called by the delete flow and by the playback reads, which is what "the next cycle" means on a
   * stack where nothing polls.
   */
  retryPendingSessions(): Promise<number>;
}

/** What the permanent translation path needs to name one library file. */
export interface TranslationRequest {
  downloadId: string;
  seriesId: number;
  season: number;
  /** The episode the file sits on; the translator records its answer against it. */
  episode: number;
  /** Absolute library path of the file. */
  path: string;
  /**
   * Series title carried by the playback request. Informational: the control plane works from
   * `path`, and the queue route (which has no series join) sends an empty string rather than
   * guessing.
   */
  title: string;
  /** revisão da última entrega (status@at) ou 'none'. */
  revision: string;
}

/**
 * The permanent translation path (playback request → translation job → `subtitle.status`), best
 * effort: `false` when the job could not be queued or prioritized. Playback keeps working either
 * way.
 */
export interface TranslationDispatcherPort {
  request(request: TranslationRequest): Promise<boolean>;
}
