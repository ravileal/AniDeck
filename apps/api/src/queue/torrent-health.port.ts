import type { TorrentHealthBatch } from './dto/torrent-health.dto.js';

/**
 * Torrent peer-health port (T28.3; batched in T30.1).
 *
 * The watchdog asks this question about a whole pass: the adapter sends every infohash of the pass
 * in one hub command, so N rows cost one container instead of N. The answer is the validated batch,
 * or `null` when the probe produced nothing usable — the hub is down, the command failed, or stdout
 * was not the documented JSON. It is deliberately not an exception: a broken probe must leave the
 * strikes untouched and can never cause a swap. A hash the batch has no entry for is that row's
 * failed probe, not a verdict.
 */

/** DI token; inject with `@Inject(TORRENT_HEALTH_PORT)`. */
export const TORRENT_HEALTH_PORT = 'ANIME_TRACKER_TORRENT_HEALTH_PORT';

export interface TorrentHealthPort {
  /** One probe for the whole pass; `infoHashes` are already normalised and duplicate-free. */
  probe(infoHashes: readonly string[]): Promise<TorrentHealthBatch | null>;
}
