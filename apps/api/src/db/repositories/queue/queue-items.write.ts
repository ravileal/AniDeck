import type { Knex } from 'knex';
import { nowIso } from '../../codec.js';
import { InvalidQueueStateError } from '../../errors.js';
import { buildQueueItemRow, mapQueueItem } from '../../rows.js';
import type { QueueItemRow } from '../../rows.js';
import type {
  NewQueueItem,
  PrepareState,
  QueueHealthUpdate,
  QueueItem,
  QueueState,
  QueueTransitionOptions,
} from '../../types.js';
import { isPrepareState, isQueueState } from '../../types.js';
import { ITEMS, OUTBOX, TRANSITIONS } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/**
 * What a write needs from the read side: the row it has just changed, mapped.
 *
 * An interface, not the query store, so a write depends on one read instead of every read the
 * repository exposes — and so the repository can hand over its own `findById`, which is exactly the
 * method the class this one came from called for each read-back.
 */
export interface QueueItemLookup {
  findById(id: string): Promise<QueueItem | null>;
}

/**
 * Writes the queue row plus its creation transition inside an existing transaction; shared with
 * the durable outbox's atomic enqueue so both tables commit or roll back together.
 */
export const insertQueueItemWithCreationTransition = async (
  trx: Knex.Transaction,
  row: QueueItemRow,
  state: QueueState,
  timestamp: string,
): Promise<void> => {
  await trx(ITEMS).insert(row);
  await trx(TRANSITIONS).insert({
    queue_item_id: row.id,
    from_state: null,
    to_state: state,
    event_id: null,
    at: timestamp,
  });
};

/**
 * The write side of `queue_items`: every state is validated against the plan's enum before a row is
 * touched, and every change appends its transition row — so `GET /queue/:id` is the full history.
 */
export class QueueItemWrites extends QueueStore {
  constructor(
    db: Knex,
    notify: () => void,
    private readonly lookup: QueueItemLookup,
  ) {
    super(db, notify);
  }

  async create(input: NewQueueItem): Promise<QueueItem> {
    const state = input.state ?? 'queued';
    if (!isQueueState(state)) throw new InvalidQueueStateError(state);

    const timestamp = nowIso();
    const row = buildQueueItemRow(input, state, timestamp);

    await this.db.transaction(async (trx) => {
      await insertQueueItemWithCreationTransition(trx, row, state, timestamp);
    });

    const created = await this.readBack(row.id);
    this.mutated();
    return created;
  }

  /** Dismiss's write: the row stops existing (`false` = the id was already gone). */
  async deleteById(id: string): Promise<boolean> {
    if ((await this.db(ITEMS).where('id', id).del()) === 0) return false;
    this.mutated();
    return true;
  }

