/**
 * AniList `Media.format` semantics the api needs beyond the season chain (task T14.2).
 *
 * The automatic download always walks one episode at a time, so the rules preview can only offer
 * "what would be grabbed for episode N" when the entry actually is an episode-carrying series.
 * A film is one release, a music video is not a season, and an entry AniList did not classify is
 * left alone: the screen must not invent an episode for a format it cannot name.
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
