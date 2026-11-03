/**
 * The only functions that may change a `QueueItem`: `applyTransition` (one edge) and
 * `cancelQueueItem` (a user cancel, expressed as `cancelled` + `lastError='cancelled_by_user'`).
 *
 * Both are pure: no clock, no IO. The caller passes `at` (the iso timestamp of the request) and
 * `eventId` (the hub event id captured from `publishEvent`), which is what makes the audit trail in
 * `queue_items.transitions` reproducible in tests.
 */
import type { QueueItem } from './entities.js';
import { InvalidTransitionError } from './errors.js';
import { canTransition, RETRY_STATE, type QueueState } from './queue-state.js';

/** Fallback `lastError` when a failure transition arrives without a reason. */
export const UNKNOWN_ERROR = 'unknown_error';

/** `lastError` written by `cancelQueueItem`; the contracts pin this exact string. */
export const CANCELLED_BY_USER = 'cancelled_by_user';

/** Everything a transition needs besides the item and the target state. */
export interface TransitionContext {
  /** Hub event id that caused the transition; `null` when no event was published. */
  readonly eventId: number | null;
  /** ISO-8601 UTC with milliseconds. */
  readonly at: string;
  /** Reason for a failure; ignored on every success path (it clears `lastError` instead). */
  readonly error?: string | null;
}

/**
 * Move `item` to `to`, returning a new item (the input is never mutated).
 *
 * - `attempts` grows only on `failed -> queued`, so the retry counter means "retries", not "moves".
 * - `lastError` is set when `to === 'failed'` or `to === 'cancelled'` and cleared on every other
 *   edge, so a recovered item never carries a stale reason.
 * - the transition record is appended, keeping `from` so the history is readable without the table.
 *
 * Throws `InvalidTransitionError` when the edge is not in `TRANSITIONS`.
 */
export const applyTransition = (
  item: QueueItem,
  to: QueueState,
  context: TransitionContext,
): QueueItem => {
  const { eventId, at, error = null } = context;

  if (!canTransition(item.state, to)) {
    throw new InvalidTransitionError(item.state, to);
  }

  const isRetry = item.state === 'failed' && to === RETRY_STATE;

  return {
    ...item,
    state: to,
    attempts: isRetry ? item.attempts + 1 : item.attempts,
    lastError: to === 'failed' || to === 'cancelled' ? (error ?? UNKNOWN_ERROR) : null,
    updatedAt: at,
    transitions: [...item.transitions, { from: item.state, to, eventId, at }],
  };
};

/**
 * User cancel: `queued|published|downloading -> cancelled` with `lastError='cancelled_by_user'`.
 * Terminal items (`imported`, `failed`, `cancelled`) are rejected by `applyTransition`; the api maps
 * that to 409.
 */
export const cancelQueueItem = (
  item: QueueItem,
  at: string,
  eventId: number | null = null,
): QueueItem => applyTransition(item, 'cancelled', { at, eventId, error: CANCELLED_BY_USER });
