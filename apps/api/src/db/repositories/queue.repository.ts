import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Knex } from 'knex';
import { nowIso, parseQueueState, readCount } from '../codec.js';
import { InvalidQueueStateError } from '../errors.js';
import type { QueueRepository } from '../ports.js';
import { mapQueueItem, mapQueueItemWithContext, mapQueueTransition } from '../rows.js';
import type { QueueItemContextRow, QueueItemRow, QueueTransitionRow } from '../rows.js';
import type {
  ImportedFileEpisode,
  NewQueueItem,
  QueueFileInfo,
  QueueItem,
  QueueItemTranslation,
  QueueItemWithContext,
  QueueItemWithTransitions,
  QueueState,
  QueueTransition,
  QueueTransitionOptions,
} from '../types.js';
import { ACTIVE_QUEUE_STATES, isQueueState } from '../types.js';

const ITEMS = 'queue_items';
const TRANSITIONS = 'queue_item_transitions';
const SERIES = 'series';
const RELEASES = 'releases';
const EPISODES = 'episodes';
const FILES = 'episode_files';
const TRANSLATIONS = 'queue_item_translations';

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
  constructor(private readonly db: Knex) {}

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

    return this.findById(id);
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
    return this.findById(id);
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
    return this.findById(id);
  }

  async markDownloadRemoved(id: string, at: string): Promise<QueueItem | null> {
    const updated = await this.db(ITEMS)
      .where('id', id)
      .update({ download_removed_at: at, updated_at: at });
    return updated === 0 ? null : this.findById(id);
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
