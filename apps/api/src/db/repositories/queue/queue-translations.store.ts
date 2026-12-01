import type { QueueItemTranslation } from '../../types.js';
import type { TranslationRow } from './queue-schema.js';
import { TRANSLATIONS } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/** `queue_item_translations` (T26.1): the subtitle status the translator published per file. */
export class QueueTranslationStore extends QueueStore {
  /** Upsert of one `subtitle.status` delivery on `(download_id, file)` (T26.1). */
  async recordTranslation(input: {
    downloadId: string;
    status: string;
    reason: string | null;
    file: string;
    at: string;
  }): Promise<void> {
    await this.db(TRANSLATIONS)
      .insert({
        download_id: input.downloadId,
        status: input.status,
        reason: input.reason,
        file: input.file,
        translated_at: input.at,
      })
      .onConflict(['download_id', 'file'])
      .merge({ status: input.status, reason: input.reason, translated_at: input.at });
    this.mutated();
  }

  /**
   * The newest translation of each row (T26.1). A pack translates one file at a time, so the rows
   * of one download are read newest first and the first one per download is the status the screen
   * shows; the `file` tiebreak keeps two deliveries of the same instant deterministic.
   */
  async findTranslations(downloadIds: string[]): Promise<Map<string, QueueItemTranslation>> {
    const grouped = new Map<string, QueueItemTranslation>();
    if (downloadIds.length === 0) return grouped;

    const rows = await this.db<TranslationRow>(TRANSLATIONS)
      .whereIn('download_id', downloadIds)
      .orderBy('translated_at', 'desc')
      .orderBy('file', 'asc');
    for (const row of rows) {
      if (grouped.has(row.download_id)) continue;
      grouped.set(row.download_id, {
        downloadId: row.download_id,
        status: row.status,
        reason: row.reason ?? null,
        file: row.file,
        at: row.translated_at,
      });
    }
    return grouped;
  }
}
