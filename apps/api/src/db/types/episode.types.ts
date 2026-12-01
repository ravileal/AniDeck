/**
 * How the file reached the library (docs/contracts.md §Import contract).
 *
 * `copy`/`hardlink` mean the importer placed it; `none` means it was already where it belongs — the
 * in-place import and the library scan, which only records what is on disk. Declared here instead of
 * importing `PlacementMethod` from the importer because persistence must not depend on the fs layer;
 * the two unions are kept in step by the compiler at the one place they meet (`ImporterService`).
 */
export type EpisodeFileMethod = 'copy' | 'hardlink' | 'none';

export interface EpisodeFile {
  id: number;
  episodeId: number;
  path: string;
  /** The torrent's own name for the file, when the row was imported by the api (T25.3). */
  sourcePath?: string | null;
  /** `null` for rows written before the column existed; nothing backfills it. */
  method?: EpisodeFileMethod | null;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

export interface NewEpisodeFile {
  episodeId: number;
  /** Where the importer put the file (the library path). */
  path: string;
  /** The name the torrent carries for that same file, relative to its download dir (T25.3). */
  sourcePath?: string | null;
  /** `none` when nothing was moved (in-place import, library scan); omitted keeps it unknown. */
  method?: EpisodeFileMethod | null;
  size: number;
  quality?: string | null;
  releaseGroup?: string | null;
  importedAt?: string;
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
   * The user's own "assistido" marker (T45). Independent of `hasFile` on purpose: an episode with
   * no file at all can still be watched, and the flag is never derived from a download.
   * Optional only so fixtures written before the column existed stay valid; the repository always
   * answers a boolean.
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
