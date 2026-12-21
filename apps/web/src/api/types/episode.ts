import type { QueuePhase, QueueState } from './core';
import type { ReleaseVerdict } from './core';

/** The episode resource: the row, its file, the player's verdict and the queue row behind it. */

/** `EpisodeFileDTO`. */
export interface EpisodeFileDTO {
  id: number;
  episodeId: number;
  path: string;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

/** `EpisodeDTO.status` — what the tracker has done with the episode (tasks T9.17, T20.1). */
export type EpisodeStatus =
  'imported' | 'downloading' | 'failed' | 'ready' | 'upcoming' | 'untracked';

/**
 * T47 + spec 58 — "sem arquivo" · "sem verdict" · "arquivo no lugar, player não respondeu" ·
 * "pronto".
 *
 * The api persists the player verdict per file (path/size/mtime identity) and derives it per row;
 * absence of a verdict, a replaced file or a failed probe is never `ready`. Only `ready` means the
 * player proved it can open the file.
 */
export type EpisodePlayerState = 'no_file' | 'unverified' | 'player_unavailable' | 'ready';

/** Why the player could not open the file (`EpisodeDTO.playback.reason`). */
export type EpisodePlayerProbeReason = 'player_unreachable' | 'player_refused' | 'file_missing';

/** `EpisodeDTO.playback` (T47 + spec 58). */
export interface EpisodePlayerDTO {
  state: EpisodePlayerState;
  reason: EpisodePlayerProbeReason | null;
}

/** The queue row covering an episode, as the row offers an action for it (task T20.1). */
export interface EpisodeDownloadRefDTO {
  queueItemId: string;
  state: QueueState;
  /** The torrent the row added to the client — the live progress joins on it; `null` while none (T25.1). */
  infoHash: string | null;
  /** The row's phase (T71), derived by the api — never absent from a served answer. */
  phase: QueuePhase;
  /** Why the player's preparation failed (`player_unavailable`, …), or `null`. */
  prepareError: string | null;
  /** Why the download ended (`hub_unavailable`, …), or `null` (T85). */
  lastError: string | null;
  /** ISO-8601 UTC when the user jumped this download to the front; `null` otherwise. */
  jumpedAt: string | null;
}

/** Where playback stopped for one episode (T37 F5); `watched` is the api's verdict, never recomputed. */
export interface EpisodeProgressDTO {
  positionSeconds: number;
  durationSeconds: number;
  watched: boolean;
}

/** Where the episode sits inside the pack its covering download names (task T9.17). */
export interface EpisodePackDTO {
  /** 1-based position inside `episodes`, ascending. */
  position: number;
  total: number;
}

/** `EpisodeDTO`; `file` is `null`/absent until the importer places it. */
export interface EpisodeDTO {
  /** Persisted row id, or `null` for a synthetic row derived from releases (task T9.10). */
  id: number | null;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  /** Persisted date, else AniList's schedule, else the release date behind the download. */
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  /**
   * `true` when the episode's air date is known and has passed (api `isAired`). Independent of
   * `monitored`: an unmonitored series must still tell a released episode from a future one.
   */
  aired: boolean;
  file: EpisodeFileDTO | null;
  status: EpisodeStatus;
  /**
   * The user's own "assistido" marker (T45), answered by the api together with the player's
   * watched verdict. Independent of `hasFile`: an episode with no file can be watched.
   */
  watched: boolean;
  /** Where playback stopped; `null` when nobody played it or the row has no file (T37 F5). */
  progress: EpisodeProgressDTO | null;
  /** Absolute frame URL the TV list paints; the series table does not use it (T37 F5). */
  thumbUrl: string | null;
  /** The queue row covering this episode (active, or the newest in any state); `null` when none. */
  download: EpisodeDownloadRefDTO | null;
  /** Non-null only when the covering download is a pack. */
  pack: EpisodePackDTO | null;
  /** `true` when the api derived this row from releases; such a row has no id and is read-only. */
  synthetic: boolean;
  /**
   * T47 + spec 58: file × player. `unverified` means there is a file row but no durable verdict
   * (legacy/scan/unprobed or a replaced identity); `player_unavailable` means the player could not
   * open the file. Neither is ready/downloaded — only `ready` is. Optional so a row stored by an
   * older api (or a fixture) still type-checks; the api always sends it.
   */
  playback?: EpisodePlayerDTO;
}

/** `GET /api/v1/series/:id/episodes?season=` query. */
export interface ListEpisodesQuery {
  season?: number;
}

/** `GET /api/v1/series/:id/releases?season=&episode=&refresh=` query. */
export interface ListReleasesQuery {
  season?: number;
  episode?: number;
  refresh?: boolean;
}

/** Release provenance of the download detail route (task T9.17). */
export interface EpisodeDownloadTorrentDTO {
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no seeder count (T23.1). */
  seeders: number | null;
  category: string | null;
  publishedAt: string | null;
  score: number;
  verdict: ReleaseVerdict;
}

/** One transition of the covering queue row (task T9.17). */
export interface EpisodeDownloadTransitionDTO {
  from: QueueState | null;
  to: QueueState;
  at: string;
}

/** `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17). */
export interface EpisodeDownloadDTO {
  queueItemId: string;
  state: QueueState;
  /** The row's phase (T71): `preparing` while the player accepts the torrent. */
  phase: QueuePhase;
  /** Why the preparation failed, or `null`. */
  prepareError: string | null;
  /** ISO-8601 UTC when the user jumped this download to the front; `null` otherwise. */
  jumpedAt: string | null;
  createdAt: string;
  updatedAt: string;
  pack: boolean;
  season: number;
  episodes: number[];
  torrent: EpisodeDownloadTorrentDTO | null;
  transitions: EpisodeDownloadTransitionDTO[];
  file: EpisodeFileDTO | null;
}
