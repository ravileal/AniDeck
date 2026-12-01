/**
 * Torrent swap data for `/queue` (task T28.4) — the public face of `./swaps/`.
 *
 * Two payloads back the feature: the history of one chain (`/queue/:id/history`) and the recent
 * swaps across the queue (`/queue/swaps`). `swaps/parse` reads both defensively; `swaps/labels`
 * turns them into the chip, the probe facts and the ordering the screens print.
 */
export * from './swaps/labels';
export * from './swaps/parse';
