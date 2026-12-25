/**
 * Domain types owned by the persistence layer (T1.1), re-exported from their aggregate module.
 *
 * Repositories speak these types only — never database rows. `packages/domain` (T1.2) builds the
 * queue state machine on top of the same vocabulary, so the state list is declared once, in
 * `types/states.ts`, matching docs/contracts.md `QueueItemDTO.state`.
 *
 * The split follows the tables: `states` is the vocabulary every aggregate shares, and each
 * aggregate owns one module. This file stays the single import site — `db/types.js` — so callers
 * never have to know which module a type lives in.
 */
export * from './types/states.js';
export * from './types/series.types.js';
export * from './types/episode.types.js';
export * from './types/release.types.js';
export * from './types/queue.types.js';
export * from './types/swap.types.js';
export * from './types/translation.types.js';
