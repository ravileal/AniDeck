import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { nowIso, parseQueueState, readCount } from '../codec.js';
import { InvalidQueueStateError } from '../errors.js';
import type { QueueRepository } from '../ports.js';
import { mapQueueItem, mapQueueTransition } from '../rows.js';
import type { QueueItemRow, QueueTransitionRow } from '../rows.js';
import type {
  NewQueueItem,
  QueueItem,
  QueueItemWithTransitions,
  QueueState,
  QueueTransition,
  QueueTransitionOptions,
} from '../types.js';
import { ACTIVE_QUEUE_STATES, isQueueState } from '../types.js';

const ITEMS = 'queue_items';
const TRANSITIONS = 'queue_item_transitions';

/**
 * knex implementation of `QueueRepository`.
 *
 * `state` is a string column, but every write is validated against the plan's enum first: an
 * invalid state throws `InvalidQueueStateError` before a single row is touched. Every state change
 * appends a transition row, including the creation (`null → queued`), so `GET /queue/:id` can return
 * the full history with the hub event id that caused each step.
 */
export class KnexQueueRepository implements QueueRepository {
  constructor(private readonly db: Knex) {}

  async create(input: NewQueueItem): Promise<QueueItem> {
    const state = input.state ?? 'queued';
    if (!isQueueState(state)) throw new InvalidQueueStateError(state);

    const timestamp = nowIso();
    const row: QueueItemRow = {
      id: input.id ?? randomUUID(),
      series_id: input.seriesId,
      release_id: input.releaseId ?? null,
      season: input.season ?? 1,
      episodes: JSON.stringify(input.episodes ?? []),
      magnet: input.magnet ?? null,
      torrent_url: input.torrentUrl ?? null,
      info_hash: input.infoHash ?? null,
      state,
      attempts: input.attempts ?? 0,
      last_error: null,
      created_at: timestamp,
      updated_at: timestamp,
    };

    await this.db.transaction(async (trx) => {
      await trx(ITEMS).insert(row);
      await trx(TRANSITIONS).insert({
        queue_item_id: row.id,
        from_state: null,
        to_state: state,
        event_id: null,
        at: timestamp,
      });
    });

    const created = await this.findById(row.id);
    if (!created) throw new Error('queue item insert succeeded but the row cannot be read back');
    return created;
  }

  async findById(id: string): Promise<QueueItem | null> {
    const row = await this.db<QueueItemRow>(ITEMS).where('id', id).first();
    return row ? mapQueueItem(row) : null;
  }

  async findByIdWithTransitions(id: string): Promise<QueueItemWithTransitions | null> {
    const item = await this.findById(id);
    if (!item) return null;
    return { ...item, transitions: await this.listTransitions(id) };
  }

  async list(filter: { state?: QueueState } = {}): Promise<QueueItem[]> {
    const query = this.db<QueueItemRow>(ITEMS).select('*');
    if (filter.state !== undefined) query.where('state', parseQueueState(filter.state));
    const rows = await query.orderBy('created_at', 'asc');
    return rows.map(mapQueueItem);
  }

  async findActiveByRelease(releaseId: number): Promise<QueueItem | null> {
    const row = await this.db<QueueItemRow>(ITEMS)
      .where('release_id', releaseId)
      .whereIn('state', [...ACTIVE_QUEUE_STATES])
      .orderBy('created_at', 'desc')
      .first();
    return row ? mapQueueItem(row) : null;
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
    });

    return this.findById(id);
  }

  async listTransitions(id: string): Promise<QueueTransition[]> {
    const rows = await this.db<QueueTransitionRow>(TRANSITIONS)
      .where('queue_item_id', id)
      .orderBy('id', 'asc');
    return rows.map(mapQueueTransition);
  }

  async count(): Promise<number> {
    return readCount(await this.db(ITEMS).count({ total: '*' }));
  }
}
