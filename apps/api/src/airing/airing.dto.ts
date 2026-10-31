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

/**
 * One episode the tracker owes: aired, monitored series, no file.
 *
 * Reported **and**, when the series has `auto_download` on, queued in the same run (T10.5) through
 * the same `GrabService` as the button — the report is no longer a suggestion the sweep forgets.
 */
export interface AiringScanDueDto {
  seriesId: number;
  episode: number;
}

/** One episode the scan queued in this run. */
export interface AiringScanGrabbedDto {
  seriesId: number;
  episode: number;
  releaseId: number;
  /** The queue row id (uuid) `GrabService` created, so the E2E and the UI can follow it. */
  queueId: string;
}

/** One due episode the scan could not queue, with the stable reason. */
export interface AiringScanGrabFailureDto {
  seriesId: number;
  episode: number;
  /** `no_release` | `release_blocked` | `grab_failed` | `indexers_unavailable`. */
  reason: string;
}

/** Due episodes left alone by the automatic policy, counted once each. */
export interface AiringScanSkippedAutoDto {
  autoDownloadOff: number;
  inFlight: number;
  retry: number;
  capped: number;
}

/** The three fields the download policy adds to every scan answer. */
export interface AiringGrabResultDto {
  grabbed: AiringScanGrabbedDto[];
  grabFailed: AiringScanGrabFailureDto[];
  skippedAuto: AiringScanSkippedAutoDto;
}

export interface AiringScanResultDto extends AiringGrabResultDto {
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
