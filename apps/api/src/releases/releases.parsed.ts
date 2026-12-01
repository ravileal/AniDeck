/**
 * Defensive readers for the opaque `parsed` JSON column of a release (task T9.9).
 *
 * The repository only guarantees the parser output round-trips, so every key is read as `unknown`
 * and narrowed here — never coerced. `parsedEpisodes` and `parsedSeason` are shared by the coverage
 * summary and the episode list (T9.10): one reader for both consumers.
 */

export interface ParsedReleaseShape {
  readonly episodes?: unknown;
  readonly season?: unknown;
  readonly isSeasonPack?: unknown;
  readonly isBatch?: unknown;
}

export const asParsed = (parsed: unknown): ParsedReleaseShape =>
  typeof parsed === 'object' && parsed !== null ? (parsed as ParsedReleaseShape) : {};

/**
 * Episode numbers a release names; anything that is not a number is ignored, never coerced.
 * Exported for the episode-list builder (T9.10): one defensive reader for both consumers.
 */
export const parsedEpisodes = (parsed: unknown): number[] => {
  const episodes = asParsed(parsed).episodes;
  return Array.isArray(episodes)
    ? episodes.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/** The numeric season a release names, or `null` when absent/garbage. Shared with T9.10. */
export const parsedSeason = (parsed: unknown): number | null => {
  const season = asParsed(parsed).season;
  return typeof season === 'number' && Number.isFinite(season) ? season : null;
};

export const isPackOrBatch = (parsed: unknown): boolean => {
  const shape = asParsed(parsed);
  return shape.isSeasonPack === true || shape.isBatch === true;
};
