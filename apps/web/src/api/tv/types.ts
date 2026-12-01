import type {
  EpisodeDTO,
  PlaybackDTO,
  QueuePhase,
  QueueState,
  SeriesDTO,
  SeriesDetailDTO,
} from '../types';

/**
 * The TV's own view of the series contract (T37 F5, T71).
 *
 * `episode.progress`, `episode.thumbUrl` and `series.bannerImage` arrived after the frozen desktop
 * DTO, so the TV layer declares the additions for itself and treats a missing one as `null`: an api
 * deployed before F5 keeps working instead of painting `undefined`.
 */

/** `episode_progress` as the api reports it (contract §Progresso de episódio). */
export interface TvEpisodeProgress {
  positionSeconds: number;
  durationSeconds: number;
  /** The api's verdict at `WATCHED_REMAINING_RATIO` — the front never recomputes it. */
  watched: boolean;
}

/** One episode as the TV screen consumes it: the desktop row plus the F5 additions. */
export interface TvEpisode extends EpisodeDTO {
  progress: TvEpisodeProgress | null;
  /** Absolute player URL of a still, or `null` when there is nothing playable to grab it from. */
  thumbUrl: string | null;
}

/** `GET /api/v1/series/:id` with the banner the TV paints behind the whole screen. */
export interface TvSeriesDetail extends SeriesDetailDTO {
  /** AniList `bannerImage`; `null` when the entry has none (the screen falls back to the cover). */
  bannerImage: string | null;
  /** AniList genres in AniList's order — the screen prints up to four as chips, never all of them. */
  genres: string[];
  /** Studio names, main studio first: `studios[0]` is what the metadata line names. */
  studios: string[];
  /** AniList `averageScore` 0–100, or `null` when the entry is unrated (no badge is painted). */
  averageScore: number | null;
  /** Free-form description, when a future api sends one. Absent today: see `seriesSynopsis`. */
  description?: string | null;
  episodes: TvEpisode[];
}

/** The series row the `PATCH` answers, with the same optional banner as the detail read. */
export interface TvSeriesSummary extends SeriesDTO {
  bannerImage: string | null;
}

/** What `POST …/watch` answers: the phase plus the playback (T71: `null` while preparing). */
export interface TvWatchAnswer {
  /** `202` when a release was grabbed now, `200` when nothing was queued (or it already was). */
  status: number;
  /** `queue_items.id` (uuid), or `null` when there was nothing to queue. */
  queueItemId: string | null;
  /** The row's phase at answer time; `null` only from an api deployed before T71. */
  state: QueuePhase | null;
  /**
   * T71: `null` whenever the api did not wait for the player — the normal `preparing` answer. The
   * screen reads `/playback` once the phase says the torrent is ready.
   */
  playback: PlaybackDTO | null;
  /**
   * The submission budget expired while the api was still preparing. Not an error: the wait
   * continues on the queue, exactly like a 202.
   */
  timedOut: boolean;
}

/** The download read the polling loop uses; only the facts that decide \"playable yet\" matter. */
export interface TvDownloadSnapshot {
  state: QueueState | null;
  /**
   * T71: the derived phase of the row — `preparing` while the player accepts the torrent, then
   * `downloading`. `null` from an api that predates the field, where the state alone answers.
   */
  phase: QueuePhase | null;
  /** `true` once the importer placed a library file — the moment `/playback` starts answering. */
  hasFile: boolean;
  /**
   * Why the row last failed, in the api's own vocabulary (`cancelled_by_user`, `import_failed`,
   * `torrent_swapped:no_peers`, …), or `null`. The screen prints it instead of one blanket sentence
   * (T40): a cancellation and an importer blow-up are not the same wait.
   */
  lastError: string | null;
  /** Why the player's preparation failed (`player_unavailable`, …), or `null` (T71). */
  prepareError: string | null;
}

/**
 * Request budget of `POST …/watch` (T71).
 *
 * The route answers as soon as the queue row exists, so this is a transport guard and nothing else.
 * An expired budget is read as "still preparing" — never as an error: the screen keeps waiting on
 * the queue, which is what the user asked for in the first place.
 */
export const WATCH_REQUEST_TIMEOUT_MS = 15_000;

/** The situation the screen writes: the desktop's two tracking flags, never a third field. */
export interface TrackingFlags {
  monitored: boolean;
  autoDownload: boolean;
}
