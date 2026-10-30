/**
 * The metadata contract of task T2.1: what the rest of the api sees after AniList has been
 * queried. Field names follow `SeriesDTO` in `docs/contracts.md` (`anilistId`, `titleRomaji`,
 * `year`, `episodesTotal`, `coverImage`) so `POST /api/v1/series` can copy them almost verbatim
 * instead of remapping AniList's `seasonYear`/`episodes` at every call site.
 */
export interface AnimeMetadata {
  /** AniList media id — the stable key used by `getById` and `series.anilist_id`. */
  anilistId: number;
  /** MyAnimeList id (`idMal`); `null` for entries AniList has not linked. */
  malId: number | null;
  /** Never empty: falls back to english/native, then `AniList <id>` (see `mapAnimeMetadata`). */
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  /** AniList `synonyms`, verbatim order, empty strings dropped. */
  synonyms: string[];
  /** `TV`, `MOVIE`, `OVA`, `ONA`, `SPECIAL`, `MUSIC`; `null` when AniList omits it. */
  format: string | null;
  /** AniList `seasonYear`. */
  year: number | null;
  /** AniList `episodes`; `null` while a show is still unannounced/airing. */
  episodesTotal: number | null;
  /** AniList `status`: `FINISHED`, `RELEASING`, `NOT_YET_RELEASED`, `CANCELLED`, `HIATUS`. */
  status: string | null;
  /** `coverImage.large`, `null` when AniList has no artwork. */
  coverImage: string | null;
}

/** One `Media` node as AniList sends it. Every leaf is nullable in the schema. */
export interface AniListMediaNode {
  id: number;
  idMal?: number | null;
  title?: {
    romaji?: string | null;
    english?: string | null;
    native?: string | null;
  } | null;
  synonyms?: (string | null)[] | null;
  format?: string | null;
  seasonYear?: number | null;
  episodes?: number | null;
  status?: string | null;
  coverImage?: { large?: string | null } | null;
}
