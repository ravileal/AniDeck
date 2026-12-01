/**
 * Error helpers shared by the series use cases (T2.2, T20.1).
 */

/**
 * `ENOENT` is the one failure that still means "removed": a row can outlive its file after a manual
 * cleanup, and the delete must not answer 500 for a file the user already deleted by hand.
 */
export const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

/** The message of anything thrown, for a log line that must never throw itself. */
export const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
