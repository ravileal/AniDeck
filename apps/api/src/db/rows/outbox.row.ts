import { parseNullableObject } from './json-columns.js';
import type { OutboxItem } from '../types.js';
import { isOutboxOrigin, isOutboxState } from '../types.js';

/** Row shape of `queue_outbox` (spec 59); the interface keys match the migration columns 1:1. */
export interface QueueOutboxRow {
  id: string;
  queue_item_id: string;
  topic: string;
  idempotency_key: string;
  payload: string;
  state: string;
  origin: string;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  next_attempt_at: string;
  hub_event_id: number | null;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
}

export const mapOutboxItem = (row: QueueOutboxRow): OutboxItem => {
  if (!isOutboxState(row.state)) throw new Error(`invalid queue_outbox state: ${row.state}`);
  if (!isOutboxOrigin(row.origin)) throw new Error(`invalid queue_outbox origin: ${row.origin}`);
  if (row.topic !== 'download.queued') throw new Error(`invalid queue_outbox topic: ${row.topic}`);
  return {
    id: row.id,
    queueItemId: row.queue_item_id,
    topic: 'download.queued',
    idempotencyKey: row.idempotency_key,
    payload: parseNullableObject(row.payload) ?? {},
    state: row.state,
    origin: row.origin,
    attempts: row.attempts,
    lastStatus: row.last_status,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
    hubEventId: row.hub_event_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deliveredAt: row.delivered_at,
  };
};