  async transition(
    id: string,
    to: QueueState,
    options: QueueTransitionOptions = {},
  ): Promise<QueueItem | null> {
    if (!isQueueState(to)) throw new InvalidQueueStateError(to);

    const current = await this.findById(id);
    if (!current) return null;

    const timestamp = nowIso();
    const changes: Partial<QueueItemRow> = { state: to, updated_at: timestamp };
    if (options.lastError !== undefined) changes.last_error = options.lastError;
    if (options.bumpAttempts === true) changes.attempts = current.attempts + 1;

    await this.db.transaction(async (trx) => {
      await trx(ITEMS).where('id', id).update(changes);
      await trx(TRANSITIONS).insert({
        queue_item_id: id,
        from_state: current.state,
        to_state: to,
        event_id: options.eventId ?? null,
        at: timestamp,
      });
      // Spec 59: cancelling a row retires its pending outbox in the same transaction, so a
      // concurrent worker can never publish the cancelled download afterwards.
      if (to === 'cancelled') {
        await trx(OUTBOX)
          .where('queue_item_id', id)
          .where('state', 'pending')
          .update({ state: 'cancelled', updated_at: timestamp });
      }
    });

    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Spec 59 conditional transition: moves the row only while it is still in `expected`, so an
   * audit written after a publish can never resurrect a row another request cancelled meanwhile.
   * Returns `null` when the id is unknown or the state already moved.
   */
  async transitionFrom(
    id: string,
    expected: QueueState,
    to: QueueState,
    options: QueueTransitionOptions = {},
  ): Promise<QueueItem | null> {
    if (!isQueueState(to)) throw new InvalidQueueStateError(to);

    const timestamp = nowIso();
    const changed = await this.db.transaction(async (trx) => {
      const current = await trx<QueueItemRow>(ITEMS).where('id', id).first();
      if (current === undefined || current.state !== expected) return false;

      const changes: Partial<QueueItemRow> = { state: to, updated_at: timestamp };
      if (options.lastError !== undefined) changes.last_error = options.lastError;
      if (options.bumpAttempts === true) changes.attempts = current.attempts + 1;

      const updated = await trx(ITEMS).where('id', id).where('state', expected).update(changes);
      if (updated === 0) return false;
      await trx(TRANSITIONS).insert({
        queue_item_id: id,
        from_state: expected,
        to_state: to,
        event_id: options.eventId ?? null,
        at: timestamp,
      });
      if (to === 'cancelled') {
        await trx(OUTBOX)
          .where('queue_item_id', id)
          .where('state', 'pending')
          .update({ state: 'cancelled', updated_at: timestamp });
      }
      return true;
    });
    if (!changed) return null;

    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * T19.3: a live row learns about a second episode from the same pack. The list is persisted as a
   * sorted, de-duplicated JSON array; `lastError` rides in the same UPDATE because the row's state —
   * and therefore its transition history — must not change.
   */
  async setEpisodes(
    id: string,
    episodes: number[],
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    const current = await this.findById(id);
    if (!current) return null;

    const sorted = [...new Set(episodes)].sort((left, right) => left - right);
    const changes: Partial<QueueItemRow> = {
      episodes: JSON.stringify(sorted),
      updated_at: nowIso(),
    };
    if (options.lastError !== undefined) changes.last_error = options.lastError;

    await this.db<QueueItemRow>(ITEMS).where('id', id).update(changes);
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  async markEpisodeRemoved(id: string, episodeNumber: number): Promise<QueueItem | null> {
    const current = await this.findById(id);
    if (current === null) return null;

    const episodes = [...new Set([...(current.removedEpisodes ?? []), episodeNumber])].sort(
      (left, right) => left - right,
    );
    await this.db(ITEMS)
      .where('id', id)
      .update({ removed_episodes: JSON.stringify(episodes), updated_at: nowIso() });
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Clears one episode from the removal stamp of every row of a series (T52): the moment the bytes
   * are placed again the stamp is false, and the producing row of a re-grab can be an older one.
   */
  async clearEpisodeRemoved(
    seriesId: number,
    season: number,
    episodeNumber: number,
  ): Promise<number> {
    const rows = (await this.db<QueueItemRow>(ITEMS).where('series_id', seriesId)).map(
      mapQueueItem,
    );
    const stamped = rows.filter(
      (row) => row.season === season && (row.removedEpisodes ?? []).includes(episodeNumber),
    );
    if (stamped.length === 0) return 0;

    const timestamp = nowIso();
    await this.db.transaction(async (trx) => {
      for (const row of stamped) {
        const episodes = (row.removedEpisodes ?? []).filter((number) => number !== episodeNumber);
        await trx(ITEMS)
          .where('id', row.id)
          .update({ removed_episodes: JSON.stringify(episodes), updated_at: timestamp });
      }
    });
    this.mutated();
    return stamped.length;
  }

  async markDownloadRemoved(id: string, at: string): Promise<QueueItem | null> {
    const updated = await this.db(ITEMS)
      .where('id', id)
      .update({ download_removed_at: at, updated_at: at });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Writes or clears the pause marker of one row (T43).
   *
   * `at` is the instant the client accepted the stop; `null` is the resume, which clears the marker
   * so the watchdog sees the row again. The state is deliberately untouched: pausing is an
   * operation on the torrent, not an edge of the state machine. Returns `null` for an unknown id.
   */
  async markPaused(id: string, at: string | null): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({ paused_at: at, updated_at: at ?? nowIso() });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Moves one row to the front of the local queue (T-jumpq). The rank is computed by SQLite in the
   * same UPDATE, so two concurrent jumps cannot both read the old maximum, and nothing else is read
   * before writing. The state is untouched: a jump changes which torrent runs next, not where the
   * row is in the state machine.
   */
  async markJumped(id: string, at: string): Promise<QueueItem | null> {
    const updated = await this.db.transaction(async (trx): Promise<number> => {
      const changed = await trx(ITEMS)
        .where('id', id)
        .update({
          queue_priority: trx.raw('(select coalesce(max(queue_priority), 0) + 1 from queue_items)'),
          jumped_at: at,
          updated_at: at,
        });
      return changed;
    });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  async markPrepareState(
    id: string,
    state: PrepareState,
    error: string | null = null,
  ): Promise<QueueItem | null> {
    if (!isPrepareState(state)) throw new InvalidQueueStateError(state);
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({ prepare_state: state, prepare_error: error, updated_at: nowIso() });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /** Persists one probe snapshot and its strike count without touching the state (T28.3). */
  async updateHealth(id: string, update: QueueHealthUpdate): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({
        health_verdict: update.verdict,
        health_checked_at: update.checkedAt,
        health_details: JSON.stringify(update.details),
        strikes: update.strikes,
      });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Puts an existing row at the end of a watchdog chain (T28.3), clearing the strikes that belonged
   * to the torrent it replaces: the new torrent has not been judged yet.
   */
  async adoptIntoChain(
    id: string,
    chain: { chainId: string; swapIndex: number; swapReason: string },
  ): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS).where('id', id).update({
      chain_id: chain.chainId,
      swap_index: chain.swapIndex,
      swap_reason: chain.swapReason,
      strikes: 0,
      health_verdict: null,
      health_checked_at: null,
      health_details: null,
    });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  private async findById(id: string): Promise<QueueItem | null> {
    return this.lookup.findById(id);
  }

  /** The read-back of a just-inserted row; a missing row is a broken insert, not a "not found". */
  private async readBack(id: string): Promise<QueueItem> {
    const created = await this.findById(id);
    if (!created) throw new Error('queue item insert succeeded but the row cannot be read back');
    return created;
  }
}
