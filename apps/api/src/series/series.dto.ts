import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import type { QueuePhase, QueueState, ReleaseVerdict } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { PlayerFileProbeReason } from '../player/player.port.js';
import type { EpisodeProgressDto } from '../progress/progress.dto.js';

/**
 * Request DTOs and response shapes for the tracking endpoints (task T2.2).
 *
 * The response interfaces mirror `SeriesDTO` / `EpisodeDTO` / `EpisodeFileDTO` in
 * docs/contracts.md field for field. Request classes carry the validation rules the global pipe
 * enforces in production; the service repeats the two checks the HTTP contract depends on
 * (`anilistId` positive, `titleRomaji` non-empty) because the vitest/esbuild pipeline cannot emit
 * `design:paramtypes`, so DTO validation does not run inside the test suite.
 */

export class CreateSeriesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  anilistId!: number;

  @IsOptional()
  @IsBoolean()
  monitored?: boolean;

  @IsOptional()
  @IsBoolean()
  autoDownload?: boolean;

  /** What to download when the series is added. Wins over `monitored`/`autoDownload` when present. */
  @IsOptional()
  @IsIn(['all', 'future', 'none'])
  mode?: 'all' | 'future' | 'none';

  @IsOptional()
  @IsString()
  rootFolder?: string;
}

export class UpdateSeriesDto {
  @IsOptional()
  @IsBoolean()
  monitored?: boolean;

  @IsOptional()
  @IsBoolean()
  autoDownload?: boolean;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  titleRomaji?: string;
}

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
 * T47 — the episode as "file in place × player can open it", the two separate facts.
 *
 * `no_file` is the honest answer after a delete: nothing to play and nothing the player could be
 * asked about. `player_unavailable` is a file that sits in the library but whose last probe the
 * player failed — "arquivo no lugar, player não respondeu" — which must never be painted as
 * "pronto". `ready` is the only state that means "the player verified it".
 */
export type EpisodePlayerState = 'no_file' | 'player_unavailable' | 'ready';

/** The derived player verdict of one episode (T47). */
export interface EpisodePlayerDto {
  state: EpisodePlayerState;
  /** Why the player could not open the file; `null` unless `state` is `player_unavailable`. */
  reason: PlayerFileProbeReason | null;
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
   * T47: the derived "sem arquivo · arquivo no lugar, player não respondeu · pronto" state of the
   * row. Always present on a served answer; optional in the type so a hand-built fixture of an
   * older shape stays valid. `player_unavailable` also downgrades `status` to `failed`, which is
   * what stops the card from painting "Baixado" over a file the player cannot open.
   */
  playback?: EpisodePlayerDto;
}

/** The release provenance of a queue row; `null` when `release_id` was nulled (T9.17). */
export interface EpisodeDownloadTorrentDto {
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  /** `null` when the indexer's feed carries no count (T23.1). */
  seeders: number | null;
  category: string | null;
  /** The feed's release date, ISO-8601 UTC, or `null` for an older row. */
  publishedAt: string | null;
  score: number;
  verdict: ReleaseVerdict;
}

/** One entry of the covering download's transition history. */
export interface EpisodeDownloadTransitionDto {
  from: QueueState | null;
  to: QueueState;
  at: string;
}

/**
 * `GET /api/v1/series/:id/episodes/:season/:number/download` (task T9.17).
 *
 * A read of the queue row that covers the episode — the newest active one, else the newest in any
 * state so an imported episode still shows the torrent that produced the file.
 */
export interface EpisodeDownloadDto {
  queueItemId: string;
  state: QueueState;
  /** The row's phase (T71): `preparing` while the player accepts the torrent, then `downloading`. */
  phase: QueuePhase;
  /** Why the preparation failed (`player_unavailable`, …), or `null`. */
  prepareError: string | null;
  createdAt: string;
  updatedAt: string;
  /** `episodes.length > 1`. */
  pack: boolean;
  season: number;
  episodes: number[];
  torrent: EpisodeDownloadTorrentDto | null;
  transitions: EpisodeDownloadTransitionDto[];
  file: EpisodeFileDto | null;
}

export interface SeriesDto {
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
  /** The one season this tracked item is (T9.15), resolved from AniList's prequel chain. */
  season: number;
  rootFolder: string;
  monitored: boolean;
  /** Queue the best release of every missing episode when the series is added (T9.18). */
  autoDownload: boolean;
  coverImage: string | null;
  /**
   * AniList `bannerImage` (T37 F5): the wide artwork the TV series page paints behind the title.
   * `null` when AniList has none — the screen falls back to `coverImage`, which is why this is never
   * substituted with a guessed URL here.
   */
  bannerImage: string | null;
  /**
   * AniList `genres` in AniList's own order — the TV series page prints up to four as chips.
   * `[]` for a row written before the column existed, never `null`.
   */
  genres: string[];
  /**
   * AniList `description` normalised to plain text (tags stripped, whitespace collapsed, capped):
   * what the screen prints as the synopsis. `null` when AniList has no synopsis or the row predates
   * the column — the refresh backfills it, additively.
   */
  description: string | null;
  /**
   * The same synopsis in pt-BR, produced by the stack's translator (T41). `null` while no
   * translation exists — the screens then print `description`, so the synopsis is never blank just
   * because the translator is down.
   */
  descriptionPt: string | null;
  /** Studio names, main studio first: `studios[0]` is the one the metadata line names. */
  studios: string[];
  /**
   * AniList `averageScore` 0–100, or `null` when the entry is unrated (or the row predates the
   * column). `null` is "unknown", never `0`: the badge is simply not painted.
   */
  averageScore: number | null;
  /**
   * AniList `status` verbatim (task T10.1): `RELEASING`, `FINISHED`, `NOT_YET_RELEASED`,
   * `CANCELLED`, `HIATUS`. `null` for a row created before the column existed.
   */
  airingStatus: string | null;
  /**
   * The first episode AniList reports as not yet aired; `null` when none is known. For a
   * `NOT_YET_RELEASED` row this is the premiere (episode 1, unless the schedule starts later).
   */
  nextEpisodeNumber: number | null;
  /**
   * That episode's ISO-8601 UTC airing time — the countdown's only source; `null` with the number.
   * On an announced series it is the premiere instant (`Estreia em …`), on a releasing one the next
   * episode's.
   */
  nextEpisodeAt: string | null;
  createdAt: string;
}

/** One AniList relation edge as the detail screen consumes it (task T9.3). */
export interface SeriesRelationDto {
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

/** `GET /api/v1/series/:id` response: the DTO plus the materialised episode list. */
export interface SeriesWithEpisodesDto extends SeriesDto {
  episodes: EpisodeDto[];
  relations: SeriesRelationDto[];
}

/**
 * `GET /api/v1/metadata/anilist/:id` (task T9.16): the mapped AniList entry plus the local series
 * id, `null` while the entry is not tracked. The preview screen needs both to pick between "add to
 * library" and "open in library" without a second request.
 */
export interface AnimePreviewDto extends AnimeMetadata {
  trackedSeriesId: number | null;
}
