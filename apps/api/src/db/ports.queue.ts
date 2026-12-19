import type {
  AcknowledgeOutboxInput,
  DownloadSwap,
  EnqueueOutboxMeta,
  FailedOutboxInput,
  ImportedFileEpisode,
  NewDownloadSwap,
  NewQueueItem,
  OutboxItem,
  PendingOutboxFailure,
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
  RearmOutboxInput,
} from './types.js';

/**
 * The queue port (task T1.1) — rows, transitions, swaps, translations and the mutation hook.
 *
 * Split out of `ports.ts`, which re-exports it. `null` means "not found"; `false` from a delete
 * means "nothing matched". Methods that persist a queue state validate it against the plan enum and
 * throw `InvalidQueueStateError` before writing.
 */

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
  /** Forgets one row (dismiss); its transitions cascade and nothing else is touched. */
  deleteById(id: string): Promise<boolean>;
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
   * Conditional `transition` (spec 59): writes only while the row is still in `expected`, so a
   * post-publish audit cannot overwrite a row another request cancelled meanwhile. Returns `null`
   * when the id is unknown or the state already moved.
   */
  transitionFrom(
    id: string,
    expected: QueueState,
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
   * Clears one episode from the removal stamp of **every** row of a series (T52): an import or a
   * scan placed the bytes again, so the stamp is no longer true. Returns the rows rewritten.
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
   * Moves one in-flight row to the front of the local queue: `queue_priority` becomes
   * max(priority)+1 and `jumped_at` is stamped. Never touches `state`.
   */
  markJumped(id: string, at: string): Promise<QueueItem | null>;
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
  /** Drops the refusals of these infohashes (lane api-episode-lifecycle); returns the row count. */
  unblockInfoHashes(infoHashes: readonly string[]): Promise<number>;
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
 * Durable outbox dedicated to `download.queued` (spec 59). `enqueueWithQueueItem` writes the
 * queue row, its creation transition and the frozen outbox row in one SQLite transaction;
 * `acknowledge` marks the delivery and its queue effect in one transaction too, so a crash can
 * only leave both pending and replay the same idempotency key.
 */
export interface OutboxRepository {
  enqueueWithQueueItem(
    input: NewQueueItem,
    payloadFor: (item: QueueItem) => object,
    meta: EnqueueOutboxMeta,
  ): Promise<{ item: QueueItem; outbox: OutboxItem }>;
  findOutboxById(id: string): Promise<OutboxItem | null>;
  findByQueueItemId(queueItemId: string): Promise<OutboxItem | null>;
  /** Pending rows ordered by `next_attempt_at` ascending. */
  listPending(): Promise<OutboxItem[]>;
  /**
   * Refreshes the frozen payload of a still-pending row (spec 59 extend/watch). A delivered,
   * failed or cancelled row is never rewritten; returns `null` when no pending row exists.
   */
  refreshPendingPayload(
    queueItemId: string,
    payload: object,
    at: string,
  ): Promise<OutboxItem | null>;
  /** Legacy `queued`+`hub_unavailable` rows that predate the outbox (no outbox row yet). */
  listQueuedWithoutActiveOutbox(): Promise<QueueItem[]>;
  /** Creates or re-arms the row for `queueItemId` as pending, resetting attempts/backoff. */
  rearm(input: RearmOutboxInput): Promise<OutboxItem>;
  /**
   * Atomic retry (spec 59): `failed → queued` (attempts + 1, visible error cleared) and the
   * pending re-arm of the same outbox row commit or roll back together. Returns `null` when the
   * row is no longer `failed` (or unknown).
   */
  rearmRetry(input: RearmOutboxInput): Promise<{ item: QueueItem; outbox: OutboxItem } | null>;
  recordPendingFailure(input: PendingOutboxFailure): Promise<OutboxItem | null>;
  failExhausted(input: FailedOutboxInput): Promise<OutboxItem | null>;
  failPermanent(input: FailedOutboxInput): Promise<OutboxItem | null>;
  acknowledge(
    input: AcknowledgeOutboxInput,
  ): Promise<{ item: QueueItem; outbox: OutboxItem } | null>;
  markCancelled(id: string, at: string): Promise<OutboxItem | null>;
}

/**
 * One player stop a delete could not confirm (S71): the player's `ref` for the
 * removed file and how many stop attempts it already survived.
 */
export interface PendingPlayerSession {
  readonly ref: string;
  readonly attempts: number;
}

/**
 * The persisted player-stop pending set (S71). The delete-side bookkeeping used to
 * live only in a process map, so an api restart forgot every refused stop and the
 * player kept the deleted episode's session/thumbs. Rows are upserted/deleted as
 * the in-memory set changes; the bounded queue is enforced by the owner.
 */
export interface PendingPlayerSessionsRepository {
  listPendingPlayerSessions(): Promise<PendingPlayerSession[]>;
  upsertPendingPlayerSession(ref: string, attempts: number): Promise<void>;
  deletePendingPlayerSession(ref: string): Promise<void>;
}
