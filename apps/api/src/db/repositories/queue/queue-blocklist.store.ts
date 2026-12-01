import { BLOCKLIST } from './queue-schema.js';
import { QueueStore } from './queue-store.js';
import type { BlocklistRow } from '../../rows/blocklist.row.js';

/**
 * `blocklist` (T6.2 / T28.3 / T25.1): the infohashes the grab layer refuses for a series. One table
 * shared with the importer's `target_exists` conflicts, which is why `unblockSeries` takes the
 * reason it clears.
 */
export class QueueBlocklistStore extends QueueStore {
  /** Every infohash the grab layer refuses for this series (T6.2 / T28.3), as stored. */
  async listBlockedInfoHashes(seriesId: number): Promise<string[]> {
    const rows = await this.db(BLOCKLIST).where('series_id', seriesId).pluck('info_hash');
    return rows.filter((row): row is string => typeof row === 'string' && row.trim() !== '');
  }

  /** One row per infohash; re-blocking an already refused torrent is a no-op (T28.3). */
  async blockInfoHash(input: {
    infoHash: string;
    seriesId: number;
    releaseId: number | null;
    reason: string;
    at: string;
  }): Promise<void> {
    const infoHash = input.infoHash.trim().toLowerCase();
    if (infoHash === '') return;
    await this.db<BlocklistRow>(BLOCKLIST)
      .insert({
        info_hash: infoHash,
        series_id: input.seriesId,
        release_id: input.releaseId,
        reason: input.reason,
        created_at: input.at,
      } as Omit<BlocklistRow, 'id'>)
      .onConflict('info_hash')
      .ignore();
  }
  async unblockSeries(seriesId: number, reason: string): Promise<number> {
    return this.db('blocklist').where('series_id', seriesId).andWhere('reason', reason).del();
  }
}
