import type { AiringState } from '../series/series.airing.js';
import type {
  DescriptionTranslation,
  DownloadSwap,
  Episode,
  EpisodeFile,
  EpisodeFilter,
  EpisodeProgress,
  ImportedFileEpisode,
  NewDownloadSwap,
  NewEpisode,
  NewEpisodeFile,
  NewEpisodeProgress,
  NewQueueItem,
  NewRelease,
  NewSeries,
  PrepareState,
  QueueFileInfo,
  QueueHealthUpdate,
  QueueItem,
  QueueItemTranslation,
  QueueItemWithContext,
  QueueItemWithTransitions,
  QueueState,
  QueueSwapSummary,
  QueueTransition,
  QueueTransitionOptions,
  Release,
  ReleasePriceUpdate,
  Series,
  SeriesFilter,
  SeriesMetadataFacts,
  SeriesUpdate,
} from './types.js';

/**
 * Repository ports (task T1.1). Later phases (metadata, indexers, queue, importer) depend on these
 * interfaces, never on knex or on table shapes — every method takes and returns domain types.
 *
 * `null` means "not found"; `false` from a delete means "nothing matched". Methods that persist a
 * queue state validate it against the plan enum and throw `InvalidQueueStateError` before writing.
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
  findFile(episodeId: number): Promise<EpisodeFile | null>;
  /**
   * Removes the episode's file row, its `episode_progress` row **and** clears `has_file` in one
   * transaction (T47, completed by T52). `true` when a file row was deleted. The three writes are
   * one fact ("this episode has no file"), so a failure in one must not leave the others committed
   * — and a timing that outlives its file is exactly the state that made a deleted episode come
   * back watched.
   */
  removeFile(episodeId: number): Promise<boolean>;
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

export interface ReleaseRepository {
  insertMany(inputs: NewRelease[]): Promise<Release[]>;
  /**
   * Idempotent persistence for feed items (T9.7): identity is `(series_id, guid)`. A known item is
   * updated in place (same `id`, so `queue_items.release_id` keeps pointing at it) and a missing one
   * is inserted. Returns the persisted rows in input order.
   */
  upsertMany(inputs: NewRelease[]): Promise<Release[]>;
  /**
   * Persisted releases for a series, ordered exactly as the endpoint must return them:
   * accepted → unsure → rejected, then score desc, then seeders desc, with a row whose indexer
   * reported no count (`null`) behind every measured one (T23.1, T34.1). Note that the **served**
   * list additionally drops the dead rows (`seeders = 0`) — this repository method keeps them.
   */
  listBySeries(seriesId: number): Promise<Release[]>;
  findById(id: number): Promise<Release | null>;
  /**
   * Rewrites the rule's verdict for stored rows (T18.6): `parsed`, `score`, `verdict`,
   * `rejected_reason` and `reasons` by id, all in one transaction. It never touches `fetched_at`
   * (the TTL and the feed's tiebreak), the title, seeders, size or category — those are the feed's
   * facts, not the running rule's. Returns the number of rows actually updated.
   */
  updatePrice(updates: readonly ReleasePriceUpdate[]): Promise<number>;
  /** TTL cleanup (plan §4: releases are ephemeral, 7 days). Returns the number of deleted rows. */
  deleteExpired(olderThanDays?: number, now?: Date): Promise<number>;
  deleteBySeries(seriesId: number): Promise<number>;
  count(): Promise<number>;
}

