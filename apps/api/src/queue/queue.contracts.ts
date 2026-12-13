/**
 * Constants and wire shapes of the queue module (T4.3, T25.1, T26.1, T43) — kept apart from the
 * services so the queue, its subscribers and its specs share one import path without importing a
 * Nest class just to reach a payload type.
 */

/** `last_error` written when the importer returns/produces a failure without a usable message. */
export const IMPORT_FAILED = 'import_failed';

/** The hub activity the queue's refresh button runs on demand (T25.1). */
export const PROGRESS_TICK_SLUG = 'download-progress-tick';

/** Budget for the "run the sampler now" call; the sampler itself answers at once. */
export const PROGRESS_TICK_TIMEOUT_MS = 5_000;

/** 409 reason of a pause on a download the player's own client is carrying (T43). */
export const PLAYER_SIDE_DOWNLOAD = 'player_side_download';

/**
 * Payload of `POST /api/v1/events/subtitle.status` — what the translator publishes to the hub
 * (T26.1). `file` and `path` are one fact under two names, `seconds` is informational, and
 * `tvdb_id` is the series anchor the trace correlates on (`null` when the path did not resolve).
 */
export interface SubtitleStatusPayload {
  status: string;
  file?: string;
  path?: string;
  reason?: string | null;
  seconds?: number | null;
  tvdb_id?: number | null;
}

/**
 * Answer of that subscriber. `recorded:false` covers both "the tracker never imported this file"
 * and "a malformed delivery" — the hub retries any non-2xx forever, and neither is an error the
 * retry could fix.
 */
export interface SubtitleStatusOutcome extends Record<string, unknown> {
  ok: true;
  recorded: boolean;
}

/**
 * Answer of `POST /api/v1/events/download.completed` (docs/contracts.md). `reason` is only present
 * when the delivery did not import anything, so a plain success stays `{ok:true,imported:true}`.
 */
export interface CompletionOutcome extends Record<string, unknown> {
  ok: true;
  imported: boolean;
  reason?:
    | 'unknown_download'
    | 'already_imported'
    | 'already_importing'
    | 'accepted'
    | 'not_eligible'
    | 'import_failed'
    | 'download_dir_missing';
}
