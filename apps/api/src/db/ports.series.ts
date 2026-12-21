import type { AiringState } from '../series/series.airing.js';
import type {
  DescriptionTranslation,
  Episode,
  EpisodeFile,
  EpisodeFilePlayback,
  EpisodeFilter,
  EpisodeProgress,
  NewEpisode,
  NewEpisodeFile,
  NewEpisodeProgress,
  NewSeries,
  Series,
  SeriesFilter,
  SeriesMetadataFacts,
  SeriesUpdate,
} from './types.js';

/**
 * The series, episode and playback-progress ports (task T1.1) — the library side of the schema.
 * `ports.ts` re-exports this file with the others, so a consumer keeps importing `./ports.js`.
 */

export interface SeriesRepository {
  list(filter?: SeriesFilter): Promise<Series[]>;
  findById(id: number): Promise<Series | null>;
  findByAnilistId(anilistId: number): Promise<Series | null>;
  /**
   * T42 — the local half of the metadata search: rows whose four title fields (`title_romaji`,
   * `title_english`, `title_native` and the JSON `synonyms` column) contain **every** token.
   *
   * This is the fallback for a term AniList's `search:` does not index — a synonym the tracker
   * stores, a native title, an alternate romanisation. It is deliberately a `LIKE` scan over the
   * four columns and not FTS5: the schema owns no FTS index, and a token set is already selective
   * enough for a library of dozens of rows. `tokens` are expected normalised (letters/digits only);
   * anything else is escaped before it reaches SQL. Ordered by id so repeated searches are stable;
   * `limit` caps the candidates the ranking stage has to score.
   */
  searchTitles(tokens: readonly string[], limit: number): Promise<Series[]>;
  /** Throws `DuplicateAnilistIdError` when `anilistId` is already tracked. */
  create(input: NewSeries): Promise<Series>;
  /** Patch semantics: omitted fields are untouched; returns `null` when the series is gone. */
  update(id: number, patch: SeriesUpdate): Promise<Series | null>;
  /**
   * Overwrites the three derived airing columns (task T10.1) and returns the refreshed row, or
   * `null` when it is gone. Dedicated so the airing scan never has to widen `SeriesUpdate` — these
   * facts are written by the tracker, not patched by the user.
   */
  updateAiring(id: number, airing: AiringState): Promise<Series | null>;
  /**
   * Overwrites `banner_image` and returns the refreshed row, or `null` when it is gone (T37 F5).
   * Dedicated like `updateAiring`: the banner is a metadata fact the refresh owns, so no request DTO
   * can reach it. Called by the airing scan — the existing metadata refresh — when AniList answers a
   * banner the stored row does not have yet.
   */
  updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null>;
  /**
   * Backfills the three AniList appearance facts — `genres`, `studios`, `average_score` — plus the
   * normalised synopsis, and returns the refreshed row, or `null` when it is gone.
   *
   * Additive: a value the incoming facts do not carry (empty array, `null` score, blank synopsis)
   * never clears what the row already stores, so one refresh that answered nothing cannot erase
   * yesterday's genres. Called by the metadata refresh — the airing scan, the per-series refresh
   * route and the batch backfill — with the payload it already fetched.
   */
  updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null>;
  /**
   * Overwrites the pt-BR synopsis pair (T41) and returns the refreshed row, or `null` when it is
   * gone. Dedicated because its semantics are *not* additive: a changed original with a failed
   * translation must clear the previous text, so the DTO falls back to the original instead of
   * serving the translation of a synopsis that no longer exists.
   */
  updateDescriptionTranslation(
    id: number,
    translation: DescriptionTranslation,
  ): Promise<Series | null>;
  /**
   * The series whose stored AniList appearance is incomplete — `banner_image IS NULL` or `genres`
   * empty — in any `airing_status`, ordered by id and capped at `limit`.
   *
   * This is the batch backfill's work list: the airing scan only ever visits `RELEASING` series, so
   * a `FINISHED` show keeps a `null` banner forever without a status-agnostic read like this one.
   */
  listNeedingMetadata(limit: number): Promise<Series[]>;
  /** How many rows {@link listNeedingMetadata} still selects — the backfill's `remaining` count. */
  countNeedingMetadata(): Promise<number>;
  /** Cascades episodes, files, releases and queue items (FKs are ON DELETE CASCADE). */
  delete(id: number): Promise<boolean>;
  count(): Promise<number>;
}

export interface EpisodeRepository {
  listBySeries(seriesId: number, filter?: EpisodeFilter): Promise<Episode[]>;
  findById(id: number): Promise<Episode | null>;
  /**
   * Materialises the AniList episode list. Idempotent on `(series_id, season, number)`: an episode
   * that already exists is left untouched and returned, so re-adding a series never duplicates.
   */
  createMany(seriesId: number, episodes: NewEpisode[]): Promise<Episode[]>;
  setMonitored(id: number, monitored: boolean): Promise<Episode | null>;
  setHasFile(id: number, hasFile: boolean): Promise<Episode | null>;
  /**
   * Writes the user's own "assistido" marker (T45). Unmarking also drops the stored playback
   * progress, so the derived watched verdict cannot immediately re-assert what the user just
   * cleared.
   */
  setWatched(id: number, watched: boolean): Promise<Episode | null>;
  /** One file per episode; re-importing replaces the row (same `episode_id`). */
  saveFile(input: NewEpisodeFile): Promise<EpisodeFile>;
  /** The scan's write: `true` when it created the row, `false` when the episode already had a file. */
  saveFileIfAbsent(input: NewEpisodeFile): Promise<boolean>;
  findFile(episodeId: number): Promise<EpisodeFile | null>;
  /** The file row recorded at `path` (the column `episode_files.path`), else `null`. */
  findFileByPath(path: string): Promise<EpisodeFile | null>;
  /**
   * Persists the playback verdict against the row recorded at `path` (spec 58). `null` clears the
   * verdict and identity (unverified). Answers how many file rows changed.
   */
  saveFilePlaybackByPath(path: string, playback: EpisodeFilePlayback | null): Promise<number>;
  /** Clears the stored verdict/identity of every file row recorded at one of `paths`. */
  clearFilePlaybackByPaths(paths: readonly string[]): Promise<number>;
  /**
   * Removes the episode's file row, its `episode_progress` row **and** clears `has_file` in one
   * transaction (T47, completed by T52). `true` when a file row was deleted. The three writes are
   * one fact ("this episode has no file"), so a failure in one must not leave the others committed
   * — and a timing that outlives its file is exactly the state that made a deleted episode come
   * back watched.
   * `options.clearWatched` is the episode-file delete's flag; the queue cancel omits it (T45).
   */
  removeFile(episodeId: number, options?: { clearWatched?: boolean }): Promise<boolean>;
  countBySeries(seriesId: number): Promise<number>;
}

/**
 * Where playback stopped, one row per episode (T37 F5).
 *
 * Reads are batched per series because the TV series page asks for the whole season at once; the
 * `watched` verdict is not part of this interface — it is the HTTP layer's derivation from the 15%
 * threshold, so the persistence layer never holds a second copy of that rule.
 */
export interface EpisodeProgressRepository {
  find(episodeId: number): Promise<EpisodeProgress | null>;
  /** Every progress row of a series, keyed by episode id (one query for the whole list). */
  listBySeries(seriesId: number): Promise<Map<number, EpisodeProgress>>;
  /** Insert or rewrite the episode's position; `durationSeconds` is always `> 0`. */
  upsert(input: NewEpisodeProgress): Promise<EpisodeProgress>;
}
