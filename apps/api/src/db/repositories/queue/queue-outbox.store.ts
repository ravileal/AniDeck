import type { Knex } from 'knex';
import { InvalidQueueStateError } from '../../errors.js';
import { buildQueueItemRow, mapOutboxItem, mapQueueItem } from '../../rows.js';
import type { QueueItemRow, QueueOutboxRow } from '../../rows.js';
import type {
  AcknowledgeOutboxInput,
  EnqueueOutboxMeta,
  FailedOutboxInput,
  NewQueueItem,
  OutboxItem,
  PendingOutboxFailure,
  QueueItem,
  QueueState,
  RearmOutboxInput,
} from '../../types.js';
import { isQueueState } from '../../types.js';
import { ITEMS, OUTBOX, TRANSITIONS } from './queue-schema.js';
import { QueueStore } from './queue-store.js';
import { insertQueueItemWithCreationTransition } from './queue-items.write.js';

/**
 * Persistence of `queue_outbox` (spec 59): atomic enqueue with its queue row, pending/failed
 * updates, re-arm and delivery acknowledgement with the queue transition in the same transaction.
 */
export class QueueOutboxStore extends QueueStore {
  constructor(db: Knex, notify: () => void) {
    super(db, notify);
  }

  async enqueueWithQueueItem(
    input: NewQueueItem,
    payloadFor: (item: QueueItem) => object,
    meta: EnqueueOutboxMeta,
  ): Promise<{ item: QueueItem; outbox: OutboxItem }> {
    const state: QueueState = input.state ?? 'queued';
    if (!isQueueState(state)) throw new InvalidQueueStateError(state);
    const row = buildQueueItemRow(input, state, meta.at);

    const result = await this.db.transaction(async (trx) => {
      await insertQueueItemWithCreationTransition(trx, row, state, meta.at);
      const item = mapQueueItem(row);
      const outboxRow: QueueOutboxRow = {
        id: meta.outboxId,
        queue_item_id: row.id,
        topic: 'download.queued',
        idempotency_key: row.id,
        payload: JSON.stringify(payloadFor(item)),
        state: 'pending',
        origin: meta.origin,
        attempts: 0,
        last_status: null,
        last_error: null,
        next_attempt_at: meta.at,
        hub_event_id: null,
        created_at: meta.at,
        updated_at: meta.at,
        delivered_at: null,
      };
      await trx(OUTBOX).insert(outboxRow);
      return { item, outbox: mapOutboxItem(outboxRow) };
    });
    this.mutated();
    return result;
  }

  async findOutboxById(id: string): Promise<OutboxItem | null> {
    const row = await this.db<QueueOutboxRow>(OUTBOX).where('id', id).first();
    return row ? mapOutboxItem(row) : null;
  }

  async findByQueueItemId(queueItemId: string): Promise<OutboxItem | null> {
    const row = await this.db<QueueOutboxRow>(OUTBOX).where('queue_item_id', queueItemId).first();
    return row ? mapOutboxItem(row) : null;
  }

  async listPending(): Promise<OutboxItem[]> {
    const rows = await this.db<QueueOutboxRow>(OUTBOX)
      .where('state', 'pending')
      .orderBy('next_attempt_at', 'asc')
      .orderBy('created_at', 'asc');
    return rows.map(mapOutboxItem);
  }

  async refreshPendingPayload(
    queueItemId: string,
    payload: object,
    at: string,
  ): Promise<OutboxItem | null> {
    const updated = await this.db<QueueOutboxRow>(OUTBOX)
      .where('queue_item_id', queueItemId)
      .where('state', 'pending')
      .update({ payload: JSON.stringify(payload), updated_at: at });
    if (updated === 0) return null;
    const row = await this.db<QueueOutboxRow>(OUTBOX)
      .where('queue_item_id', queueItemId)
      .where('state', 'pending')
      .first();
    if (row === undefined) return null;
    this.mutated();
    return mapOutboxItem(row);
  }

