/**
 * The names of the union's members, and the type derived from them.
 *
 * They live apart from the union itself for one reason: a module that only needs to *name* a member
 * (a guard, a table key) must not import the union — and therefore must not import the derivation
 * that builds it. `state.ts` re-exports both, so the public vocabulary has not moved.
 */
export const EPISODE_CARD_KINDS = [
  'upcoming',
  'unavailable',
  'missing',
  'unanswered',
  'preparing',
  'downloading',
  'downloaded',
  'removing',
  'failed',
] as const;

export type EpisodeCardKind = (typeof EPISODE_CARD_KINDS)[number];
