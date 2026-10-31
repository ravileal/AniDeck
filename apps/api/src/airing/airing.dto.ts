/**
 * Answer of `POST /api/v1/airing/scan` (task T10.2).
 *
 * The scan is a command, not a resource: it always answers 200 with these counters, even when every
 * candidate failed — the per-series failures travel in `failed` instead of an HTTP error, because one
 * unreachable AniList entry is not a failed sweep.
 */

/** One series whose AniList payload could not be read. */
export interface AiringScanFailureDto {
  seriesId: number;
  /** `metadata_missing` | `metadata_unavailable`. */
  reason: string;
}

/** One episode the tracker owes: aired, monitored series, no file. Report only — never grabbed. */
export interface AiringScanDueDto {
  seriesId: number;
  episode: number;
}

export interface AiringScanResultDto {
  /** Candidates attempted (never more than `MAX_SCAN`). */
  scanned: number;
  /** Series whose three columns were rewritten. */
  changed: number;
  unchanged: number;
  /** Series left out by the selection rule. */
  skipped: number;
  due: AiringScanDueDto[];
  failed: AiringScanFailureDto[];
}