export interface QueueRepository {
  /** Persists the initial row plus a transition `null → state` with `event_id = null`. */
  create(input: NewQueueItem): Promise<QueueItem>;
  findById(id: string): Promise<QueueItem | null>;
  findByIdWithTransitions(id: string): Promise<QueueItemWithTransitions | null>;
  list(filter?: { state?: QueueState }): Promise<QueueItem[]>;
  /** Queue rows joined with their series title and release provenance, newest first. */
  listWithContext(filter?: { state?: QueueState }): Promise<QueueItemWithContext[]>;
  /**
   * The same joined rows, scoped to one series (task T9.17). One query for the whole episode list,
   * so `GET …/episodes` never issues a queue query per row.
   */
  listBySeriesWithContext(seriesId: number): Promise<QueueItemWithContext[]>;
  /** Idempotency key for `POST /api/v1/queue`: the live row for a release, if any. */
  findActiveByRelease(releaseId: number): Promise<QueueItem | null>;
  /**
   * The in-flight row (`queued|published|downloading`) whose `episodes` names this number, whatever
   * release it came from (T53). A settled row — `imported`, `importing`, `failed`, `cancelled`,
   * `swapped` — is never answered: it is not a download working on the episode any more.
   */
  findActiveByEpisode(seriesId: number, season: number, episode: number): Promise<QueueItem | null>;
  /**
   * Every row of one watchdog chain, root included (T28.3), ascending by `swap_index`. The chain id
   * is the root's `id`; the root row itself stores `chain_id = NULL`.
   */
  listByChainWithContext(chainId: string): Promise<QueueItemWithContext[]>;
  /** Swaps already performed in a chain; the watchdog's `MAX_SWAPS` cap reads it (T28.3). */
  countSwapsInChain(chainId: string): Promise<number>;
  /** Infohashes the grab layer refuses for this series (the watchdog excludes them) (T28.3). */
  listBlockedInfoHashes(seriesId: number): Promise<string[]>;
  /** Blocks one infohash; an already blocked hash is a no-op (T28.3, same table as T6.2). */
  blockInfoHash(input: {
    infoHash: string;
    seriesId: number;
    releaseId: number | null;
    reason: string;
    at: string;
  }): Promise<void>;
  /** Persists one probe snapshot and its strike count, leaving the state alone (T28.3). */
  updateHealth(id: string, update: QueueHealthUpdate): Promise<QueueItem | null>;
  /**
   * Puts an existing row at the end of a watchdog chain (T28.3).
   *
   * The next candidate of a swap can already be in flight — `GrabService.grab` dedupes by release
   * and answers the live row instead of creating a second one — and that row then has to become the
   * chain's continuation, or the history would stop at the torrent that was dropped.
   */
  adoptIntoChain(
    id: string,
    chain: { chainId: string; swapIndex: number; swapReason: string },
  ): Promise<QueueItem | null>;
  /** Appends one swap attempt, with the resolved chain and series title (T28.3). */
  recordSwap(input: NewDownloadSwap): Promise<DownloadSwap>;
  /** The notification feed: newest first, within the window, capped by `limit` (T28.3). */
  listSwapsSince(since: string, limit: number): Promise<DownloadSwap[]>;
  /** Every swap of one chain, oldest first (T28.3 history endpoint). */
  listSwapsByChain(chainId: string): Promise<DownloadSwap[]>;
  /**
   * The `QueueItemDTO.swap` summary for a batch of rows in one query (T28.3). Keyed by queue item
   * id; a row with no swap at or after it is absent and the DTO answers `swap: null`.
   */
  findSwapSummaries(
    items: readonly Pick<QueueItem, 'id' | 'chainId' | 'swapIndex'>[],
  ): Promise<Map<string, QueueSwapSummary>>;
  /**
   * Moves the item to `to`, appends a `queue_item_transitions` row carrying the hub event id that
   * caused it, and returns the updated item (or `null` when the id is unknown). An invalid `to`
   * writes nothing and throws `InvalidQueueStateError`.
   */
  transition(
    id: string,
    to: QueueState,
    options?: QueueTransitionOptions,
  ): Promise<QueueItem | null>;
  /**
   * Rewrites the episode list of a row (T19.3); `lastError` is written in the same UPDATE. The
   * state does not change, so no transition row is written (the domain has no self-edge). Returns
   * the mapped row, `null` when the id is unknown — the same contract as `transition`.
   */
  setEpisodes(
    id: string,
    episodes: number[],
    options?: { lastError?: string | null },
  ): Promise<QueueItem | null>;
  /**
   * Records that the library file of `episodeNumber` was deleted after this row imported it
   * (T25.1). Appends to `removed_episodes` without touching `state`; returns `null` when the id is
   * unknown.
   */
  markEpisodeRemoved(id: string, episodeNumber: number): Promise<QueueItem | null>;
  /**
   * Clears one episode from the removal stamp of **every** row of a series (T52).
   *
   * The stamp means "the file the player still carries is not ours any more", which stops being
   * true the moment an import (or a library scan) places the bytes again. Left in place it grew
   * forever and kept the re-imported file refused as if it had been deleted. Returns the number of
   * rows actually rewritten; a series with no stamped row writes nothing.
   */
  clearEpisodeRemoved(seriesId: number, season: number, episodeNumber: number): Promise<number>;
  /** Stamps `download_removed_at` once the torrent payload was deleted (T25.1). */
  markDownloadRemoved(id: string, at: string): Promise<QueueItem | null>;
  /**
   * Writes the pause marker (T43), or clears it when `at` is `null` (resume). Never touches
   * `state`: a paused download is still the live download of its release.
   */
  markPaused(id: string, at: string | null): Promise<QueueItem | null>;
  /**
   * Writes the player preparation leg of a row (T71): `preparing` while the player accepts the
   * torrent, `ready` once it carries it, `failed` with the reason. Never touches `state`: the
   * download client's pipeline is not the player's business, and a player that never accepted the
   * magnet must not mark a live download as failed.
   */
  markPrepareState(
    id: string,
    state: PrepareState,
    error?: string | null,
  ): Promise<QueueItem | null>;
  /**
   * Drops every `target_exists` refusal for a series (T25.1). The conflict means "a different file
   * already occupies the target path", which a user fixing the conflict by hand (or by deleting the
   * episode) has resolved — the release must be grabbable again.
   */
  unblockSeries(seriesId: number, reason: string): Promise<number>;
  listTransitions(id: string): Promise<QueueTransition[]>;
  /** Transitions of several items at once, so the list never queries per row (no query for `[]`). */
  listTransitionsFor(ids: string[]): Promise<Map<string, QueueTransition[]>>;
  /**
   * The imported library files of several rows in one query (T26.1). The queue list is polled
   * every 3 s, so resolving files per row would add a round trip per row to every poll. Keyed by
   * queue item id; a row with nothing imported is absent, and the DTO answers `[]` for it.
   */
  listImportedFiles(
    items: readonly Pick<QueueItem, 'id' | 'seriesId' | 'season' | 'episodes'>[],
  ): Promise<Map<string, QueueFileInfo[]>>;
  /**
   * The episode an imported library file belongs to (T26.1): the exact path when it matches, else
   * the one file whose basename does. `null` when the tracker never imported that file — which the
   * translation subscriber answers with a 200 instead of an error.
   */
  findEpisodeByFile(file: string): Promise<ImportedFileEpisode | null>;
  /**
   * Upserts one `subtitle.status` delivery (T26.1), keyed by `(download_id, file)`: a re-delivery
   * of the same file rewrites its status instead of inserting a second row.
   */
  recordTranslation(input: {
    downloadId: string;
    status: string;
    reason: string | null;
    file: string;
    at: string;
  }): Promise<void>;
  /**
   * The newest translation of each row in one query (T26.1). A pack translates several files and
   * the row carries one status, so the most recent delivery is the one the screen shows. No query
   * for `[]`.
   */
  findTranslations(downloadIds: string[]): Promise<Map<string, QueueItemTranslation>>;
  count(): Promise<number>;
  /**
   * Registers the ONE listener called after every write that can change a `QueueItemDTO` (T29.1).
   *
   * The queue screen stopped polling, so the api has to know when a row changed without asking the
   * database on a timer. Hooking the repository — instead of each service that writes — means a new
   * mutation path is covered the day it is written, and the listener runs after the row is durable,
   * never before. A second call replaces the first: one app, one listener.
   */
  onMutation(listener: () => void): void;
}

