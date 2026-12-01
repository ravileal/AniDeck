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
 * AniList `Media.format` semantics (T14.2), re-exported so every caller keeps importing them from
 * this barrel.
 *
 * The implementation is the domain package's `episodic-formats` entry point, not a copy: the api's
 * scoring preview and this screen ask the same question ("is this entry an episode of a season?")
 * and a divergence between them would be a preview that promises an episode neither side can grab.
 * The barrel re-exports instead of redefining, so the pair of files that used to be byte-identical
 * is now one file that both packages import.
 */
export {
  EPISODIC_FORMATS,
  isEpisodicFormat,
} from '@ravileal/anime-tracker-domain/episodic-formats';
