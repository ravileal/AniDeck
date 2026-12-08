/**
 * The one infohash normalisation: feeds report lowercase hex, Transmission reports uppercase hex,
 * and either may carry surrounding space. Every comparison in the stack goes through this pair.
 */

/** When a hash is known to be present, the answer is still a lower-case, trimmed string. */
export const normaliseInfoHash = (hash: string): string => hash.trim().toLowerCase();

/**
 * When the value may be absent, `null` is the explicit "no torrent identity" answer: never `''`,
 * which the player would happily look up and fail on.
 */
export const normaliseInfoHashOrNull = (hash: string | null | undefined): string | null => {
  const normalised = (hash ?? '').trim().toLowerCase();
  return normalised === '' ? null : normalised;
};
