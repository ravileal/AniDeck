import { Inject, Injectable, Logger } from '@nestjs/common';
import { nowIso } from '../db/codec.js';
import { DATABASE_CONTEXT } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type { QueueItem } from '../db/types.js';

/**
 * The refusal side of a failed import (T6.2 failure policy, T9.19).
 *
 * A transient failure (`download_dir_missing`) is never blocked: the torrent may still be finishing
 * and the next `download.completed` can succeed. Everything else writes a `blocklist` row, so the
 * grab endpoint refuses the same infohash instead of queueing a download that can only fail again.
 * One row per infohash, so the insert is `on conflict do nothing`.
 */
@Injectable()
export class ImportBlocklist {
  private readonly logger = new Logger(ImportBlocklist.name);

  constructor(@Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext) {}

  async refuse(item: QueueItem, reason: string): Promise<void> {
    const infoHash = item.infoHash?.trim().toLowerCase() ?? '';
    // A magnet-only grab has no hash to refuse; nothing to write, nothing to log.
    if (infoHash === '') return;

    try {
      await this.database
        .knex('blocklist')
        .insert({
          info_hash: infoHash,
          series_id: item.seriesId,
          release_id: item.releaseId,
          reason,
          created_at: nowIso(),
        })
        .onConflict('info_hash')
        .ignore();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`could not block infohash ${infoHash}: ${message}`);
    }
  }
}
