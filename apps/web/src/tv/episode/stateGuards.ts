import { EPISODE_CARD_KINDS } from './episodeKinds';
import type { EpisodeCardKind } from './episodeKinds';

/**
 * The union's runtime guards, apart from the union itself.
 *
 * `state.ts` answers "which member is this row"; these two answer "is this value a member at all",
 * for the values that crossed a boundary the type system does not cover (a route param, a stored
 * attribute). Keeping them here leaves the union a single, readable declaration.
 */

const KIND_NAMES: readonly string[] = EPISODE_CARD_KINDS;

/** A runtime guard for values that crossed a boundary the type system does not cover. */
export const isEpisodeCardKind = (value: unknown): value is EpisodeCardKind =>
  typeof value === 'string' && KIND_NAMES.includes(value);

/**
 * `true` for an object whose `kind` names a member of the union.
 *
 * The narrowing is structural on purpose: this module answers "is this a state at all", and naming
 * the whole union here would make the guard import the union that re-exports the guard.
 */
export const isEpisodeCardState = (value: unknown): value is { kind: EpisodeCardKind } =>
  typeof value === 'object' &&
  value !== null &&
  isEpisodeCardKind((value as { kind?: unknown }).kind);
