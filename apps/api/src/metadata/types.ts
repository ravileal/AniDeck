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
   * AniList `bannerImage` (T37 F5): the wide artwork the TV series page paints behind the title.
   * `null` for the many entries AniList has no banner for — nothing is derived or substituted.
   */
  bannerImage: string | null;
  /**
   * AniList `genres` in AniList's own order, blanks dropped (`[]` when the entry has none).
   *
   * Optional not because AniList may omit it but so a hand-built `AnimeMetadata` literal written
   * before the field existed (specs, fixtures) stays valid; `mapAnimeMetadata` always sets it.
   */
  genres?: string[];
  /**
   * Studio names, **main studio first**, deduped — `studios[0]` is what the metadata line calls
   * "the studio". Empty when AniList lists no studio. Same optionality rule as `genres`.
   */
  studios?: string[];
  /** AniList `averageScore` 0–100; `null` while the entry is unrated. */
  averageScore?: number | null;
  /**
   * AniList `description`, normalised to plain text (tags stripped, entities decoded, whitespace
   * collapsed, capped at 2000 chars). `null` when AniList has no synopsis. Optional for the same
   * reason as `genres`: hand-built literals written before the field existed stay valid.
   */
  description?: string | null;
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

/**
 * One `Page.pageInfo` as far as this api trusts it (T63).
 *
 * Only `hasNextPage` is load-bearing: for a season query AniList answers `total: 5000, lastPage:
 * 100` on pages 1 and 2 and the real `117/3` only on the last page, so `total` is recorded for the
 * log and never used to decide when the list ends.
 */
export interface AniListPageInfo {
  /** `Page.currentPage`, or the page that was asked for when AniList omits it. */
  page: number;
  /** Entries per page the request asked for. */
  perPage: number;
  /** AniList `total`; unreliable before the last page (see above). */
  total: number | null;
  lastPage: number | null;
  hasNextPage: boolean;
}

/** One page of a cour: the entries plus the paging answer (T63). */
export interface AniListSeasonPage {
  entries: AnimeMetadata[];
  pageInfo: AniListPageInfo;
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
  bannerImage?: string | null;
  genres?: (string | null)[] | null;
  studios?: {
    edges?: (AniListStudioEdge | null)[] | null;
  } | null;
  averageScore?: number | null;
  /** HTML-ish synopsis, exactly as AniList ships it; `plainText()` normalises it. */
  description?: string | null;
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

/**
 * One `Media.studios.edges` entry: `isMain` lives on the **edge** (AniList's `StudioConnection`),
 * not on the `Studio` node, and `node.name` is the studio itself.
 */
export interface AniListStudioEdge {
  isMain?: boolean | null;
  node?: { name?: string | null } | null;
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