  /**
   * Spec 59 legacy/crash reconciliation: every `queued` row without an outbox in an active state
   * (`pending`, `delivered`, `cancelled`) — including rows whose outbox was `failed` or lost
   * between writes — is handed to the boot reconcile to be re-armed or failed visibly.
   */
  async listQueuedWithoutActiveOutbox(): Promise<QueueItem[]> {
    const queued = await this.db<QueueItemRow>(ITEMS)
      .where('state', 'queued')
      .orderBy('created_at', 'asc');
    if (queued.length === 0) return [];
    const active = await this.db<QueueOutboxRow>(OUTBOX)
      .whereIn(
        'queue_item_id',
        queued.map((row) => row.id),
      )
      .whereIn('state', ['pending', 'delivered', 'cancelled'])
      .select('queue_item_id');
    const covered = new Set(active.map((row) => row.queue_item_id));
    return queued.filter((row) => !covered.has(row.id)).map(mapQueueItem);
  }

  async rearm(input: RearmOutboxInput): Promise<OutboxItem> {
    const updated = await this.db.transaction((trx) => this.armPending(trx, input));
    this.mutated();
    return updated;
  }

  async rearmRetry(
    input: RearmOutboxInput,
  ): Promise<{ item: QueueItem; outbox: OutboxItem } | null> {
    const result = await this.db.transaction(async (trx) => {
      const itemRow = await trx<QueueItemRow>(ITEMS).where('id', input.queueItemId).first();
      if (itemRow === undefined || itemRow.state !== 'failed') return null;

      const moved = await trx<QueueItemRow>(ITEMS)
        .where('id', itemRow.id)
        .where('state', 'failed')
        .update({
          state: 'queued',
          attempts: itemRow.attempts + 1,
          last_error: null,
          updated_at: input.at,
        });
      if (moved === 0) return null;
      await trx(TRANSITIONS).insert({
        queue_item_id: itemRow.id,
        from_state: 'failed',
        to_state: 'queued',
        event_id: null,
        at: input.at,
      });
      const outbox = await this.armPending(trx, input);
      const item = await trx<QueueItemRow>(ITEMS).where('id', itemRow.id).first();
      if (item === undefined) return null;
      return { item: mapQueueItem(item), outbox };
    });
    if (result !== null) this.mutated();
    return result;
  }

  private async armPending(trx: Knex.Transaction, input: RearmOutboxInput): Promise<OutboxItem> {
    const existing = await trx<QueueOutboxRow>(OUTBOX)
      .where('queue_item_id', input.queueItemId)
      .first();
    if (existing !== undefined) {
      await trx<QueueOutboxRow>(OUTBOX)
        .where('id', existing.id)
        .update({
          payload: JSON.stringify(input.payload),
          state: 'pending',
          origin: input.origin,
          attempts: 0,
          last_status: null,
          last_error: null,
          next_attempt_at: input.at,
          hub_event_id: null,
          updated_at: input.at,
          delivered_at: null,
        });
      const row = await trx<QueueOutboxRow>(OUTBOX).where('id', existing.id).first();
      if (row !== undefined) return mapOutboxItem(row);
    }
    const row: QueueOutboxRow = {
      id: input.outboxId,
      queue_item_id: input.queueItemId,
      topic: 'download.queued',
      idempotency_key: input.queueItemId,
      payload: JSON.stringify(input.payload),
      state: 'pending',
      origin: input.origin,
      attempts: 0,
      last_status: null,
      last_error: null,
      next_attempt_at: input.at,
      hub_event_id: null,
      created_at: input.at,
      updated_at: input.at,
      delivered_at: null,
    };
    await trx(OUTBOX).insert(row);
    return mapOutboxItem(row);
  }

  async recordPendingFailure(input: PendingOutboxFailure): Promise<OutboxItem | null> {
    const updated = await this.db.transaction(async (trx) => {
      const changed = await trx<QueueOutboxRow>(OUTBOX)
        .where('id', input.id)
        .where('state', 'pending')
        .update({
          attempts: input.attempts,
          last_status: input.lastStatus,
          last_error: input.lastError,
          next_attempt_at: input.nextAttemptAt,
          updated_at: input.at,
        });
      if (changed === 0) return null;
      if (input.queueAudit !== null) {
        await this.auditQueuedFailure(
          trx,
          input.queueAudit.queueItemId,
          input.queueAudit.lastError,
          input.at,
        );
      }
      const row = await trx<QueueOutboxRow>(OUTBOX).where('id', input.id).first();
      return row ? mapOutboxItem(row) : null;
    });
    if (updated !== null) this.mutated();
    return updated;
  }

