/**
 * How the file reached the library (docs/contracts.md §Import contract): `copy`/`hardlink` when the
 * importer placed it, `none` when it was already where it belongs (in-place import, library scan).
 * Declared here instead of importing `PlacementMethod` because persistence must not depend on the fs
 * layer; the compiler keeps the two unions in step where they meet (`ImporterService`).
 */
export type EpisodeFileMethod = 'copy' | 'hardlink' | 'none';

/**
 * The playback truth of one library file (spec 58). `no_file` is derived from the file row/disk,
 * never stored; `unverified` is the absence of a successful/failed probe (legacy rows, scan, import
 * before the player answered). Only `ready` means the player verified the file can be opened.
 */
export type EpisodePlaybackState = 'no_file' | 'unverified' | 'player_unavailable' | 'ready';

/** Why a library file's playback is not ready (or why the file row points at nothing). */
export type EpisodePlaybackReason = 'player_unreachable' | 'player_refused' | 'file_missing';

/** Persisted states of `episode_files.playback_state`; `no_file` never reaches the column. */
export type EpisodeFilePlaybackState = Exclude<EpisodePlaybackState, 'no_file'>;

/** The persisted verdict plus the identity snapshot it was recorded against (spec 58). */
export interface EpisodeFilePlayback {
  state: EpisodeFilePlaybackState;
  reason: EpisodePlaybackReason | null;
  /** Canonical path of the file the verdict belongs to; null when never verified. */
  path: string | null;
  /** File size in bytes at probe time; null when never verified. */
  size: number | null;
  /** `mtimeMs` at probe time; null when never verified. */
  mtimeMs: number | null;
}

export interface EpisodeFile {
  id: number;
  episodeId: number;
  path: string;
  /** The torrent's own name for the file, when the row was imported by the api (T25.3). */
  sourcePath?: string | null;
  /** `null` for rows written before the column existed; nothing backfills it. */
  method?: EpisodeFileMethod | null;
  /** The queue row that imported this file (T65); `null` when unknown, which is never removed. */
  queueItemId?: string | null;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
  /**
   * Persisted playback verdict (spec 58). Optional in the domain type only so fixtures built
   * before the column stay valid; the repository always answers the record (unverified default).
   */
  playback?: EpisodeFilePlayback;
}

export interface NewEpisodeFile {
  episodeId: number;
  path: string;
  /** The name the torrent carries for that same file, relative to its download dir (T25.3). */
  sourcePath?: string | null;
  /** `none` when nothing was moved (in-place import, library scan); omitted keeps it unknown. */
  method?: EpisodeFileMethod | null;
  /** The queue row importing it (T65); omitted leaves the origin unknown. */
  queueItemId?: string | null;
  size: number;
  quality?: string | null;
  releaseGroup?: string | null;
  importedAt?: string;
  /** Verdict recorded with the import/replacement (spec 58); omitted stores `unverified`. */
  playback?: EpisodeFilePlayback | null;
}

export interface Episode {
  id: number;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  /**
   * The user's own "assistido" marker (T45). Independent of `hasFile`: an episode with no file can
   * still be watched, and the flag is never derived from a download. Optional only so fixtures
   * written before the column existed stay valid; the repository always answers a boolean.
   */
  watched?: boolean;
  /** One file per episode today; the nullable shape matches `EpisodeDTO.file`. */
  file: EpisodeFile | null;
}

export interface NewEpisode {
  season?: number;
  number: number;
  title?: string | null;
  airDate?: string | null;
  monitored?: boolean;
}

export interface EpisodeFilter {
  season?: number;
  monitored?: boolean;
}

/**
 * Where playback of one episode stopped (T37 F5). Stored per episode, derived on read: `watched`
 * lives in the DTO, never in the row, so the 15% threshold can change without a migration.
 */
export interface EpisodeProgress {
  episodeId: number;
  /** Seconds already played, as the player reported them (fractional). */
  positionSeconds: number;
  /** Length of the file the player reported, in seconds; always `> 0` once stored. */
  durationSeconds: number;
  /** ISO-8601 UTC of the report that wrote the row. */
  updatedAt: string;
}

export interface NewEpisodeProgress {
  episodeId: number;
  positionSeconds: number;
  durationSeconds: number;
  /** Defaults to now; the player's report carries no clock of its own. */
  updatedAt?: string;
}
