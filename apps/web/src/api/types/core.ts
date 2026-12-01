/**
 * The small vocabulary every other contract module speaks: states, the runtime config and the
 * AniList metadata reads.
 */

/** `IMPORT_MODE` (contracts §Runtime configuration). */
export type ImportMode = 'copy' | 'hardlink' | 'auto';

/**
 * Queue state machine states (contracts §DTOs, `QueueItemDTO.state`). `swapped` is terminal for
 * one torrent: the tracker dropped it and moved the chain to the next candidate (T28.4).
 */
export type QueueState =
  | 'queued'
  | 'published'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/**
 * What a row is doing, as the screens read it (T71): the pipeline state with the player's
 * preparation leg folded in — `queued → preparing → downloading → importing → imported`, plus
 * `failed` (with a reason), `cancelled` and `swapped`. The api derives it; the web never does.
 */
export type QueuePhase =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/** Why the tracker dropped a torrent and asked for the next candidate (T28.4, wire vocabulary). */
export type QueueSwapReason = 'no_peers' | 'idle' | 'missing' | 'no_candidate' | 'manual';

/** Scorer verdict: `unsure` is surfaced to the user, never auto-grabbed. */
export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** Subtitle signal produced by the release-title parser. */
export type SubtitleVerdict = 'ptbr' | 'multi' | 'eng' | 'raw' | 'unknown';

/** `GET /health` — always 200; dependencies are reported instead of thrown. */
export interface HealthDTO {
  status: 'ok';
  db: 'ok' | 'down';
  hub: 'ok' | 'down';
  version: string;
}

/** `GET /config` — the non-secret subset the shell renders. */
export interface ConfigDTO {
  libraryPath: string;
  downloadsPath: string;
  hubUrl: string;
  importMode: ImportMode;
  version: string;
  indexers: string[];
}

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
  /**
   * T42 ranking number on search answers: `tier + titleScore` (3.x exact title, 2.x prefix,
   * 1.x every query token, 0.x some tokens). Absent on every other metadata read.
   */
  matchScore?: number;
  /**
   * T48: AniList's airing schedule by episode number (`episode → ISO-8601 UTC`), as the metadata
   * routes already answer it. The season tab reads it to tell a show that airs **today** from the
   * rest of the cour; optional because an api deployed before the field leaves it absent.
   */
  airDates?: Record<number, string>;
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
  relations: AnimeRelationDTO[];
  trackedSeriesId: number | null;
}
