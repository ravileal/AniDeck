/**
 * The importer's failure vocabulary.
 *
 * Every import error is a stable code (`ImportFailure.code`) so `queue_items.last_error` stays
 * machine-readable, and a failure is either transient (a retry can still fix it) or final (the
 * infohash is blocklisted).
 */

/** Error codes the queue's `last_error` can carry after this task. */
export const IMPORT_ERRORS = {
  /**
   * The payload `dir` is below no accepted root. In-place (`ANIME_INPLACE=1`) adds `LIBRARY_PATH`
   * as a second root, so the old copy flow keeps failing exactly as before when it is off.
   */
  downloadDirMissing: 'download_dir_missing',
  /**
   * The payload resolved, but none of the requested episodes is in it yet: a completion fired
   * on a stale 100% of a shared pack torrent before the requested files were even selected.
   */
  requestedFilesMissing: 'requested_files_missing',
  targetExists: 'target_exists',
  noVideoFiles: 'no_video_files',
  seriesNotFound: 'series_not_found',
  episodeMissing: 'episode_missing',
  importFailed: 'import_failed',
} as const;

export type ImportErrorCode = (typeof IMPORT_ERRORS)[keyof typeof IMPORT_ERRORS];

/**
 * Failures that a later attempt can still fix; everything else gets a blocklist row.
 *
 * `target_exists` belongs here (T25.1): it means a *different* file already occupies the target
 * path, which the user resolves by deleting that file from the series screen. Blocking the infohash
 * for it turned "excluir e baixar de novo" into a permanent `409 release_blocked`.
 * `requested_files_missing` belongs here too: the completion fired before the requested
 * files landed, and blocking would refuse a pack still downloading correctly.
 */
export const RETRYABLE_IMPORT_ERRORS: ReadonlySet<string> = new Set([
  IMPORT_ERRORS.downloadDirMissing,
  IMPORT_ERRORS.requestedFilesMissing,
  IMPORT_ERRORS.targetExists,
]);

/** One error type so the code survives the throw up to `QueueService.complete`. */
export class ImportFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ImportFailure';
  }
}

/** Wrap any thrown value as an `ImportFailure`, keeping a stable code. */
export const toFailure = (error: unknown): ImportFailure => {
  if (error instanceof ImportFailure) return error;
  const message = error instanceof Error ? error.message.trim() : String(error).trim();
  return new ImportFailure(message === '' ? IMPORT_ERRORS.importFailed : message);
};
