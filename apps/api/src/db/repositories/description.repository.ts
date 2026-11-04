import type { Knex } from 'knex';
import { nowIso } from '../codec.js';
import type { CachedDescription, DescriptionCacheRepository } from '../ports.js';

const TABLE = 'release_descriptions';

/** One row as stored: `files`/`file_sizes` are JSON because SQLite has no object column. */
interface DescriptionRow {
  readonly url: string;
  readonly indexer: string;
  readonly text: string;
  readonly files: string;
  readonly file_sizes: string | null;
  readonly parser_version: number | null;
  readonly fetched_at: string;
}

/** A NULL `parser_version` is a row written before T22.3, which is exactly version `0`. */
const parseParserVersion = (raw: number | null): number => (raw === null ? 0 : raw);

const toCached = (row: DescriptionRow): CachedDescription => ({
  url: row.url,
  indexer: row.indexer,
  text: row.text,
  files: parseFiles(row.files),
  fileSizes: parseFileSizes(row.file_sizes),
  parserVersion: parseParserVersion(row.parser_version),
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
 * A `file_sizes` cell is `null` for a row that predates sizes, and `null` again for a value that
 * cannot be read — the caller treats both as a miss and re-reads the page. A parsed `{}` is a real
 * statement ("the page listed no sizes") and must not collapse into the miss.
 */
const parseFileSizes = (raw: string | null): Readonly<Record<string, number>> | null => {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const sizes: Record<string, number> = {};
    for (const [name, size] of Object.entries(value)) {
      if (typeof size === 'number' && Number.isFinite(size)) sizes[name] = size;
    }
    return sizes;
  } catch {
    return null;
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
    fileSizes?: Readonly<Record<string, number>>;
    parserVersion: number;
  }): Promise<void> {
    const at = nowIso();
    const fileSizes = JSON.stringify(entry.fileSizes ?? {});
    await this.db(TABLE)
      .insert({
        url: entry.url,
        indexer: entry.indexer,
        text: entry.text,
        files: JSON.stringify(entry.files),
        file_sizes: fileSizes,
        parser_version: entry.parserVersion,
        fetched_at: at,
        used_at: at,
      })
      .onConflict('url')
      .merge({
        indexer: entry.indexer,
        text: entry.text,
        files: JSON.stringify(entry.files),
        file_sizes: fileSizes,
        parser_version: entry.parserVersion,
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
