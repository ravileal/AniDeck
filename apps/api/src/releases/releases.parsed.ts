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

/**
 * An explicitly UNLABELED whole-series batch (Approach 2): `parsed.season` is absent/null (the
 * parser could not name a season), it is a pack/batch, and it names more than one episode. Such
 * a release declares no season at all, so a single season label in its real files is not
 * foreign-season evidence; callers must still require the file list to carry at most one `Sxx`
 * label (a mixed S01/S02 pack stays strict) and must never use this for a release that names a
 * season (or for a single-episode release).
 */
export const isUnlabeledBatch = (parsed: unknown): boolean => {
  const shape = asParsed(parsed);
  return (
    parsedSeason(parsed) === null &&
    (shape.isSeasonPack === true || shape.isBatch === true) &&
    parsedEpisodes(parsed).length > 1
  );
};
