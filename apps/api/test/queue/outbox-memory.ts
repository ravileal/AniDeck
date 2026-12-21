import type { OutboxRepository, QueueRepository } from '../../src/db/ports.js';
import type {
  AcknowledgeOutboxInput,
  EnqueueOutboxMeta,
  FailedOutboxInput,
  NewQueueItem,
  OutboxItem,
  PendingOutboxFailure,
  QueueItem,
  RearmOutboxInput,
} from '../../src/db/types.js';
import type { OutboxClock } from '../../src/queue/outbox.service.js';

/**
 * In-memory `OutboxRepository` for unit specs whose queue fake already models row writes
 * (`create`/`transition`). It mirrors the production store's observable contract without SQLite.
 */
export const createMemoryOutboxRepository = (queue: QueueRepository): OutboxRepository => {
  const rows = new Map<string, OutboxItem>();
  const byQueue = (queueItemId: string): OutboxItem | undefined => {
    for (const row of rows.values()) {
      if (row.queueItemId === queueItemId) return row;
    }
    return undefined;
  };
  const clone = (row: OutboxItem): OutboxItem => ({ ...row, payload: { ...row.payload } });
  const update = (row: OutboxItem, changes: Partial<OutboxItem>): OutboxItem => {
    const next = { ...row, ...changes };
    rows.set(next.id, next);
    return clone(next);
  };

  const rearmRow = async (input: RearmOutboxInput): Promise<OutboxItem> => {
    const existing = byQueue(input.queueItemId);
    if (existing !== undefined) {
      return update(existing, {
        payload: { ...(input.payload as Record<string, unknown>) },
        state: 'pending',
        origin: input.origin,
        attempts: 0,
        lastStatus: null,
        lastError: null,
        nextAttemptAt: input.at,
        hubEventId: null,
        updatedAt: input.at,
        deliveredAt: null,
      });
    }
    const row: OutboxItem = {
      id: input.outboxId,
      queueItemId: input.queueItemId,
      topic: 'download.queued',
      idempotencyKey: input.queueItemId,
      payload: { ...(input.payload as Record<string, unknown>) },
      state: 'pending',
      origin: input.origin,
      attempts: 0,
      lastStatus: null,
      lastError: null,
      nextAttemptAt: input.at,
      hubEventId: null,
      createdAt: input.at,
      updatedAt: input.at,
      deliveredAt: null,
    };
    rows.set(row.id, row);
    return clone(row);
  };

  return {
    async enqueueWithQueueItem(
      input: NewQueueItem,
      payloadFor: (item: QueueItem) => object,
      meta: EnqueueOutboxMeta,
    ): Promise<{ item: QueueItem; outbox: OutboxItem }> {
      const item = await queue.create(input);
      const outbox: OutboxItem = {
        id: meta.outboxId,
        queueItemId: item.id,
        topic: 'download.queued',
        idempotencyKey: item.id,
        payload: { ...(payloadFor(item) as Record<string, unknown>) },
        state: 'pending',
        origin: meta.origin,
        attempts: 0,
        lastStatus: null,
        lastError: null,
        nextAttemptAt: meta.at,
        hubEventId: null,
        createdAt: meta.at,
        updatedAt: meta.at,
        deliveredAt: null,
      };
      rows.set(outbox.id, outbox);
      return { item, outbox: clone(outbox) };
    },
    async findOutboxById(id: string): Promise<OutboxItem | null> {
      const row = rows.get(id);
      return row ? clone(row) : null;
    },
    async findByQueueItemId(queueItemId: string): Promise<OutboxItem | null> {
      const row = byQueue(queueItemId);
      return row ? clone(row) : null;
    },
    async listPending(): Promise<OutboxItem[]> {
      return [...rows.values()]
        .filter((row) => row.state === 'pending')
        .sort((left, right) => left.nextAttemptAt.localeCompare(right.nextAttemptAt))
        .map(clone);
    },
    async refreshPendingPayload(
      queueItemId: string,
      payload: object,
      at: string,
    ): Promise<OutboxItem | null> {
      const row = byQueue(queueItemId);
      if (row === undefined || row.state !== 'pending') return null;
      return update(row, {
        payload: { ...(payload as Record<string, unknown>) },
        updatedAt: at,
      });
    },
    async listQueuedWithoutActiveOutbox(): Promise<QueueItem[]> {
      const list = (queue as unknown as { list?: QueueRepository['list'] }).list;
      if (typeof list !== 'function') return [];
      const queued = await list.call(queue, { state: 'queued' });
      return queued.filter((row) => {
        const outbox = byQueue(row.id);
        return outbox === undefined || outbox.state === 'failed';
      });
    },
    rearm: rearmRow,
    async rearmRetry(
      input: RearmOutboxInput,
    ): Promise<{ item: QueueItem; outbox: OutboxItem } | null> {
      const item = await queue.findById(input.queueItemId);
      if (item === null || item.state !== 'failed') return null;
      const moved = await queue.transition(input.queueItemId, 'queued', { lastError: null });
      if (moved === null) return null;
      return { item: moved, outbox: await rearmRow(input) };
    },
    async recordPendingFailure(input: PendingOutboxFailure): Promise<OutboxItem | null> {
      const row = rows.get(input.id);
      if (row === undefined || row.state !== 'pending') return null;
      const next = update(row, {
        attempts: input.attempts,
        lastStatus: input.lastStatus,
        lastError: input.lastError,
        nextAttemptAt: input.nextAttemptAt,
        updatedAt: input.at,
      });
      if (input.queueAudit !== null) {
        await queue.transition(input.queueAudit.queueItemId, 'queued', {
          eventId: null,
          lastError: input.queueAudit.lastError,
        });
      }
      return next;
    },
    async failExhausted(input: FailedOutboxInput): Promise<OutboxItem | null> {
      return fail(input);
    },
    async failPermanent(input: FailedOutboxInput): Promise<OutboxItem | null> {
      return fail(input);
    },
    async acknowledge(
      input: AcknowledgeOutboxInput,
    ): Promise<{ item: QueueItem; outbox: OutboxItem } | null> {
      const row = rows.get(input.id);
      if (row === undefined || row.state !== 'pending') return null;
      const item = await queue.findById(input.queueItemId);
      if (item === null || item.state === 'cancelled') return null;
      await queue.transition(input.queueItemId, input.targetState, {
        eventId: input.eventId,
        lastError: null,
      });
      const outbox = update(row, {
        state: 'delivered',
        lastStatus: input.status,
        lastError: null,
        hubEventId: input.eventId,
        deliveredAt: input.at,
        updatedAt: input.at,
      });
      const updatedItem = await queue.findById(input.queueItemId);
      if (updatedItem === null) return null;
      return { item: updatedItem, outbox };
    },
    async markCancelled(id: string, at: string): Promise<OutboxItem | null> {
      const row = rows.get(id);
      if (row === undefined || row.state !== 'pending') return null;
      return update(row, { state: 'cancelled', updatedAt: at });
    },
  };

  async function fail(input: FailedOutboxInput): Promise<OutboxItem | null> {
    const row = rows.get(input.id);
    if (row === undefined || row.state !== 'pending') return null;
    const next = update(row, {
      state: 'failed',
      attempts: input.attempts,
      lastStatus: input.lastStatus,
      lastError: input.lastError,
      updatedAt: input.at,
    });
    const item = await queue.findById(input.queueItemId);
    if (item !== null && item.state === 'queued') {
      await queue.transition(input.queueItemId, 'failed', {
        eventId: null,
        lastError: input.queueLastError,
      });
    }
    return next;
  }
};

/** Deterministic clock: no real timer is ever left behind in unit specs. */
export const fixedOutboxClock = (nowMs = Date.parse('2026-12-19T03:00:00.000Z')): OutboxClock => ({
  now: () => nowMs,
  setTimeout: () => null,
  clearTimeout: () => undefined,
});
