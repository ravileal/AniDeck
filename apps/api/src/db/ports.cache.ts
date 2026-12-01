/**
 * The two side stores (tasks T14.1 and T11.2) — release pages and settings.
 *
 * Split out of `ports.ts`, which re-exports them. Neither stores domain rows: the page cache keeps
 * immutable page content per URL, and the settings store keeps opaque TEXT values.
 */

/**
 * A release page as the cache keeps it (task T14.1). Immutable content per URL: a torrent's
 * description and file list never change, so a row is reused until LRU evicts it.
 */
export interface CachedDescription {
  readonly url: string;
  readonly indexer: string;
  readonly text: string;
  readonly files: string[];
  /**
   * File name → size in bytes (T22.2); `null` for a row written before sizes were extracted, `{}`
   * when the page listed no sizes.
   */
  readonly fileSizes: Readonly<Record<string, number>> | null;
  /**
   * Version of the parser that wrote the row (T22.3). A row written by an older parser is a miss, so
   * a repaired extractor re-reads its own pages instead of trusting a stale `{}` forever; `0` for a
   * row written before the column existed.
   */
  readonly parserVersion: number;
  /** ISO-8601 instant the page was last read; the clock of the 1-day TTL (T17.2). */
  readonly fetchedAt: string;
}

/**
 * Cache of release pages (task T14.1). `get`/`put` store the normalised description; `touch` records
 * a cache hit for the LRU clock, and `prune` keeps the table bounded.
 */
export interface DescriptionCacheRepository {
  get(url: string): Promise<CachedDescription | null>;
  put(entry: {
    url: string;
    indexer: string;
    text: string;
    files: readonly string[];
    fileSizes?: Readonly<Record<string, number>>;
    parserVersion: number;
  }): Promise<void>;
  touch(url: string): Promise<void>;
  /** Deletes everything but the `maxRows` most recently used rows; returns how many went. */
  prune(maxRows: number): Promise<number>;
  count(): Promise<number>;
}

/**
 * The settings key/value store (task T11.2). Values are opaque TEXT here; the scoring module owns
 * the JSON contract of the one key it writes (`scoring.profile`).
 */
export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
