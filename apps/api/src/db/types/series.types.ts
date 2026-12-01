import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';

/** The series aggregate as the repository answers it (T1.1); every derived column is decoded. */
export interface Series {
  id: number;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string;
  year: number | null;
  episodesTotal: number | null;
  rootFolder: string;
  monitored: boolean;
  /** Queue the best release of every missing episode when the series is added (T9.18). */
  autoDownload: boolean;
  coverImage: string | null;
  /**
   * AniList `bannerImage` (T37 F5): the wide artwork the TV series page paints behind the title.
   * `null` when AniList has none, and for a row created before the column existed — the airing scan
   * fills it on the next refresh that reads the entry. Optional only so a hand-built fixture written
   * before the column existed stays valid; the repository always answers a value (or `null`).
   */
  bannerImage?: string | null;
  /**
   * AniList `genres` in AniList's own order (genre chips on the TV series page). Optional only so a
   * hand-built fixture written before the column existed stays valid; the repository always answers
   * an array (`[]` for a row written before the migration).
   */
  genres?: string[];
  /**
   * Studio names, main studio first — the TV screen prints `studios[0]` as "the studio". Same
   * optionality rule as `genres`.
   */
  studios?: string[];
  /** AniList `averageScore` 0–100; `null` for an unrated entry or a row older than the column. */
  averageScore?: number | null;
  /**
   * AniList `description` normalised to plain text (tags stripped, whitespace collapsed, capped).
   * `null` for an entry with no synopsis and for a row written before the column existed. Optional
   * only so a hand-built fixture written before the column stays valid, like `bannerImage`.
   */
  description?: string | null;
  /**
   * The same synopsis in pt-BR, produced by the stack's translator (T41). `null` while no
   * translation exists — the DTO then serves `description`, the original. Never substituted for
   * `description`: the original is preserved so a translation can always be redone or compared.
   */
  descriptionPt?: string | null;
  /** When `descriptionPt` was produced, ISO-8601 UTC; `null` exactly while there is no translation. */
  descriptionTranslatedAt?: string | null;
  /**
   * The season of the franchise this item is (task T9.15): `1` for an entry with no AniList
   * prequel, `2` for its sequel, etc. Episodes, search and coverage are scoped to it.
   */
  seasonIndex: number;
  /** Persisted scoring profile (T9.11); `null` means the scorer uses the defaults. */
  scoreProfile: SeriesScoreProfile | null;
  /**
   * AniList `status` verbatim (T10.1): `RELEASING`, `FINISHED`, `NOT_YET_RELEASED`, `CANCELLED`,
   * `HIATUS`. `null` for a row created before the column existed.
   */
  airingStatus: string | null;
  /**
   * The first episode AniList reports as not yet aired (T10.1), or `null` when the status is not
   * `RELEASING` / no future episode is known. Derived, never user input.
   */
  nextEpisodeNumber: number | null;
  /** That episode's ISO-8601 UTC airing time; `null` exactly when `nextEpisodeNumber` is. */
  nextEpisodeAt: string | null;
  /** ISO-8601 UTC with milliseconds (contracts §HTTP conventions). */
  createdAt: string;
}

export interface NewSeries {
  anilistId: number;
  malId?: number | null;
  titleRomaji: string;
  titleEnglish?: string | null;
  titleNative?: string | null;
  synonyms?: string[];
  format: string;
  year?: number | null;
  episodesTotal?: number | null;
  rootFolder: string;
  monitored?: boolean;
  /** Defaults to `true` (the column default): the add queues the missing episodes (T9.18). */
  autoDownload?: boolean;
  coverImage?: string | null;
  /** AniList `bannerImage` (T37 F5); omitted stores `null`, exactly like `coverImage`. */
  bannerImage?: string | null;
  /** AniList `genres`; omitted stores `'[]'`. */
  genres?: string[];
  /** Studio names, main studio first; omitted stores `'[]'`. */
  studios?: string[];
  /** AniList `averageScore`; omitted stores `NULL` (unrated, never `0`). */
  averageScore?: number | null;
  /** Normalised AniList synopsis; omitted stores `NULL` (an entry with no synopsis). */
  description?: string | null;
  /** Pt-BR synopsis, when the add path already has one (T41); omitted stores `NULL`. */
  descriptionPt?: string | null;
  /** When `descriptionPt` was produced; omitted stores `NULL`. */
  descriptionTranslatedAt?: string | null;
  /** Resolved by `resolveSeasonIndex` at add time; the column default is `1`. */
  seasonIndex?: number;
  /**
   * Derived airing facts (T10.1), written by the add path and the scan — never by a request DTO.
   * Omitted means `null`: a row created before the columns existed stays honestly unknown.
   */
  airingStatus?: string | null;
  nextEpisodeNumber?: number | null;
  nextEpisodeAt?: string | null;
}

/**
 * The user-editable patch of a series. Deliberately narrower than `NewSeries`: the three airing
 * columns (T10.1) are derived facts written by `SeriesRepository.updateAiring`, so no PATCH path
 * can reach them.
 */
export interface SeriesUpdate {
  titleRomaji?: string;
  rootFolder?: string;
  monitored?: boolean;
  autoDownload?: boolean;
  /** `null` clears the stored profile (the reset path); omitted leaves it untouched. */
  scoreProfile?: SeriesScoreProfile | null;
  /** The identity fact is stable, but the column is patchable like every other scalar. */
  seasonIndex?: number;
}

/**
 * The three AniList appearance facts the TV series page reads (genre chips, main studio, score
 * badge). Written by the add path and by the metadata refresh — never patched by a request DTO.
 */
export interface SeriesMetadataFacts {
  /** AniList `genres`, AniList order, blanks dropped. `[]` means "AniList answered none". */
  genres: string[];
  /** Studio names, main studio first, deduped. */
  studios: string[];
  /** AniList `averageScore` 0–100, or `null` when the entry is unrated. */
  averageScore: number | null;
  /**
   * Normalised AniList synopsis, or `null` when the entry has none. Like the other facts this is
   * additive: `null`/empty never clears what the row already carries.
   */
  description?: string | null;
}

/**
 * The pt-BR synopsis pair (T41). `null` in both fields clears a stale translation; a value writes
 * the translation and the instant it was produced in one statement, so the two can never disagree.
 */
export interface DescriptionTranslation {
  descriptionPt: string | null;
  translatedAt: string | null;
}

export interface SeriesFilter {
  monitored?: boolean;
}
