import { BLOCKLIST } from './queue-schema.js';
import { QueueBlocklistStore } from './queue-blocklist.store.js';

/**
 * The blocklist half of the episode-delete purge (lane api-episode-lifecycle), layered on the
 * grab layer's store so the repository keeps one blocklist object and one construction line.
 *
 * Matching is by hash — never by series — to mirror `GrabService`, which refuses on `info_hash`
 * alone: a row left under another series would still answer the next grab `409`.
 */
export class QueuePurgeStore extends QueueBlocklistStore {
  /** Drops the refusals of the exact hashes; hashes that were never blocked are simply absent. */
  async unblockInfoHashes(infoHashes: readonly string[]): Promise<number> {
    const hashes = [...new Set(infoHashes.map((hash) => hash.trim().toLowerCase()))].filter(
      (hash) => hash !== '',
    );
    if (hashes.length === 0) return 0;
    return this.db(BLOCKLIST).whereIn('info_hash', hashes).del();
  }
}
