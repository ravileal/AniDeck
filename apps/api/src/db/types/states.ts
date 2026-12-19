import { GRAB_ACTIVE_STATES } from '../../../../../packages/domain/src/playback-rules.js';
/**
 * The state vocabularies of the persistence layer (T1.1). Repositories speak these types only —
 * never database rows. `packages/domain` owns the derived playback rules; this module names the
 * persistence view of them, matching docs/contracts.md `QueueItemDTO.state`.
 */

/**
 * Pipeline states from plan §4: the happy path in order, plus the three terminal escapes (`failed`,
 * `cancelled`) and the watchdog's `swapped` (T28.3). A cancelled item is terminal but does not
 * occupy the release, so `POST /queue` can grab that release again. A swapped item is terminal too:
 * the watchdog replaced it with the next candidate and blocked the dropped infohash.
 */
export const QUEUE_STATES = [
  'queued',
  'published',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
] as const;

export type QueueState = (typeof QUEUE_STATES)[number];

/** Grab idempotency only: the canonical list is in the domain; `importing` is not part of it. */
export const ACTIVE_QUEUE_STATES = GRAB_ACTIVE_STATES;

/**
 * States a queue item never leaves. `failed` climbs back only through an explicit retry
 * (`POST /queue/:id/retry`); `imported`, `cancelled` and `swapped` cannot move at all.
 */
export const TERMINAL_QUEUE_STATES = ['imported', 'failed', 'cancelled', 'swapped'] as const;

export const isQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (QUEUE_STATES as readonly string[]).includes(value);

export const isActiveQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (ACTIVE_QUEUE_STATES as readonly string[]).includes(value);

/** `importing` is neither terminal nor active for the grab idempotency; it is still not deletable. */
export const isTerminalQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (TERMINAL_QUEUE_STATES as readonly string[]).includes(value);

/**
 * States a row may be dismissed from (`DELETE /api/v1/queue/:id`): the two that can never move
 * again and have no verb of their own. `imported` is terminal too, but it is the record of a file
 * that stayed (its exit is the episode delete); `swapped` belongs to a living chain.
 */
export const DISMISSABLE_QUEUE_STATES = ['failed', 'cancelled'] as const;

export const isDismissableQueueState = (value: unknown): value is QueueState =>
  typeof value === 'string' && (DISMISSABLE_QUEUE_STATES as readonly string[]).includes(value);

/**
 * Player preparation leg of a queue row (T71): `preparing` (the add is in flight), `ready` (the
 * player carries it and a playback exists) and `failed` (`prepareError` carries the reason);
 * `null` means a bulk grab, which the player never saw.
 */
export const PREPARE_STATES = ['preparing', 'ready', 'failed'] as const;

export type PrepareState = (typeof PREPARE_STATES)[number];

export const isPrepareState = (value: unknown): value is PrepareState =>
  typeof value === 'string' && (PREPARE_STATES as readonly string[]).includes(value);

/**
 * Phases the screens read (T71): the pipeline state with the preparation leg folded in.
 *
 * `queued → preparing → downloading → importing → imported`, plus `failed` (with a reason),
 * `cancelled` and `swapped`. A row the download client already moved on from answers its own state:
 * once the bytes are being fetched by the stack, the player's preparation is no longer the story.
 */
export const QUEUE_PHASES = [
  'queued',
  'preparing',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
] as const;

export type QueuePhase = (typeof QUEUE_PHASES)[number];

/**
 * The phase of one row: preparation decides while the pipeline is still at its first two states,
 * and the state itself answers from `downloading` on.
 */
export const queuePhaseOf = (
  state: QueueState,
  prepare: PrepareState | null | undefined,
): QueuePhase => {
  if (state !== 'queued' && state !== 'published') return state;
  if (prepare === 'preparing') return 'preparing';
  if (prepare === 'failed') return 'failed';
  if (prepare === 'ready') return 'downloading';
  // Both `queued` and `published` are "waiting for the download to start" on screen.
  return 'queued';
};

/** Spec 59: durable outbox states and origins (one event per queue row). */
export const OUTBOX_STATES = ['pending', 'delivered', 'failed', 'cancelled'] as const;

export type OutboxState = (typeof OUTBOX_STATES)[number];

export const isOutboxState = (value: unknown): value is OutboxState =>
  typeof value === 'string' && (OUTBOX_STATES as readonly string[]).includes(value);

export const OUTBOX_ORIGINS = ['grab', 'retry'] as const;

export type OutboxOrigin = (typeof OUTBOX_ORIGINS)[number];

export const isOutboxOrigin = (value: unknown): value is OutboxOrigin =>
  typeof value === 'string' && (OUTBOX_ORIGINS as readonly string[]).includes(value);

/** Scoring verdicts from contracts `ReleaseDTO.verdict`. */
export const RELEASE_VERDICTS = ['accepted', 'rejected', 'unsure'] as const;

export type ReleaseVerdict = (typeof RELEASE_VERDICTS)[number];

export const isReleaseVerdict = (value: unknown): value is ReleaseVerdict =>
  typeof value === 'string' && (RELEASE_VERDICTS as readonly string[]).includes(value);
