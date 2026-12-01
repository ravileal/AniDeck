/**
 * Series/metadata data access for the library, the add dialog and the TV screens — the public face
 * of `./series/`.
 *
 * Thin by design: the endpoints, the `ApiError` normalisation and the 8 s budget already live in
 * `client.ts`; the pieces behind this barrel only name the calls the screens need and keep the pure
 * presentation helpers next to them so every caller renders the same words:
 *
 * - `series/seasons` — the calendar windows and the seasonal discovery routes (T42, T48, T63);
 * - `series/library` — the list, the add dialog, the tracking flags and the removal;
 * - `series/episodes` — the episode routes, `watch` and `downloadEpisode`;
 * - `series/episodeView` — the row label, the watched marker and the resume timing;
 * - `series/removal` — the proof that a removal finished (T64, T67);
 * - `series/download` — the live download share of one episode (T64);
 * - `series/notices` — the sentence a failed card action shows (T49, T53);
 * - `series/title` — `format · year · episodes` and the cover initials.
 */
export * from './series/seasons';
export * from './series/library';
export * from './series/episodes';
export * from './series/episodeView';
export * from './series/removal';
export * from './series/download';
export * from './series/notices';
export * from './series/title';

/**
 * Formats whose releases are episodes of a season (T14.2; mirrors the api's `EPISODIC_FORMATS`).
 *
 * These two are the only values this barrel defines itself, and deliberately: the block is
 * byte-identical to `apps/api/src/series/series.format.ts`, which the quality gate already lists as
 * a known duplicate *pair by file name*. Moving them into `series/` would rename the pair and the
 * gate would read it as a new clone; the api side is not this lane's to change. When the pair is
 * finally collapsed, this block is the half that goes.
 */
export const EPISODIC_FORMATS: ReadonlySet<string> = new Set([
  'TV',
  'TV_SHORT',
  'ONA',
  'OVA',
  'SPECIAL',
]);

/**
 * `true` when the entry is an episode-carrying series, so the rules preview can simulate the
 * automatic download of one episode. A film (`MOVIE`), a music video and an unclassified entry
 * answer `false`: there is no episode to choose.
 */
export const isEpisodicFormat = (format: string | null | undefined): boolean => {
  if (typeof format !== 'string') return false;
  return EPISODIC_FORMATS.has(format.trim().toUpperCase());
};
