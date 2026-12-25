/**
 * Row shapes and their decoders, one module per table.
 *
 * Row shapes are internal to the persistence layer: repositories translate them into domain types
 * at the boundary, so no caller ever sees a `snake_case` row (task T1.1 requirement). This file
 * stays the single import site — `db/rows.js` — so a repository never has to know which file its
 * mapper lives in.
 */
export * from './rows/series.row.js';
export * from './rows/episode.row.js';
export * from './rows/release.row.js';
export * from './rows/queue.row.js';
export * from './rows/outbox.row.js';
export * from './rows/queue-insert.row.js';
export * from './rows/swap.row.js';
export * from './rows/translation-job.row.js';
