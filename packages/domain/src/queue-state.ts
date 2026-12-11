/**
 * The queue state machine (plan §4, contracts `QueueItemDTO.state`).
 *
 * One table — `TRANSITIONS` — is the single source of truth. Everything else in this file (and the
 * api layer's guards) is derived from it, so adding an edge is a one-line change here.
 *
 *   queued ──▶ published ──▶ downloading ──▶ importing ──▶ imported   (terminal)
 *      │            │              │              │
 *      ├────────────┴──────────────┴──────────────┴──▶ failed ──▶ queued   (explicit retry only)
 *      └────────────┴──────────────┴──▶ cancelled                     (terminal)
 *
 *   The watchdog's swap rail is the fourth terminal escape: a `published`/`downloading` row whose
 *   torrent answered `no_peers`/`idle`/`missing` for long enough becomes `swapped` once another
 *   candidate replaced it (T28.3). It is not a failure — nothing was imported and the release is
 *   blocked, but the row was superseded on purpose.
 *
 *   The cancel rail leaves `queued`, `published` and `downloading`; `importing` is past the point
 *   of a user cancel, so it can only finish or fail.
 */
import { InvalidQueueStateError } from './errors.js';
import { QUEUE_STATES, type QueueState } from './queue-states.js';

/**
 * The states live in `queue-states.ts`, the leaf both this file and `errors.ts` depend on; they are
 * re-exported here because this is where a state machine reader looks for them.
 */
export { QUEUE_STATES } from './queue-states.js';
export type { QueueState } from './queue-states.js';

/** The only state a failed item can reach, and only through `POST /queue/:id/retry`. */
export const RETRY_STATE: QueueState = 'queued';

/**
 * Legal edges. Empty array = the state cannot be left at all; `failed` only climbs back to `queued`
 * so a failed grab is retried explicitly instead of silently re-entering the pipeline. `cancelled`
 * is terminal by design: a cancelled grab can be grabbed again, never retried. `swapped` is
 * terminal for the same reason: the row was replaced by the next candidate, not retried.
 */
export const TRANSITIONS: Readonly<Record<QueueState, readonly QueueState[]>> = {
  queued: ['published', 'failed', 'cancelled'],
  published: ['downloading', 'failed', 'cancelled', 'swapped'],
  downloading: ['importing', 'failed', 'cancelled', 'swapped'],
  // `downloading` is the defer edge: a completion that fires before the payload is on disk
  // (`download_dir_missing`) sends the row back to downloading instead of failing it; the
  // watchdog/recovery completes it again once the files actually land.
  importing: ['imported', 'failed', 'downloading'],
  imported: [],
  failed: ['queued'],
  cancelled: [],
  swapped: [],
};

/** True when `from -> to` is an edge of `TRANSITIONS`. */
export const canTransition = (from: QueueState, to: QueueState): boolean =>
  TRANSITIONS[from].includes(to);

/** States reachable in one step from `state`; empty for `imported`. */
export const nextStates = (state: QueueState): readonly QueueState[] => TRANSITIONS[state];

/**
 * Terminal = the item only leaves through an explicit retry. `imported` and `cancelled` have no
 * outgoing edge at all and `failed` has just the retry edge, which is what `cancel` and the
 * automatic pipeline honour (contracts: cancel answers 409 from terminal states).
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
