import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Knex } from 'knex';
import { nowIso, parseQueueState, readCount } from '../codec.js';
import { InvalidQueueStateError } from '../errors.js';
import type { QueueRepository } from '../ports.js';
import {
  mapDownloadSwap,
  mapQueueItem,
  mapQueueItemWithContext,
  mapQueueTransition,
} from '../rows.js';
import type {
  DownloadSwapRow,
  QueueItemContextRow,
  QueueItemRow,
  QueueTransitionRow,
} from '../rows.js';
import type {
  DownloadSwap,
  ImportedFileEpisode,
  NewDownloadSwap,
  NewQueueItem,
  PrepareState,
  QueueFileInfo,
  QueueHealthUpdate,
  QueueItem,
  QueueItemTranslation,
  QueueItemWithContext,
  QueueItemWithTransitions,
  QueueState,
  QueueSwapSummary,
  QueueTransition,
  QueueTransitionOptions,
} from '../types.js';
import { ACTIVE_QUEUE_STATES, isPrepareState, isQueueState } from '../types.js';

const ITEMS = 'queue_items';
const TRANSITIONS = 'queue_item_transitions';
const SERIES = 'series';
const RELEASES = 'releases';
const EPISODES = 'episodes';
const FILES = 'episode_files';
const TRANSLATIONS = 'queue_item_translations';
const SWAPS = 'download_swaps';
const BLOCKLIST = 'blocklist';

/** One row of the files join below: the library file plus the episode it belongs to (T26.1). */
interface ImportedFileRow {
  series_id: number;
  season: number;
  number: number;
  path: string;
  size: number;
}

/** One row of `queue_item_translations`, read newest first (T26.1). */
interface TranslationRow {
  download_id: string;
  status: string;
  reason: string | null;
  file: string;
  translated_at: string;
}

/** One swap joined with the dropped row's chain position (T28.3). */
interface ChainSwapRow {
  download_id: string;
  chain_id: string | null;
  swap_index: number;
  reason: string;
  created_at: string;
}

const toImportedFileEpisode = (
  row: Pick<ImportedFileRow, 'series_id' | 'season' | 'number'>,
): ImportedFileEpisode => ({
  seriesId: row.series_id,
  season: row.season,
  number: row.number,
});

/**
 * Column list of `listWithContext`. `queue_items.*` keeps the row mapping identical to `list`;
 * every release column is aliased so `releases.id`/`series_id` do not collide with the queue row's.
 */
const QUEUE_CONTEXT_COLUMNS = [
  `${ITEMS}.*`,
  `${SERIES}.title_romaji as series_title`,
  `${RELEASES}.id as release_pk`,
  `${RELEASES}.series_id as release_series_id`,
  `${RELEASES}.indexer as release_indexer`,
  `${RELEASES}.title as release_title`,
  `${RELEASES}.guid as release_guid`,
  `${RELEASES}.info_hash as release_info_hash`,
  `${RELEASES}.size as release_size`,
  `${RELEASES}.seeders as release_seeders`,
  `${RELEASES}.category as release_category`,
  `${RELEASES}.parsed as release_parsed`,
  `${RELEASES}.score as release_score`,
  `${RELEASES}.verdict as release_verdict`,
  `${RELEASES}.rejected_reason as release_rejected_reason`,
  `${RELEASES}.reasons as release_reasons`,
  `${RELEASES}.published_at as release_published_at`,
  `${RELEASES}.fetched_at as release_fetched_at`,
];

/**
 * knex implementation of `QueueRepository`.
 *
 * `state` is a string column, but every write is validated against the plan's enum first: an
 * invalid state throws `InvalidQueueStateError` before a single row is touched. Every state change
 * appends a transition row, including the creation (`null → queued`), so `GET /queue/:id` can return
 * the full history with the hub event id that caused each step.
 */
export class KnexQueueRepository implements QueueRepository {
  private mutationListener: (() => void) | null = null;

  constructor(private readonly db: Knex) {}

  /** T29.1: the queue screen is push-only, so the repository reports every DTO-affecting write. */
  onMutation(listener: () => void): void {
    this.mutationListener = listener;
  }

