import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import type { AnimeMetadata } from '../metadata/index.js';
import type { EpisodeDto } from './series.episode.dto.js';

/**
 * Request DTOs and response shapes for the tracking endpoints (task T2.2).
 *
 * The response interfaces mirror `SeriesDTO` / `EpisodeDTO` / `EpisodeFileDTO` in
 * docs/contracts.md field for field. Request classes carry the validation rules the global pipe
 * enforces in production; the service repeats the two checks the HTTP contract depends on
 * (`anilistId` positive, `titleRomaji` non-empty) because the vitest/esbuild pipeline cannot emit
 * `design:paramtypes`, so DTO validation does not run inside the test suite.
 *
 * The episode and download shapes live in `series.episode.dto.ts` and `series.download.dto.ts` and
 * are re-exported here: this module is still the single import for the HTTP contract, and each
 * reproduced field kept its exact name and type when it moved.
 */
export type {
  EpisodeDto,
  EpisodeFileDto,
  EpisodePackDto,
  EpisodePlayerDto,
  EpisodePlayerState,
  EpisodeStatus,
} from './series.episode.dto.js';
export type {
  EpisodeDownloadDto,
  EpisodeDownloadTorrentDto,
  EpisodeDownloadTransitionDto,
} from './series.download.dto.js';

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