/**
 * A release page as the cache keeps it (task T14.1). Immutable content per URL: a torrent's
 * description and file list never change, so a row is reused until LRU evicts it.
 */
export interface CachedDescription {
  readonly url: string;
  readonly indexer: string;
  readonly text: string;
  readonly files: string[];
  /**
   * File name → size in bytes (T22.2); `null` for a row written before sizes were extracted, `{}`
   * when the page listed no sizes.
   */
  readonly fileSizes: Readonly<Record<string, number>> | null;
  /**
   * Version of the parser that wrote the row (T22.3). A row written by an older parser is a miss, so
   * a repaired extractor re-reads its own pages instead of trusting a stale `{}` forever; `0` for a
   * row written before the column existed.
   */
  readonly parserVersion: number;
  /** ISO-8601 instant the page was last read; the clock of the 1-day TTL (T17.2). */
  readonly fetchedAt: string;
}

/**
 * Cache of release pages (task T14.1). `get`/`put` store the normalised description; `touch` records
 * a cache hit for the LRU clock, and `prune` keeps the table bounded.
 */
export interface DescriptionCacheRepository {
  get(url: string): Promise<CachedDescription | null>;
  put(entry: {
    url: string;
    indexer: string;
    text: string;
    files: readonly string[];
    fileSizes?: Readonly<Record<string, number>>;
    parserVersion: number;
  }): Promise<void>;
  touch(url: string): Promise<void>;
  /** Deletes everything but the `maxRows` most recently used rows; returns how many went. */
  prune(maxRows: number): Promise<number>;
  count(): Promise<number>;
}

/**
 * The settings key/value store (task T11.2). Values are opaque TEXT here; the scoring module owns
 * the JSON contract of the one key it writes (`scoring.profile`).
 */
export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Everything a Nest module needs to inject (see `nest.providers.ts`). */
export interface Repositories {
  readonly series: SeriesRepository;
  readonly episodes: EpisodeRepository;
  /** Playback progress per episode (T37 F5). */
  readonly progress: EpisodeProgressRepository;
  readonly releases: ReleaseRepository;
  readonly queue: QueueRepository;
  readonly settings: SettingsRepository;
  readonly descriptions: DescriptionCacheRepository;
}
