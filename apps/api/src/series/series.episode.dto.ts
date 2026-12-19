import type {
  EpisodePlaybackReason,
  EpisodePlaybackState,
  QueuePhase,
  QueueState,
} from '../db/types.js';
import type { EpisodeProgressDto } from '../progress/progress.dto.js';

/**
 * The episode shapes of `GET /api/v1/series/:id` (T9.10, T9.17, T20.1, T47), split out of
 * `series.dto.ts` and re-exported there: one home per subject on the wire.
 */

export interface EpisodeFileDto {
  id: number;
  episodeId: number;
  path: string;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

/** What the tracker has done with an episode (tasks T9.17, T20.1). */
export type EpisodeStatus =
  'imported' | 'downloading' | 'failed' | 'ready' | 'upcoming' | 'untracked';

/**
 * T47 + spec 58 — the episode as "file in place × player can open it", the two separate facts.
 *
 * `no_file` is the honest answer after a delete or when the recorded path vanished: nothing to
 * play. `unverified` is a library file with no durable verdict (legacy row, scan, import before
 * the probe, or a replaced file whose identity no longer matches the stored verdict). That is
 * silence, never readiness. `player_unavailable` is a file whose last probe failed (named reason),
 * and `ready` is the only state that means the player verified the file.
 */
export type EpisodePlayerState = EpisodePlaybackState;

/** The derived player verdict of one episode (T47, spec 58). */
export interface EpisodePlayerDto {
  state: EpisodePlayerState;
  /** Why the player could not open the file; `null` unless failed/missing. */
  reason: EpisodePlaybackReason | null;
}

/** Where this episode sits inside the pack its covering download names. */
export interface EpisodePackDto {
  /** 1-based position of the episode inside `episodes`, ascending. */
  position: number;
  total: number;
}

export interface EpisodeDto {
  /**
   * Persisted row id, or `null` for a synthetic row (task T9.10): an episode the release list
   * proves exists but that `materialiseEpisodes` never created. Synthetic rows are read-only.
   */
  id: number | null;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  /**
   * Persisted row date, else AniList's airing schedule, else the release behind the download
   * (task T9.17). `null` when none of the three is known.
   */
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  /**
   * The user's own "assistido" marker (T45), independent of `hasFile`: an episode with no file can
   * be watched. It is `true` when the user marked it OR when the stored playback progress reached
   * the watched threshold, so the row has one honest answer for its icon.
   */
  watched: boolean;
  file: EpisodeFileDto | null;
  /** Derived server-side, in the order the contract pins (T9.17, T20.1). */
  status: EpisodeStatus;
  /**
   * Whether the episode has already aired (T26.1), the same fact that splits `ready` from
   * `upcoming`: the row's air date when it is known, else the series' announced next episode.
   * `false` when neither is known — an unknown date is not a claim that the episode aired, and this
   * field never invents a second rule beside `isAired`.
   */
  aired: boolean;
  /**
   * The queue row covering this episode (active, or the newest in any state); `null` when none.
   * `infoHash` is the torrent actually added to the client — the key the series screen joins the
   * live `download.progress` sample against (T25.1).
   */
  download: {
    queueItemId: string;
    state: QueueState;
    infoHash: string | null;
    /**
     * T71: the covering row's phase, so the screens read `preparing` from the episode itself
     * (`GET /series/:id`) instead of polling the queue for it.
     */
    phase: QueuePhase;
    /** Why the preparation failed, when the phase is `failed`. */
    prepareError: string | null;
    /** Why the download ended (T85): the queue row's own `lastError`, the cause the modal prints. */
    lastError: string | null;
    /** ISO-8601 UTC when the user jumped this download to the front; `null` otherwise. */
    jumpedAt: string | null;
  } | null;
  /** Non-null only when the covering download is a pack (more than one episode). */
  pack: EpisodePackDto | null;
  /** `true` when the row was derived from releases, `false` for a persisted episode row. */
  synthetic: boolean;
  /**
   * Where playback stopped (T37 F5), derived per read from the stored position and duration:
   * `null` when nobody played the episode yet (or the row is synthetic, which stores nothing).
   */
  progress: EpisodeProgressDto | null;
  /**
   * Absolute player URL of one frame of the episode (T37 F5), token included — the TV list paints it
   * instead of a neutral box. `null` when there is nothing the player could grab a frame from (no
   * library file and no torrent, or an unset `PLAYER_URL`).
   */
  thumbUrl: string | null;
  /**
   * T47 + spec 58: the derived "sem arquivo · sem verdict · player não respondeu · pronto" state of
   * the row. Always present on a served answer; optional in the type so a hand-built fixture of an
   * older shape stays valid. Only `ready` leaves `status` as `imported`; `unverified` and
   * `player_unavailable` downgrade `status` to `failed` so a file without a verified playback is
   * never painted as downloaded/ready.
   */
  playback?: EpisodePlayerDto;
}
