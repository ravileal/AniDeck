/**
 * Which AniList `Media.format` values carry episodes (task T14.2).
 *
 * Both sides ask the same question: the api's scoring preview decides whether it can simulate
 * grabbing "episode N", and the web builds the same preview from the same rules. The answer is a
 * fact about AniList, not about either side of the wire, so it lives in the domain package — one
 * set, one predicate, and no api file importing from `apps/web` (or the reverse) to share it.
 *
 * A film is one release, a music video is not a season, and an entry AniList did not classify is
 * left alone: a screen must not invent an episode for a format it cannot name.
 */

/** Formats whose releases are episodes of a season (TV, TV_SHORT, ONA, OVA, SPECIAL). */
export const EPISODIC_FORMATS: ReadonlySet<string> = new Set([
  'TV',
  'TV_SHORT',
  'ONA',
  'OVA',
  'SPECIAL',
]);

/**
 * `true` when `format` is an episode-carrying format. Anything else — `MOVIE`, `MUSIC`, `UNKNOWN`
 * or a null column written before the field existed — answers `false`.
 */
export const isEpisodicFormat = (format: string | null | undefined): boolean => {
  if (typeof format !== 'string') return false;
  return EPISODIC_FORMATS.has(format.trim().toUpperCase());
};