  /**
   * Reports one write that may have changed the DTO. Called after the row is durable and, where the
   * method reads the row back, after that read — the list the stream rebuilds must see the committed
   * value, not the one it replaced. A throwing listener never fails the write it was reporting.
   */
  private mutated(): void {
    try {
      this.mutationListener?.();
    } catch {
      // Reporting is best-effort: the write already happened and must not be rolled back by it.
    }
  }

  async create(input: NewQueueItem): Promise<QueueItem> {
    const state = input.state ?? 'queued';
    if (!isQueueState(state)) throw new InvalidQueueStateError(state);

    const timestamp = nowIso();
    const row: QueueItemRow = {
      id: input.id ?? randomUUID(),
      series_id: input.seriesId,
      release_id: input.releaseId ?? null,
      season: input.season ?? 1,
      episodes: JSON.stringify(input.episodes ?? []),
      magnet: input.magnet ?? null,
      torrent_url: input.torrentUrl ?? null,
      info_hash: input.infoHash ?? null,
      state,
      attempts: input.attempts ?? 0,
      last_error: null,
      removed_episodes: '[]',
      download_removed_at: null,
      paused_at: null,
      prepare_state: input.prepareState ?? null,
      prepare_error: null,
      chain_id: input.chainId ?? null,
      swap_index: input.swapIndex ?? 0,
      swap_reason: input.swapReason ?? null,
      health_verdict: null,
      health_checked_at: null,
      health_details: null,
      strikes: 0,
      created_at: timestamp,
      updated_at: timestamp,
    };

    await this.db.transaction(async (trx) => {
      await trx(ITEMS).insert(row);
      await trx(TRANSITIONS).insert({
        queue_item_id: row.id,
        from_state: null,
        to_state: state,
        event_id: null,
        at: timestamp,
      });
    });

    const created = await this.findById(row.id);
    if (!created) throw new Error('queue item insert succeeded but the row cannot be read back');
    this.mutated();
    return created;
  }

  async findById(id: string): Promise<QueueItem | null> {
    const row = await this.db<QueueItemRow>(ITEMS).where('id', id).first();
    return row ? mapQueueItem(row) : null;
  }

  async findByIdWithTransitions(id: string): Promise<QueueItemWithTransitions | null> {
    const item = await this.findById(id);
    if (!item) return null;
    return { ...item, transitions: await this.listTransitions(id) };
  }

  async list(filter: { state?: QueueState } = {}): Promise<QueueItem[]> {
    const query = this.db<QueueItemRow>(ITEMS).select('*');
    if (filter.state !== undefined) query.where('state', parseQueueState(filter.state));
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc');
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
    const rows = await query.orderBy(`${ITEMS}.created_at`, 'desc').orderBy(`${ITEMS}.id`, 'desc');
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
    await this.db(BLOCKLIST)
      .insert({
        info_hash: infoHash,
        series_id: input.seriesId,
        release_id: input.releaseId,
        reason: input.reason,
        created_at: input.at,
      })
      .onConflict('info_hash')
      .ignore();
  }

