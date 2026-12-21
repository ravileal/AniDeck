import type { Release } from './release.types.js';
import type { OutboxOrigin, OutboxState, PrepareState, QueueState } from './states.js';

/**
 * The queue row as the repository answers it (T1.1). Every field the state machine reads lives
 * here; `QueueItemDTO` (apps/api/src/queue) narrows it for the wire.
 */
export interface QueueItem {
  /** UUID; doubles as `download_id` in every hub event (contracts §DTOs). */
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  magnet: string | null;
  torrentUrl: string | null;
  infoHash: string | null;
  state: QueueState;
  attempts: number;
  lastError: string | null;
  /**
   * Episode numbers whose library file was deleted after this row imported them (T25.1).
   * Optional so an older fixture/hand-built row stays valid; the repository always answers `[]`.
   */
  removedEpisodes?: number[];
  /** When the torrent payload under the download dir was deleted from the queue (T25.1). */
  downloadRemovedAt?: string | null;
  /**
   * When the user paused this download (T43). It is not a state: the row keeps its in-flight state
   * and the marker is what the screen, the DTO and the watchdog read. `null` (or absent) means the
   * torrent was never paused, or was resumed.
   */
  pausedAt?: string | null;
  /** Higher first in `GET /queue`; 0 means the row was never jumped (T-jumpq). */
  queuePriority: number;
  /** ISO-8601 UTC of the last jump; `null` when the row was never jumped (T-jumpq). */
  jumpedAt: string | null;
  /**
   * Root download id of the watchdog's swap chain (T28.3). `null` on the root row; reads fall back
   * to `id`, so rows created before the column existed need no backfill.
   */
  chainId?: string | null;
  /** 0 for the root tornado; one more for every replacement the watchdog grabbed. */
  swapIndex?: number;
  /** Why **this** row replaced the previous torrent: `no_peers` | `idle` | `missing`. */
  swapReason?: string | null;
  /** Verdict of the last health probe (`TorrentHealth.verdict`), or `null` when never probed. */
  healthVerdict?: string | null;
  /** ISO-8601 instant of that probe. */
  healthCheckedAt?: string | null;
  /** Validated `TorrentHealth` snapshot of that probe, stored as JSON; `null` when never probed. */
  healthDetails?: Record<string, unknown> | null;
  /** Consecutive bad probes; reset to 0 by `healthy`/`complete`/`stopped` (T28.3). */
  strikes?: number;
  /**
   * Player preparation leg (T71): `preparing` while the player is accepting the torrent, `ready`
   * once it carries it with a resolved playback, `failed` with `prepareError` as the reason.
   * `null`/absent for a row no submission prepared.
   */
  prepareState?: PrepareState | null;
  /** Why the preparation failed, in the api's own vocabulary (`player_unavailable`, …). */
  prepareError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One imported library file of a queue row, as the queue screen lists it (T26.1). */
export interface QueueFileInfo {
  /** Episode number the file belongs to, inside the row's own season. */
  episode: number;
  /** Absolute library path, as `episode_files.path` stores it. */
  path: string;
  size: number;
}

/**
 * One `subtitle.status` delivery the translator published for a file of a queue row (T26.1).
 *
 * Stored verbatim and keyed by `(download_id, file)`: a re-delivery of the same file updates the
 * row, because the hub retries and a translation of one file happens once. `status` stays a plain
 * string here — the api records what the translator said instead of rejecting a value it does not
 * know — and the DTO narrows it to the three the translator publishes.
 */
export interface QueueItemTranslation {
  downloadId: string;
  status: string;
  reason: string | null;
  file: string;
  /** ISO-8601 instant of the delivery, not of the translation. */
  at: string;
}

/** The episode an imported library file belongs to; the translation subscriber's lookup (T26.1). */
export interface ImportedFileEpisode {
  seriesId: number;
  season: number;
  number: number;
}

export interface QueueTransition {
  from: QueueState | null;
  to: QueueState;
  /** Hub event id that caused the transition (plan §4); null for the creation row. */
  eventId: number | null;
  at: string;
}

export interface QueueItemWithTransitions extends QueueItem {
  transitions: QueueTransition[];
}

/**
 * A queue row joined with the two things the UI needs to name it (T9.12): the series romaji title
 * and the release it came from. `release` is `null` only when `release_id` was nulled by
 * `ON DELETE SET NULL`; the series inner join cannot miss because the FK is `NOT NULL`.
 */
export interface QueueItemWithContext extends QueueItem {
  seriesTitle: string;
  release: Release | null;
}

export interface NewQueueItem {
  id?: string;
  seriesId: number;
  releaseId?: number | null;
  season?: number;
  episodes?: number[];
  magnet?: string | null;
  torrentUrl?: string | null;
  infoHash?: string | null;
  /** Defaults to `queued`; validated against the plan enum, invalid values persist nothing. */
  state?: QueueState;
  attempts?: number;
  /**
   * Player preparation leg (T71). A submission creates its row already `preparing`, so the phase the
   * 202 answers is the row's own value instead of a second write before the response.
   */
  prepareState?: PrepareState | null;
  /** Local queue order (T-jumpq); defaults to 0, the "never jumped" rank. */
  queuePriority?: number;
  /** Watchdog chain root (T28.3); omitted/null means this row is the root. */
  chainId?: string | null;
  /** Defaults to 0; the swap service writes the previous row's index + 1. */
  swapIndex?: number;
  /** Set only on a row the watchdog grabbed to replace a dead torrent. */
  swapReason?: string | null;
}

export interface QueueHealthUpdate {
  verdict: string;
  checkedAt: string;
  details: Record<string, unknown>;
  strikes: number;
}

export interface QueueTransitionOptions {
  /** Hub event id that caused this transition, captured from `publishEvent`. */
  eventId?: number | null;
  lastError?: string | null;
  /** Increment `attempts` (retry path). */
  bumpAttempts?: boolean;
}

/** One durable `download.queued` outbox row (spec 59), keyed one-to-one with its queue item. */
export interface OutboxItem {
  id: string;
  queueItemId: string;
  topic: 'download.queued';
  /** Same value as the queue/download id; the hub's global dedupe key. */
  idempotencyKey: string;
  /** Frozen `download.queued` JSON snapshot, sent verbatim on every attempt. */
  payload: Record<string, unknown>;
  state: OutboxState;
  origin: OutboxOrigin;
  /** Failed attempts so far (a successful delivery does not increment). */
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  hubEventId: number | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
}

export interface EnqueueOutboxMeta {
  outboxId: string;
  origin: OutboxOrigin;
  at: string;
}

export interface RearmOutboxInput {
  outboxId: string;
  queueItemId: string;
  payload: object;
  origin: OutboxOrigin;
  at: string;
}

export interface PendingOutboxFailure {
  id: string;
  attempts: number;
  lastStatus: number | null;
  lastError: string;
  nextAttemptAt: string;
  at: string;
  /** First-attempt failure records the visible `queued → queued` audit + `lastError`. */
  queueAudit: { queueItemId: string; lastError: string } | null;
}

export interface FailedOutboxInput {
  id: string;
  queueItemId: string;
  attempts: number;
  lastStatus: number | null;
  lastError: string;
  queueLastError: string;
  at: string;
}

export interface AcknowledgeOutboxInput {
  id: string;
  queueItemId: string;
  eventId: number;
  targetState: QueueState;
  status: number;
  at: string;
}
