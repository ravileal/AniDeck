import type { QueuePhase } from './core';
import type { EpisodeDTO } from './episode';
import type { PlaybackDTO } from './playback';

/**
 * The series resource and the three bodies the library writes: add, track, remove.
 */

/** `SeriesDTO`. */
export interface SeriesDTO {
  id: number;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string;
  year: number | null;
  episodesTotal: number | null;
  /** The one season this tracked item is (T9.15). Films still carry `1`. */
  season: number;
  rootFolder: string;
  monitored: boolean;
  /** Queue the best release of every missing episode when the series is added (T9.18). */
  autoDownload: boolean;
  /** AniList `status` verbatim; `null` for a row stored before the column existed (T10.1). */
  airingStatus: string | null;
  /** First episode AniList reports as not yet aired; `null` when none is known. */
  nextEpisodeNumber: number | null;
  /** That episode's ISO-8601 UTC airing time — the countdown's only source; `null` with the number. */
  nextEpisodeAt: string | null;
  coverImage: string | null;
  /** AniList banner art; `null` when AniList has none, so the screens fall back to `coverImage`. */
  bannerImage: string | null;
  /** AniList genres in AniList's own order, printed as chips; `[]`, never `null`. */
  genres: string[];
  /** AniList synopsis, plain text; `null` when AniList has none (T41). The `descriptionPt` fallback. */
  description: string | null;
  /** The same synopsis in pt-BR; `null` until the refresh translated it. */
  descriptionPt: string | null;
  /** Studio names, main studio first: `studios[0]` is what the metadata line names. */
  studios: string[];
  /** AniList `averageScore` 0–100; `null` for an unrated entry, never `0`. */
  averageScore: number | null;
  createdAt: string;
}

/** One AniList relation edge as the detail screen consumes it (api `SeriesRelationDto`). */
export interface SeriesRelationDTO {
  relationType: string;
  anilistId: number;
  titleRomaji: string;
  titleEnglish: string | null;
  format: string | null;
  year: number | null;
  coverImage: string | null;
  /** Local series id when the related AniList entry is also tracked; `null` otherwise. */
  trackedSeriesId: number | null;
}

/** `GET /api/v1/series/:id` — the series plus its episodes and AniList relations. */
export interface SeriesDetailDTO extends SeriesDTO {
  episodes: EpisodeDTO[];
  relations: SeriesRelationDTO[];
}

/** `POST /api/v1/series` body. */
export interface AddSeriesInput {
  anilistId: number;
  monitored?: boolean;
  /** Defaults to `true` on the api: adding the series also queues its missing episodes. */
  autoDownload?: boolean;
  /** What to download when the series is added; wins over the two flags above (T20.2). */
  mode?: 'all' | 'future' | 'none';
  rootFolder?: string;
}

/** `PATCH /api/v1/series/:id` body. */
export interface UpdateSeriesInput {
  monitored?: boolean;
  autoDownload?: boolean;
  titleRomaji?: string;
}

/** `GET /api/v1/series?monitored=` query. */
export interface ListSeriesQuery {
  monitored?: boolean;
}

/** `DELETE /api/v1/series/:id?deleteFiles=` query. */
export interface DeleteSeriesQuery {
  deleteFiles?: boolean;
}

/**
 * Answer of `POST /api/v1/series/:id/download-all` (T9.18). A report, not a resource: `queued` is
 * what this call added to the queue, `skipped` what already had a file / was in flight / was
 * unmonitored, and `failed` names every episode that could not be queued.
 */
export interface DownloadAllResultDTO {
  seriesId: number;
  queued: number;
  skipped: number;
  episodes: number[];
  failed: { episode: number; reason: string }[];
}

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5, reached from the library card
 * by T49).
 *
 * `playback` is the `GET /api/v1/episodes/:id/playback` body, field for field: the caller hands it
 * straight to the player, whether the call queued a download (202) or found the episode already
 * playable (200). `queueItemId` is the row the episode belongs to — the one just created, the one
 * already in flight, or the imported row behind the library file — and `null` only when a library
 * file no queue row produced plays.
 */
export interface WatchEpisodeDTO {
  queueItemId: string | null;
  /**
   * T71: the phase at answer time. `preparing` is a success, not a wait the screen has to time out:
   * the submission answered before the player did, on purpose.
   */
  state: QueuePhase;
  /** `null` whenever the route did not wait for the player — the normal `preparing` answer. */
  playback: PlaybackDTO | null;
  /** Why the preparation failed (`player_unavailable`, `magnet_unavailable`), when it did. */
  reason?: string | null;
}

/**
 * Answer of `DELETE /api/v1/series/:id` — the type moved to `types/removal.ts` when T96 gave it the
 * download-side counts; this re-export keeps the import site the library api already uses.
 */
export type { RemoveSeriesResultDTO } from './removal.js';
