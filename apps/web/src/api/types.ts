/**
 * Web-side mirrors of the frozen API contracts (docs/contracts.md).
 *
 * These types are intentionally duplicated instead of imported from `apps/api`: the web bundle
 * must never pull Nest packages (or Node-only code) into the browser. When the contract changes,
 * these files change in the same commit — the api is the source of truth, this is its consumer
 * view.
 *
 * Timestamps stay `string` (ISO-8601 UTC with milliseconds) on purpose: the UI formats them at the
 * edge and never needs a `Date` in state.
 *
 * The module is a barrel over `./types/*`, one file per resource — `core`, `metadata`, `series`,
 * `episode`, `release`, `queue` and `playback` — so a screen never has to know where a DTO moved.
 */
export * from './types/core';
export * from './types/metadata';
export * from './types/series';
export * from './types/episode';
export * from './types/release';
export * from './types/queue';
export * from './types/playback';
export * from './types/logs';

// The playback CLIENT (`./playback`, task T36) is deliberately not re-exported here: a type module
// that also re-exports a value module which imports the HTTP client closes a cycle
// (`types -> playback -> client -> types`). Consumers import it from `./playback`.
