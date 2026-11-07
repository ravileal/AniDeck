import type { TorrentHealth } from './dto/torrent-health.dto.js';

/**
 * Torrent peer-health port (T28.3).
 *
 * The watchdog asks this question about one queue row; the adapter answers with the validated
 * `TorrentHealth` or `null`. `null` means "the probe produced nothing usable" — the hub is down,
 * the command failed, or stdout was not the documented JSON. It is deliberately not an exception:
 * a broken probe must leave the strikes untouched and can never cause a swap.
 */

/** DI token; inject with `@Inject(TORRENT_HEALTH_PORT)`. */
export const TORRENT_HEALTH_PORT = 'ANIME_TRACKER_TORRENT_HEALTH_PORT';

export interface TorrentHealthInput {
  infoHash: string;
  /** Informational for the command; it echoes it and never trusts it (T28.2). */
  downloadId: string;
}

export interface TorrentHealthPort {
  probe(input: TorrentHealthInput): Promise<TorrentHealth | null>;
}
