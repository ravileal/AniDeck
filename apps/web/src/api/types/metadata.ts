/**
 * The AniList reads: one entry, one ranked search answer, one relation edge, one cour and the
 * season query. Split out of `./core` when the metadata mirror grew its banner, schedule and
 * relation fields; `core` stays the vocabulary every module speaks.
 */

/** `GET /api/v1/metadata/search?q=&limit=` — AniList passthrough, cached server-side. */
export interface AnimeMetadataDTO {
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string | null;
  year: number | null;
  episodesTotal: number | null;
  status: string | null;
  coverImage: string | null;
  /** Normalised AniList synopsis (already plain text); `null` when AniList has none. */
  description?: string | null;
  /** AniList banner art (`null` when AniList has none); the TV screen paints it behind the title. */
  bannerImage: string | null;
  /** AniList genres in AniList's own order, blanks dropped (`[]` when the entry has none). */
  genres?: string[];
  /** Studio names, main studio first, deduped (`[]` when AniList lists no studio). */
  studios?: string[];
  /** AniList `averageScore` 0–100; `null` while the entry is unrated. */
  averageScore?: number | null;
  /**
   * T48: AniList's airing schedule by episode number (`episode → ISO-8601 UTC`), as the metadata
   * routes already answer it. The season tab reads it to tell a show that airs **today** from the
   * rest of the cour. `mapAnimeMetadata` always fills it — `{}` when AniList has no schedule.
   */
  airDates: Record<number, string>;
  /** AniList `relations.edges` in AniList order, deduped; `[]` when the entry has none. */
  relations: AnimeRelationDTO[];
}

/**
 * `GET /api/v1/metadata/search` — one ranked answer (api `MetadataSearchResultDto`): the entry plus
 * the number the route sorted on. `matchScore` is `tier + titleScore` (4.x exact title, 3.x prefix,
 * 2.x every typed word, 1.x every token, 0.x some tokens) and is not stored anywhere.
 */
export interface MetadataSearchResultDTO extends AnimeMetadataDTO {
  matchScore: number;
}

/** AniList's calendar seasons (T42), in calendar order. */
export type MediaSeason = 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL';

/** `GET /api/v1/metadata/season?season=&year=&limit=` query (T42). */
export interface SeasonalAnimeQuery {
  season?: MediaSeason;
  year?: number;
  limit?: number;
  /** 1-based AniList page of the cour (T63); omitted means page 1. */
  page?: number;
  /** `refresh=1` (T63): read past the api's per-window cache. */
  refresh?: boolean;
}

/** One `Media.relations` edge of the preview endpoint (api `AnimeRelation`, task T9.16). */
export interface AnimeRelationDTO {
  relationType: string;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  format: string | null;
  year: number | null;
  status: string | null;
  coverImage: string | null;
}

/**
 * `GET /api/v1/metadata/anilist/:id` — the metadata of one entry plus its relation edges and the
 * local series id, `null` while the entry is not tracked (task T9.16).
 */
export interface AnimePreviewDTO extends AnimeMetadataDTO {
  trackedSeriesId: number | null;
}
