/**
 * The queue states themselves — the vocabulary every other queue module speaks.
 *
 * This module exists to be the leaf of the queue subgraph: it imports nothing, so both
 * `errors.ts` (which types a rejected transition) and `queue-state.ts` (which owns the edge table)
 * can depend on it without either one reaching back into the other. Before the split,
 * `errors -> queue-state` (type) plus `queue-state -> errors` (class) was a cycle that only stayed
 * harmless because the first edge happened to be a type import; the coupling was real even so.
 *
 * `queue-state.ts` re-exports both names, so `import { QUEUE_STATES } from './queue-state.js'`
 * keeps meaning the same thing and the package barrel is unchanged.
 */

/** The eight persisted states, in pipeline order with the terminal escapes after `imported`. */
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