  async failExhausted(input: FailedOutboxInput): Promise<OutboxItem | null> {
    return this.fail(input);
  }

  async failPermanent(input: FailedOutboxInput): Promise<OutboxItem | null> {
    return this.fail(input);
  }

  async acknowledge(
    input: AcknowledgeOutboxInput,
  ): Promise<{ item: QueueItem; outbox: OutboxItem } | null> {
    const result = await this.db.transaction(async (trx) => {
      const outbox = await trx<QueueOutboxRow>(OUTBOX).where('id', input.id).first();
      if (outbox === undefined || outbox.state !== 'pending') return null;
      const itemRow = await trx<QueueItemRow>(ITEMS).where('id', input.queueItemId).first();
      if (itemRow === undefined || itemRow.state === 'cancelled') return null;

      await trx<QueueOutboxRow>(OUTBOX).where('id', outbox.id).update({
        state: 'delivered',
        last_status: input.status,
        last_error: null,
        hub_event_id: input.eventId,
        delivered_at: input.at,
        updated_at: input.at,
      });
      await trx<QueueItemRow>(ITEMS)
        .where('id', input.queueItemId)
        .update({ state: input.targetState, last_error: null, updated_at: input.at });
      await trx(TRANSITIONS).insert({
        queue_item_id: input.queueItemId,
        from_state: itemRow.state,
        to_state: input.targetState,
        event_id: input.eventId,
        at: input.at,
      });
      const updatedOutbox = await trx<QueueOutboxRow>(OUTBOX).where('id', outbox.id).first();
      const updatedItem = await trx<QueueItemRow>(ITEMS).where('id', input.queueItemId).first();
      if (updatedOutbox === undefined || updatedItem === undefined) return null;
      return { item: mapQueueItem(updatedItem), outbox: mapOutboxItem(updatedOutbox) };
    });
    if (result !== null) this.mutated();
    return result;
  }

  async markCancelled(id: string, at: string): Promise<OutboxItem | null> {
    const updated = await this.db.transaction(async (trx) => {
      const changed = await trx<QueueOutboxRow>(OUTBOX)
        .where('id', id)
        .where('state', 'pending')
        .update({ state: 'cancelled', updated_at: at });
      if (changed === 0) return null;
      const row = await trx<QueueOutboxRow>(OUTBOX).where('id', id).first();
      return row ? mapOutboxItem(row) : null;
    });
    if (updated !== null) this.mutated();
    return updated;
  }

  private async fail(input: FailedOutboxInput): Promise<OutboxItem | null> {
    const updated = await this.db.transaction(async (trx) => {
      const changed = await trx<QueueOutboxRow>(OUTBOX)
        .where('id', input.id)
        .where('state', 'pending')
        .update({
          state: 'failed',
          attempts: input.attempts,
          last_status: input.lastStatus,
          last_error: input.lastError,
          updated_at: input.at,
        });
      if (changed === 0) return null;
      const itemRow = await trx<QueueItemRow>(ITEMS).where('id', input.queueItemId).first();
      if (itemRow !== undefined && itemRow.state === 'queued') {
        await trx<QueueItemRow>(ITEMS)
          .where('id', input.queueItemId)
          .update({ state: 'failed', last_error: input.queueLastError, updated_at: input.at });
        await trx(TRANSITIONS).insert({
          queue_item_id: input.queueItemId,
          from_state: 'queued',
          to_state: 'failed',
          event_id: null,
          at: input.at,
        });
      }
      const row = await trx<QueueOutboxRow>(OUTBOX).where('id', input.id).first();
      return row ? mapOutboxItem(row) : null;
    });
    if (updated !== null) this.mutated();
    return updated;
  }

  private async auditQueuedFailure(
    trx: Knex.Transaction,
    queueItemId: string,
    lastError: string,
    at: string,
  ): Promise<void> {
    const itemRow = await trx<QueueItemRow>(ITEMS).where('id', queueItemId).first();
    if (itemRow === undefined || itemRow.state !== 'queued') return;
    await trx<QueueItemRow>(ITEMS)
      .where('id', queueItemId)
      .update({ last_error: lastError, updated_at: at });
    await trx(TRANSITIONS).insert({
      queue_item_id: queueItemId,
      from_state: 'queued',
      to_state: 'queued',
      event_id: null,
      at,
    });
  }
}