  /** Persists one probe snapshot and its strike count without touching the state (T28.3). */
  async updateHealth(id: string, update: QueueHealthUpdate): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({
        health_verdict: update.verdict,
        health_checked_at: update.checkedAt,
        health_details: JSON.stringify(update.details),
        strikes: update.strikes,
      });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Puts an existing row at the end of a watchdog chain (T28.3), clearing the strikes that belonged
   * to the torrent it replaces: the new torrent has not been judged yet.
   */
  async adoptIntoChain(
    id: string,
    chain: { chainId: string; swapIndex: number; swapReason: string },
  ): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS).where('id', id).update({
      chain_id: chain.chainId,
      swap_index: chain.swapIndex,
      swap_reason: chain.swapReason,
      strikes: 0,
      health_verdict: null,
      health_checked_at: null,
      health_details: null,
    });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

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

  async transition(
    id: string,
    to: QueueState,
    options: QueueTransitionOptions = {},
  ): Promise<QueueItem | null> {
    if (!isQueueState(to)) throw new InvalidQueueStateError(to);

    const current = await this.findById(id);
    if (!current) return null;

    const timestamp = nowIso();
    const changes: Partial<QueueItemRow> = { state: to, updated_at: timestamp };
    if (options.lastError !== undefined) changes.last_error = options.lastError;
    if (options.bumpAttempts === true) changes.attempts = current.attempts + 1;

    await this.db.transaction(async (trx) => {
      await trx(ITEMS).where('id', id).update(changes);
      await trx(TRANSITIONS).insert({
        queue_item_id: id,
        from_state: current.state,
        to_state: to,
        event_id: options.eventId ?? null,
        at: timestamp,
      });
    });

    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * T19.3: a live row learns about a second episode from the same pack. The list is persisted as a
   * sorted, de-duplicated JSON array; `lastError` rides in the same UPDATE because the row's state —
   * and therefore its transition history — must not change.
   */
  async setEpisodes(
    id: string,
    episodes: number[],
    options: { lastError?: string | null } = {},
  ): Promise<QueueItem | null> {
    const current = await this.findById(id);
    if (!current) return null;

    const sorted = [...new Set(episodes)].sort((left, right) => left - right);
    const changes: Partial<QueueItemRow> = {
      episodes: JSON.stringify(sorted),
      updated_at: nowIso(),
    };
    if (options.lastError !== undefined) changes.last_error = options.lastError;

    await this.db<QueueItemRow>(ITEMS).where('id', id).update(changes);
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  async markEpisodeRemoved(id: string, episodeNumber: number): Promise<QueueItem | null> {
    const current = await this.findById(id);
    if (current === null) return null;

    const episodes = [...new Set([...(current.removedEpisodes ?? []), episodeNumber])].sort(
      (left, right) => left - right,
    );
    await this.db(ITEMS)
      .where('id', id)
      .update({ removed_episodes: JSON.stringify(episodes), updated_at: nowIso() });
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Clears one episode from the removal stamp of every row of a series (T52).
   *
   * The delete path stamps `(season, number)` on the rows that imported the file, and the playback
   * reads that stamp as "the player's finished torrent of this episode is not our file any more".
   * The moment the episode has a file again that statement is false, so every row carrying it is
   * rewritten — not just the row that is importing now, because the producing row of a re-grab can
   * be an older one. The stamp used to only ever grow, which left a re-imported file refused.
   */
  async clearEpisodeRemoved(
    seriesId: number,
    season: number,
    episodeNumber: number,
  ): Promise<number> {
    const rows = (await this.db<QueueItemRow>(ITEMS).where('series_id', seriesId)).map(
      mapQueueItem,
    );
    const stamped = rows.filter(
      (row) => row.season === season && (row.removedEpisodes ?? []).includes(episodeNumber),
    );
    if (stamped.length === 0) return 0;

    const timestamp = nowIso();
    await this.db.transaction(async (trx) => {
      for (const row of stamped) {
        const episodes = (row.removedEpisodes ?? []).filter((number) => number !== episodeNumber);
        await trx(ITEMS)
          .where('id', row.id)
          .update({ removed_episodes: JSON.stringify(episodes), updated_at: timestamp });
      }
    });
    this.mutated();
    return stamped.length;
  }

  async markDownloadRemoved(id: string, at: string): Promise<QueueItem | null> {
    const updated = await this.db(ITEMS)
      .where('id', id)
      .update({ download_removed_at: at, updated_at: at });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  /**
   * Writes or clears the pause marker of one row (T43).
   *
   * `at` is the instant the client accepted the stop; `null` is the resume, which clears the marker
   * so the watchdog sees the row again. The state is deliberately untouched: pausing is an
   * operation on the torrent, not an edge of the state machine. Returns `null` for an unknown id.
   */
  async markPaused(id: string, at: string | null): Promise<QueueItem | null> {
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({ paused_at: at, updated_at: at ?? nowIso() });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  async markPrepareState(
    id: string,
    state: PrepareState,
    error: string | null = null,
  ): Promise<QueueItem | null> {
    if (!isPrepareState(state)) throw new InvalidQueueStateError(state);
    const updated = await this.db<QueueItemRow>(ITEMS)
      .where('id', id)
      .update({ prepare_state: state, prepare_error: error, updated_at: nowIso() });
    if (updated === 0) return null;
    const item = await this.findById(id);
    this.mutated();
    return item;
  }

  async unblockSeries(seriesId: number, reason: string): Promise<number> {
    return this.db('blocklist').where('series_id', seriesId).andWhere('reason', reason).del();
  }

  async listTransitions(id: string): Promise<QueueTransition[]> {
    const rows = await this.db<QueueTransitionRow>(TRANSITIONS)
      .where('queue_item_id', id)
      .orderBy('id', 'asc');
    return rows.map(mapQueueTransition);
  }

  async listTransitionsFor(ids: string[]): Promise<Map<string, QueueTransition[]>> {
    const grouped = new Map<string, QueueTransition[]>();
    // `whereIn` with an empty list would still issue a query; callers expect none (T9.12).
    if (ids.length === 0) return grouped;

    const rows = await this.db<QueueTransitionRow>(TRANSITIONS)
      .whereIn('queue_item_id', ids)
      .orderBy('id', 'asc');
    for (const row of rows) {
      const list = grouped.get(row.queue_item_id);
      if (list === undefined) grouped.set(row.queue_item_id, [mapQueueTransition(row)]);
      else list.push(mapQueueTransition(row));
    }
    return grouped;
  }

  /**
   * The imported library files of every row of one list read (T26.1).
   *
   * One query for the whole list, scoped to the `(series_id, season)` pairs the rows name — the
   * episode numbers are matched in TypeScript against each row's own `episodes`, because two rows of
   * one season may cover different numbers and a SQL list of every number would fan out. The queue
   * list is polled every 3 s, so this is the difference between one round trip and N.
   */
  async listImportedFiles(
    items: readonly Pick<QueueItem, 'id' | 'seriesId' | 'season' | 'episodes'>[],
  ): Promise<Map<string, QueueFileInfo[]>> {
    const grouped = new Map<string, QueueFileInfo[]>();
    if (items.length === 0) return grouped;

    const pairs = new Map<string, { seriesId: number; season: number }>();
    for (const item of items) {
      pairs.set(`${item.seriesId}:${item.season}`, {
        seriesId: item.seriesId,
        season: item.season,
      });
    }

    const rows = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
        `${FILES}.size as size`,
      )
      .where((builder) => {
        for (const pair of pairs.values()) {
          builder.orWhere({
            [`${EPISODES}.series_id`]: pair.seriesId,
            [`${EPISODES}.season`]: pair.season,
          });
        }
      });

    const byEpisode = new Map<string, QueueFileInfo>();
    for (const row of rows) {
      byEpisode.set(`${row.series_id}:${row.season}:${row.number}`, {
        episode: row.number,
        path: row.path,
        size: Number(row.size),
      });
    }

    for (const item of items) {
      const files: QueueFileInfo[] = [];
      const episodes = [...new Set(item.episodes)].sort((left, right) => left - right);
      for (const episode of episodes) {
        const file = byEpisode.get(`${item.seriesId}:${item.season}:${episode}`);
        if (file !== undefined) files.push(file);
      }
      if (files.length > 0) grouped.set(item.id, files);
    }
    return grouped;
  }

  /**
   * The episode an imported library file belongs to (T26.1).
   *
   * The exact path is the tracker's own row and wins. The basename fallback exists because the
   * translator may report the file under a different mount (`/animes/...`) than the library path
   * the importer stored; matching the name is the only common key then. The fallback is verified in
   * TypeScript instead of trusting `LIKE`: a basename carrying `%` or `_` must still match itself.
   */
  async findEpisodeByFile(file: string): Promise<ImportedFileEpisode | null> {
    const wanted = file.trim();
    if (wanted === '') return null;

    const exact = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
      )
      .where(`${FILES}.path`, wanted)
      .first();
    if (exact !== undefined) return toImportedFileEpisode(exact);

    const name = basename(wanted);
    if (name === '') return null;

    const candidates = await this.db<ImportedFileRow>(FILES)
      .innerJoin(EPISODES, `${EPISODES}.id`, `${FILES}.episode_id`)
      .select(
        `${EPISODES}.series_id as series_id`,
        `${EPISODES}.season as season`,
        `${EPISODES}.number as number`,
        `${FILES}.path as path`,
      )
      .where(`${FILES}.path`, 'like', `%${name}`)
      .orderBy([
        { column: `${EPISODES}.series_id` },
        { column: `${EPISODES}.season` },
        { column: `${EPISODES}.number` },
      ]);
    const match = candidates.find((row) => basename(row.path) === name);
    return match === undefined ? null : toImportedFileEpisode(match);
  }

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

  async count(): Promise<number> {
    return readCount(await this.db(ITEMS).count({ total: '*' }));
  }
}
