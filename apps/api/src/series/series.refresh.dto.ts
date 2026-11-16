import type { SeriesDto } from './series.dto.js';

/**
 * Response shapes of the metadata refresh (per series and in batch).
 *
 * Both routes answer with the stored series, never with the AniList payload: the caller asked for
 * "bring this row up to date", and the row is the only thing that can prove it happened.
 */

/** The DTO fields a refresh can write, in the order the contract lists them. */
export const REFRESHED_FIELDS = [
  'bannerImage',
  'genres',
  'studios',
  'averageScore',
  'description',
  'descriptionPt',
] as const;

export type RefreshedField = (typeof REFRESHED_FIELDS)[number];

/** `POST /api/v1/series/:id/refresh`. */
export interface SeriesRefreshDto {
  /** The stored series, re-read after the writes — never a merge done in memory. */
  series: SeriesDto;
  /** Fields whose stored value this run changed. Empty means the row was already complete. */
  changed: RefreshedField[];
  /** Every refreshable field the row kept exactly as it was. */
  unchanged: RefreshedField[];
}

/** Why one candidate of a batch run could not be refreshed. */
export type BackfillFailureReason = 'metadata_unavailable' | 'metadata_missing' | 'write_failed';

export interface BackfillFailureDto {
  seriesId: number;
  reason: BackfillFailureReason;
}

/** One series the batch run touched, with what it wrote (empty `changed` = nothing to do). */
export interface BackfilledSeriesDto {
  seriesId: number;
  changed: RefreshedField[];
}

/** `POST /api/v1/series/refresh-metadata?limit=N`. */
export interface MetadataBackfillDto {
  /** Candidates the run selected — `min(limit, rows still incomplete)`. */
  scanned: number;
  /** Candidates that gained at least one field. */
  updated: number;
  /** Candidates asked and rewritten with nothing to change (a second run is all of these). */
  unchanged: number;
  /**
   * Rows the same predicate still selects *after* the run. `0` means the library is complete; a
   * non-zero value after a full sweep means AniList genuinely has no banner/synopsis for those
   * entries, so they stay candidates and cost one cached request per run — never a data loss.
   */
  remaining: number;
  /** The limit actually applied (clamped to `1..MAX_REFRESH_LIMIT`). */
  limit: number;
  refreshed: BackfilledSeriesDto[];
  failed: BackfillFailureDto[];
}
