/**
 * The queue state machine (plan §4, contracts `QueueItemDTO.state`).
 *
 * One table — `TRANSITIONS` — is the single source of truth. Everything else in this file (and the
 * api layer's guards) is derived from it, so adding an edge is a one-line change here.
 *
 *   queued ──▶ published ──▶ downloading ──▶ importing ──▶ imported
 *      │            │              │              │           (terminal)
 *      └────────────┴──────────────┴──────────────┴──▶ failed ──▶ queued   (explicit retry only)
 */
import { InvalidQueueStateError } from './errors.js';

/** The six persisted states, in pipeline order with `failed` last (matches the DB CHECK). */
export const QUEUE_STATES = [
  'queued',
  'published',
  'downloading',
  'importing',
  'imported',
  'failed',
] as const;

export type QueueState = (typeof QUEUE_STATES)[number];

/** The only state a failed item can reach, and only through `POST /queue/:id/retry`. */
export const RETRY_STATE: QueueState = 'queued';

/**
 * Legal edges. Empty array = the state cannot be left at all; `failed` only climbs back to `queued`
 * so a failed grab is retried explicitly instead of silently re-entering the pipeline.
 */
export const TRANSITIONS: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: ['published', 'failed'],
  published: ['downloading', 'failed'],
  downloading: ['importing', 'failed'],
  importing: ['imported', 'failed'],
  imported: [],
  failed: ['queued'],
};

/** True when `from -> to` is an edge of `TRANSITIONS`. */
export const canTransition = (from: QueueState, to: QueueState): boolean =>
  TRANSITIONS[from].includes(to);

/** States reachable in one step from `state`; empty for `imported`. */
export const nextStates = (state: QueueState): readonly QueueState[] => TRANSITIONS[state];

/**
 * Terminal = the item only leaves through an explicit retry. `imported` has no outgoing edge at all
 * and `failed` has just the retry edge, which is what `cancel` and the automatic pipeline honour
 * (contracts: cancel answers 409 from terminal states).
 */
export const isTerminal = (state: QueueState): boolean => {
  const [next] = TRANSITIONS[state];
  return next === undefined || next === RETRY_STATE;
};

/** Narrowing predicate for untrusted input (request query strings, JSON bodies). */
export const isQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (QUEUE_STATES as readonly string[]).includes(value);

/**
 * Used by the persistence layer (T1.1 repositories) when reading `queue_items.state` and by the api
 * when accepting `?state=`: an unknown value is a bug, never a silently defaulted item.
 */
export const validateQueueState = (value: string): QueueState => {
  if (!isQueueState(value)) {
    throw new InvalidQueueStateError(value);
  }
  return value;
};
