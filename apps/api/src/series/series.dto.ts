import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import type { AnimeMetadata } from '../metadata/index.js';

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
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  file: EpisodeFileDto | null;
  /** `true` when the row was derived from releases, `false` for a persisted episode row. */
  synthetic: boolean;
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
