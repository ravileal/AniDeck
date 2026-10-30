/**
 * Domain barrel: the only entry point other packages import.
 *
 * `packages/domain` is pure TypeScript — no IO, no database, no network, no runtime dependency.
 * Everything here is either a type (contracts §DTOs) or a total function over those types
 * (the queue state machine, the completion guard, `episodeKey`).
 */
export const DOMAIN_PACKAGE = '@ravileal/anime-tracker-domain';

export type {
  AudioTrack,
  Episode,
  EpisodeFile,
  MediaFormat,
  ParsedRelease,
  QueueItem,
  QueueTransition,
  Release,
  ReleaseCodec,
  ReleaseResolution,
  ReleaseSource,
  ReleaseVerdict,
  ScoredRelease,
  Series,
  SubtitleVerdict,
} from './entities.js';

export { DomainError, InvalidQueueStateError, InvalidTransitionError } from './errors.js';

export {
  canTransition,
  isQueueState,
  isTerminal,
  nextStates,
  QUEUE_STATES,
  RETRY_STATE,
  TRANSITIONS,
  validateQueueState,
} from './queue-state.js';
export type { QueueState } from './queue-state.js';

export {
  applyTransition,
  CANCELLED_BY_USER,
  cancelQueueItem,
  UNKNOWN_ERROR,
} from './queue-item.js';
export type { TransitionContext } from './queue-item.js';

export { episodeKey, IMPORT_ELIGIBLE_STATES, normaliseInfoHash, shouldImport } from './guards.js';
