import { randomUUID } from 'node:crypto';
import { readCount } from '../../codec.js';
import { mapDownloadSwap } from '../../rows.js';
import type { DownloadSwapRow } from '../../rows.js';
import type { DownloadSwap, NewDownloadSwap, QueueItem, QueueSwapSummary } from '../../types.js';
import type { ChainSwapRow } from './queue-schema.js';
import { ITEMS, SERIES, SWAPS } from './queue-schema.js';
import { QueueStore } from './queue-store.js';

/** `download_swaps` (T28.3): the watchdog's audit trail and the notification feed. */
export class QueueSwapStore extends QueueStore {
  /** Appends the audit row of one swap attempt and answers it with its resolved chain/series. */
  async recordSwap(input: NewDownloadSwap): Promise<DownloadSwap> {
    const id = randomUUID();
    const details = input.details === null ? null : JSON.stringify(input.details);
    await this.db(SWAPS).insert({
      id,
      download_id: input.downloadId,
      next_download_id: input.nextDownloadId,
      series_id: input.seriesId,
      season: input.season,
      episodes: JSON.stringify(input.episodes),
      from_info_hash: input.fromInfoHash,
      from_title: input.fromTitle,
      from_indexer: input.fromIndexer,
      to_info_hash: input.toInfoHash,
      to_title: input.toTitle,
      to_indexer: input.toIndexer,
      reason: input.reason,
      details,
      created_at: input.createdAt,
    });

    const [context, seriesTitle] = await Promise.all([
      this.db<{ id: string; chain_id: string | null }>(ITEMS)
        .where('id', input.downloadId)
        .first('id', 'chain_id'),
      this.db<{ title_romaji: string }>(SERIES).where('id', input.seriesId).first('title_romaji'),
    ]);

    this.mutated();
    return {
      id,
      ...input,
      episodes: [...input.episodes],
      seriesTitle: seriesTitle?.title_romaji ?? '',
      chainId: context?.chain_id ?? context?.id ?? input.downloadId,
    };
  }

  /** The notification feed: newest first, scoped to a time window and capped by the caller. */
  async listSwapsSince(since: string, limit: number): Promise<DownloadSwap[]> {
    const rows = (await this.db(`${SWAPS} as s`)
      .leftJoin(`${ITEMS} as q`, `q.id`, `s.download_id`)
      .innerJoin(`${SERIES} as series`, `series.id`, `s.series_id`)
      .select(
        's.*',
        this.db.raw('coalesce(q.chain_id, q.id) as chain_id'),
        'series.title_romaji as series_title',
      )
      .where('s.created_at', '>=', since)
      .orderBy('s.created_at', 'desc')
      .orderBy('s.id', 'desc')
      .limit(limit)) as DownloadSwapRow[];
    return rows.map(mapDownloadSwap);
  }

  /** Every swap of one chain, oldest first, for `GET /queue/:id/history` (T28.3). */
  async listSwapsByChain(chainId: string): Promise<DownloadSwap[]> {
    const rows = (await this.db(`${SWAPS} as s`)
      .innerJoin(`${ITEMS} as q`, `q.id`, `s.download_id`)
      .innerJoin(`${SERIES} as series`, `series.id`, `s.series_id`)
      .select(
        's.*',
        this.db.raw('coalesce(q.chain_id, q.id) as chain_id'),
        'series.title_romaji as series_title',
      )
      .where((builder) => {
        builder.where('q.chain_id', chainId).orWhere('q.id', chainId);
      })
      .orderBy('s.created_at', 'asc')
      .orderBy('s.id', 'asc')) as DownloadSwapRow[];
    return rows.map(mapDownloadSwap);
  }

  /**
   * The `QueueItemDTO.swap` summary for a batch of rows (T28.3).
   *
   * Chosen rule, as the task spec allows: count the swaps whose **dropped** row belongs to the same
   * chain and has `swap_index >= item.swapIndex` — i.e. the replacements this row is still upstream
   * of. `reason`/`at` are the newest such swap. A row at the tail of the chain counts 0 and the DTO
   * answers `swap: null`.
   */
  async findSwapSummaries(
    items: readonly Pick<QueueItem, 'id' | 'chainId' | 'swapIndex'>[],
  ): Promise<Map<string, QueueSwapSummary>> {
    const summaries = new Map<string, QueueSwapSummary>();
    if (items.length === 0) return summaries;

    const chains = [...new Set(items.map((item) => item.chainId ?? item.id))];
    const rows = await this.db<ChainSwapRow>(`${ITEMS} as q`)
      .innerJoin(`${SWAPS} as s`, `s.download_id`, `q.id`)
      .where((builder) => {
        builder.whereIn('q.chain_id', chains).orWhereIn('q.id', chains);
      })
      .select(
        'q.id as download_id',
        'q.chain_id as chain_id',
        'q.swap_index as swap_index',
        's.reason as reason',
        's.created_at as created_at',
      )
      .orderBy('s.created_at', 'desc')
      .orderBy('s.id', 'desc');

    const byChain = new Map<string, { swapIndex: number; reason: string; createdAt: string }[]>();
    for (const row of rows) {
      const chain = row.chain_id ?? row.download_id;
      const entry = {
        swapIndex: row.swap_index,
        reason: row.reason,
        createdAt: row.created_at,
      };
      const list = byChain.get(chain);
      if (list === undefined) byChain.set(chain, [entry]);
      else list.push(entry);
    }

    for (const item of items) {
      const chain = item.chainId ?? item.id;
      const relevant = (byChain.get(chain) ?? []).filter(
        (row) => row.swapIndex >= (item.swapIndex ?? 0),
      );
      const newest = relevant[0];
      if (newest !== undefined) {
        summaries.set(item.id, {
          count: relevant.length,
          reason: newest.reason,
          at: newest.createdAt,
        });
      }
    }
    return summaries;
  }

  /** Swaps already performed in a chain; the watchdog caps the chain with this number (T28.3). */
  async countSwapsInChain(chainId: string): Promise<number> {
    const rows = await this.db(`${SWAPS} as s`)
      .innerJoin(`${ITEMS} as q`, `q.id`, `s.download_id`)
      .where((builder) => {
        builder.where('q.chain_id', chainId).orWhere('q.id', chainId);
      })
      .count({ total: '*' });
    return readCount(rows);
  }
}
