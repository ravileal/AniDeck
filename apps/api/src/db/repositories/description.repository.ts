import type { Knex } from 'knex';
import { nowIso } from '../codec.js';
import type { CachedDescription, DescriptionCacheRepository } from '../ports.js';

const TABLE = 'release_descriptions';

/** One row as stored: `files` is JSON because SQLite has no array column. */
interface DescriptionRow {
  readonly url: string;
  readonly indexer: string;
  readonly text: string;
  readonly files: string;
  readonly fetched_at: string;
}

const toCached = (row: DescriptionRow): CachedDescription => ({
  url: row.url,
  indexer: row.indexer,
  text: row.text,
  files: parseFiles(row.files),
  fetchedAt: row.fetched_at,
});

/** A corrupt `files` cell costs the file evidence, never the text. */
const parseFiles = (raw: string): string[] => {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
};

/**
 * knex implementation of `DescriptionCacheRepository` (task T14.1): one page per URL.
 *
 * `put` overwrites the text and files of a URL but keeps the row's identity, so a repaired extractor
 * replaces stale content instead of duplicating it. It also stamps `fetched_at`: the row is a fresh
 * read, and the 1-day TTL (T17.2) counts from the last read — keeping the old timestamp would make
 * an expired page permanently expired. `touch` is the LRU clock: the enrichment service calls it for
 * every cache hit, and `prune` deletes the least recently used rows beyond the cap.
 */
export class KnexDescriptionRepository implements DescriptionCacheRepository {
  constructor(private readonly db: Knex) {}

  async get(url: string): Promise<CachedDescription | null> {
    const row = await this.db<DescriptionRow>(TABLE).where('url', url).first();
    return row === undefined ? null : toCached(row);
  }

  async put(entry: {
    url: string;
    indexer: string;
    text: string;
    files: readonly string[];
  }): Promise<void> {
    const at = nowIso();
    await this.db(TABLE)
      .insert({
        url: entry.url,
        indexer: entry.indexer,
        text: entry.text,
        files: JSON.stringify(entry.files),
        fetched_at: at,
        used_at: at,
      })
      .onConflict('url')
      .merge({
        indexer: entry.indexer,
        text: entry.text,
        files: JSON.stringify(entry.files),
        fetched_at: at,
        used_at: at,
      });
  }

  async touch(url: string): Promise<void> {
    await this.db(TABLE).where('url', url).update({ used_at: nowIso() });
  }

  async prune(maxRows: number): Promise<number> {
    if (!Number.isInteger(maxRows) || maxRows < 1) return 0;
    const keep = this.db(TABLE).select('url').orderBy('used_at', 'desc').limit(maxRows);
    return this.db(TABLE).whereNotIn('url', keep).del();
  }

  async count(): Promise<number> {
    const row = await this.db(TABLE).count<{ count: string | number }[]>({ count: '*' });
    const value = row[0]?.count ?? 0;
    return typeof value === 'number' ? value : Number.parseInt(String(value), 10) || 0;
  }
}
