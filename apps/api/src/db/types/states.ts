/**
 * The state vocabularies of the persistence layer (T1.1).
 *
 * Repositories speak these types only — never database rows. `packages/domain` (T1.2) builds the
 * queue state machine on top of the same vocabulary, so the state list is declared once, here,
 * matching docs/contracts.md `QueueItemDTO.state`.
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

/** States that still occupy the release: `POST /api/v1/queue` is idempotent over these. */
export const ACTIVE_QUEUE_STATES = ['queued', 'published', 'downloading'] as const;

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
 * Player preparation leg of a queue row (T71).
 *
 * The pipeline state above is about the download client; this is about the *player*: the moment a
 * submission grabbed a row, the player still has to accept the torrent and resolve a playback the
 * screen can open. That wait is what used to block `POST …/watch` past the client's budget.
 *
 * - `preparing` — the add is in flight (or the player is still waiting for metadata);
 * - `ready` — the player carries the torrent and a playback exists, so the bytes are on their way;
 * - `failed` — the add/playback did not work; `prepareError` carries the reason
 *   (`player_unavailable`, `magnet_unavailable`).
 *
 * `null` is "this row never went through a submission": a bulk grab is downloaded by the stack's
 * own client and never claims anything about the player.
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

/** Scoring verdicts from contracts `ReleaseDTO.verdict`. */
export const RELEASE_VERDICTS = ['accepted', 'rejected', 'unsure'] as const;

export type ReleaseVerdict = (typeof RELEASE_VERDICTS)[number];

export const isReleaseVerdict = (value: unknown): value is ReleaseVerdict =>
  typeof value === 'string' && (RELEASE_VERDICTS as readonly string[]).includes(value);
