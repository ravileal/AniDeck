/**
 * The metadata contract of task T2.1: what the rest of the api sees after AniList has been
 * queried. Field names follow `SeriesDTO` in `docs/contracts.md` (`anilistId`, `titleRomaji`,
 * `year`, `episodesTotal`, `coverImage`) so `POST /api/v1/series` can copy them almost verbatim
 * instead of remapping AniList's `seasonYear`/`episodes` at every call site.
 */
/**
 * One edge of AniList's `Media.relations`: the sequel/prequel/alternative link the detail screen
 * turns into a navigation target. `titleRomaji` is always usable (english fallback at parse time).
 */
export interface AnimeRelation {
  /** AniList `relationType`: `SEQUEL`, `PREQUEL`, `SIDE_STORY`, `ALTERNATIVE`, … */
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
  /**
   * Airing schedule by episode number (task T9.17): `episode → ISO-8601 UTC` of `airingAt`.
   * Unusable nodes are dropped and an absent schedule is `{}`, never `null`.
   */
  airDates: Record<number, string>;
  /**
   * AniList `relations.edges`, in AniList order, deduped by `relationType + anilistId`. Empty for
   * a payload recorded before T9.3 (the field is simply absent).
   */
  relations: AnimeRelation[];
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
  airingSchedule?: {
    nodes?: (AniListAiringNode | null)[] | null;
  } | null;
  relations?: {
    edges?: (AniListRelationEdge | null)[] | null;
  } | null;
}

/** One `Media.airingSchedule.nodes` entry: `airingAt` is a Unix timestamp in seconds. */
export interface AniListAiringNode {
  episode?: number | null;
  airingAt?: number | null;
}

export interface AniListRelationEdge {
  relationType?: string | null;
  node?: {
    id?: number | null;
    idMal?: number | null;
    title?: { romaji?: string | null; english?: string | null } | null;
    format?: string | null;
    seasonYear?: number | null;
    status?: string | null;
    coverImage?: { large?: string | null } | null;
  } | null;
}
