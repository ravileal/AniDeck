import { parseQueueState, readCount } from '../../codec.js';
import { mapQueueItem, mapQueueItemWithContext } from '../../rows.js';
import type { QueueItemContextRow, QueueItemRow } from '../../rows.js';
import type { QueueItem, QueueItemWithContext, QueueState } from '../../types.js';
import { ACTIVE_QUEUE_STATES } from '../../types.js';
import { ITEMS, QUEUE_CONTEXT_COLUMNS, RELEASES, SERIES } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/**
 * The read side of `queue_items` plus the two joined projections the screens and the services use.
 * Every method here is a plain SELECT; the writes live in `queue-items.write.ts`.
 */
export class QueueItemQueries extends QueueStore {
  async findById(id: string): Promise<QueueItem | null> {
    const row = await this.db<QueueItemRow>(ITEMS).where('id', id).first();
    return row ? mapQueueItem(row) : null;
  }

  async list(filter: { state?: QueueState } = {}): Promise<QueueItem[]> {
    const query = this.db<QueueItemRow>(ITEMS).select('*');
    if (filter.state !== undefined) query.where('state', parseQueueState(filter.state));
    const rows = await query
      .orderBy('queue_priority', 'desc')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc');
    return rows.map(mapQueueItem);
  }

  async listWithContext(filter: { state?: QueueState } = {}): Promise<QueueItemWithContext[]> {
    const query = this.db<QueueItemContextRow>(ITEMS)
      .innerJoin(SERIES, `${SERIES}.id`, `${ITEMS}.series_id`)
      .leftJoin(RELEASES, `${RELEASES}.id`, `${ITEMS}.release_id`)
      .select(QUEUE_CONTEXT_COLUMNS);
    if (filter.state !== undefined) {
      query.where(`${ITEMS}.state`, parseQueueState(filter.state));
    }
    const rows = await query
      .orderBy(`${ITEMS}.queue_priority`, 'desc')
      .orderBy(`${ITEMS}.created_at`, 'desc')
      .orderBy(`${ITEMS}.id`, 'desc');
    return rows.map(mapQueueItemWithContext);
  }

  async listBySeriesWithContext(seriesId: number): Promise<QueueItemWithContext[]> {
    const rows = await this.db<QueueItemContextRow>(ITEMS)
      .innerJoin(SERIES, `${SERIES}.id`, `${ITEMS}.series_id`)
      .leftJoin(RELEASES, `${RELEASES}.id`, `${ITEMS}.release_id`)
      .select(QUEUE_CONTEXT_COLUMNS)
      .where(`${ITEMS}.series_id`, seriesId)
      .orderBy(`${ITEMS}.created_at`, 'desc')
      .orderBy(`${ITEMS}.id`, 'desc');
    return rows.map(mapQueueItemWithContext);
  }

  async findActiveByRelease(releaseId: number): Promise<QueueItem | null> {
    const row = await this.db<QueueItemRow>(ITEMS)
      .where('release_id', releaseId)
      .whereIn('state', [...ACTIVE_QUEUE_STATES])
      .orderBy('created_at', 'desc')
      .first();
    return row ? mapQueueItem(row) : null;
  }

  /**
   * T53: an explicit download of one episode is only blocked by a row that is still working on it.
   * The candidate rows are the active ones of the same series/season — a handful — and the episode
   * list is matched in TypeScript because `episodes` is a JSON column and the number must match a
   * *value* of that array, not a substring of it.
   */
  async findActiveByEpisode(
    seriesId: number,
    season: number,
    episode: number,
  ): Promise<QueueItem | null> {
    const rows = await this.db<QueueItemRow>(ITEMS)
      .where('series_id', seriesId)
      .where('season', season)
      .whereIn('state', [...ACTIVE_QUEUE_STATES])
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc');
    for (const row of rows) {
      const item = mapQueueItem(row);
      if (item.episodes.includes(episode)) return item;
    }
    return null;
  }

  /**
   * Every row of one watchdog chain, root included (T28.3): the root is the row whose `id` is the
   * chain id and whose `chain_id` is `NULL`, its replacements carry `chain_id = <root>`.
   */
  async listByChainWithContext(chainId: string): Promise<QueueItemWithContext[]> {
    const rows = await this.db<QueueItemContextRow>(ITEMS)
      .innerJoin(SERIES, `${SERIES}.id`, `${ITEMS}.series_id`)
      .leftJoin(RELEASES, `${RELEASES}.id`, `${ITEMS}.release_id`)
      .select(QUEUE_CONTEXT_COLUMNS)
      .where((builder) => {
        builder.where(`${ITEMS}.chain_id`, chainId).orWhere(`${ITEMS}.id`, chainId);
      })
      .orderBy(`${ITEMS}.swap_index`, 'asc')
      .orderBy(`${ITEMS}.created_at`, 'asc')
      .orderBy(`${ITEMS}.id`, 'asc');
    return rows.map(mapQueueItemWithContext);
  }

  async count(): Promise<number> {
    return readCount(await this.db(ITEMS).count({ total: '*' }));
  }
}
