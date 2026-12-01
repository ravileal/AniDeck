/**
 * Typed domain errors.
 *
 * The queue state machine never throws bare `Error`: callers (api services, tests, the web client's
 * error mapping) branch on the class, and `InvalidTransitionError` carries the rejected edge so a
 * 409 response can name it without re-deriving anything from the message.
 */
import type { QueueState } from './queue-states.js';

/** Base class so callers can tell domain rejections apart from programming errors. */
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Raised when a transition is not an edge of `TRANSITIONS` (queue state machine, plan §4).
 * `from`/`to` are the exact states that were asked for, so the api layer can echo them back.
 */
export class InvalidTransitionError extends DomainError {
  readonly from: QueueState;
  readonly to: QueueState;

  constructor(from: QueueState, to: QueueState) {
    super(`invalid queue transition: ${from} -> ${to}`);
    this.from = from;
    this.to = to;
  }
}

/** Raised when a database value (or a request body) is not one of the six known queue states. */
export class InvalidQueueStateError extends DomainError {
  readonly value: string;

  constructor(value: string) {
    super(`unknown queue state: ${value}`);
    this.value = value;
  }
}
