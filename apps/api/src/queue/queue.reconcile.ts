/**
 * The row the download client no longer carries (T-orphan).
 *
 * A queue row is `published` because the torrent was handed to Transmission, not because the
 * client still holds it: a torrent removed outside the tracker (a manual delete, a client reset,
 * an executor restart that re-added nothing) leaves the row claiming a download that will never
 * happen. Nothing in the state machine notices — the health probe answers nothing about a hash the
 * client does not know, and a probe that answers nothing keeps the strikes untouched, forever.
 *
 * So one pass compares the rows in flight against the torrents the client actually lists:
 *
 * - only `queued`/`published` rows with a well-formed infohash are candidates — a settled row is
 *   not a download any more, and a hash the tracker cannot even look up is not a verdict;
 * - only after `TORRENT_RECONCILE_MIN_AGE_SECONDS` since the row **entered** its state: the
 *   executor adds the torrent a moment after `download.queued`, and a row judged in that gap would
 *   fail a download that is on its way;
 * - never when the client cannot be read (a network/RPC error is not "the torrent is gone"), and
 *   never for a row the user paused — its silence is the user's decision, exactly as in the
 *   watchdog;
 * - the row becomes `failed` with `torrent_missing`, which is the only honest word for it. Nothing
 *   is deleted and nothing is re-grabbed: the payload may still be on disk, and the retry is the
 *   user's (`POST /api/v1/queue/:id/retry`).
 */
import { Logger } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import type { OutboxRepository, QueueRepository } from '../db/ports.js';
import type { QueueItem, QueueTransition } from '../db/types.js';
import type { TransmissionPort } from './transmission.port.js';

/** `last_error` written when the client answers that it does not carry the row's torrent. */
export const TORRENT_MISSING = 'torrent_missing';

/** The two states in which the client is supposed to hold the torrent. */
export const RECONCILE_STATES = ['queued', 'published'] as const;

/** A v1 infohash as the tracker stores it; anything else cannot be looked up in the client. */
const INFO_HASH = /^[0-9a-f]{40}$/;

const logger = new Logger('QueueReconcile');

export interface ReconcileDeps {
  readonly queue: QueueRepository;
  readonly transmission: TransmissionPort;
  readonly config: AppConfig;
  /** Spec 59: a row with a pending `download.queued` outbox is not an orphan. */
  readonly outbox?: Pick<OutboxRepository, 'findByQueueItemId'> | null;
}

/** `true` while the row still has a pending outbox delivery waiting on the hub (spec 59). */
const hasPendingOutbox = async (deps: ReconcileDeps, queueItemId: string): Promise<boolean> => {
  if (deps.outbox === undefined || deps.outbox === null) return false;
  const row = await deps.outbox.findByQueueItemId(queueItemId);
  return row?.state === 'pending';
};

/** What one pass did; `ok:false` means the client could not be read and nothing was written. */
export interface ReconcileReport {
  readonly ok: boolean;
  /** Rows that were candidates (in flight, with an infohash) when the pass started. */
  readonly checked: number;
  /** Rows this pass moved to `failed` with `torrent_missing`. */
  readonly failed: number;
}

const EMPTY: ReconcileReport = { ok: true, checked: 0, failed: 0 };

const hashOf = (row: QueueItem): string => (row.infoHash ?? '').trim().toLowerCase();

/**
 * The rows a pass has an opinion about: in flight, named by an infohash, and not paused by the
 * user. The `RECONCILE_STATES` filter is also what keeps a row already `failed`/`done` (and one
 * that is still `importing`) out of every write this module makes.
 */
const candidates = async (queue: QueueRepository): Promise<QueueItem[]> => {
  const lists = await Promise.all(RECONCILE_STATES.map((state) => queue.list({ state })));
  return lists
    .flat()
    .filter((row) => INFO_HASH.test(hashOf(row)))
    .filter((row) => row.pausedAt === null || row.pausedAt === undefined);
};

/**
 * The infohashes the client holds, lower-cased; `null` when the question could not be answered.
 * `[]` is a legitimate answer (a client holding nothing) and must not be confused with it.
 */
const heldHashes = async (transmission: TransmissionPort): Promise<Set<string> | null> => {
  try {
    return new Set(
      (await transmission.listTorrentHashes()).map((hash) => hash.trim().toLowerCase()),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`could not list the torrents of the download client: ${message}`);
    return null;
  }
};

/** The instant the row entered its current state; `createdAt` when the audit trail is silent. */
const enteredAt = (row: QueueItem, transitions: readonly QueueTransition[] | undefined): number => {
  const stamps = (transitions ?? [])
    .filter((transition) => transition.to === row.state)
    .map((transition) => Date.parse(transition.at))
    .filter((at) => Number.isFinite(at));
  if (stamps.length > 0) return Math.max(...stamps);
  return Date.parse(row.createdAt);
};

/** The rows whose state is older than the grace window: the only ones a pass may accuse. */
const dueRows = (
  rows: readonly QueueItem[],
  transitions: ReadonlyMap<string, QueueTransition[]>,
  now: Date,
  minAgeSeconds: number,
): QueueItem[] =>
  rows.filter((row) => {
    const since = enteredAt(row, transitions.get(row.id));
    return Number.isFinite(since) && now.getTime() - since >= minAgeSeconds * 1_000;
  });

/**
 * Fails one row, but only while it is still in flight: a pass that races an import, a cancel or a
 * retry writes nothing, so a verdict about a torrent can never overwrite a fact about the row.
 */
const fail = async (deps: ReconcileDeps, id: string): Promise<boolean> => {
  const current = await deps.queue.findById(id);
  if (current === null) return false;
  if (!(RECONCILE_STATES as readonly string[]).includes(current.state)) return false;
  // Re-check right before the write: a retry can arm a fresh outbox between the list and here.
  if (await hasPendingOutbox(deps, id)) return false;
  const failed = await deps.queue.transition(id, 'failed', { lastError: TORRENT_MISSING });
  return failed !== null;
};

/**
 * One reconciliation pass. `now` is injected so the grace window is a pure comparison in tests.
 *
 * Throws only when the database itself fails; a client that cannot answer is a `warn` line and an
 * `ok:false` report, never a verdict — that is the false positive this module exists to avoid.
 */
export async function reconcileMissingTorrents(
  deps: ReconcileDeps,
  now: Date = new Date(),
): Promise<ReconcileReport> {
  const rows = await candidates(deps.queue);
  if (rows.length === 0) return EMPTY;

  const held = await heldHashes(deps.transmission);
  if (held === null) return { ok: false, checked: rows.length, failed: 0 };

  const transitions = await deps.queue.listTransitionsFor(rows.map((row) => row.id));
  const due = dueRows(rows, transitions, now, deps.config.torrentReconcileMinAgeSeconds);

  let failed = 0;
  for (const row of due) {
    if (held.has(hashOf(row))) continue;
    if (await hasPendingOutbox(deps, row.id)) continue;
    if (!(await fail(deps, row.id))) continue;
    failed += 1;
    logger.warn(`download ${row.id} failed with ${TORRENT_MISSING}: the client does not hold it`);
  }

  return { ok: true, checked: rows.length, failed };
}
