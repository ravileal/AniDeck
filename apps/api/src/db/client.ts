import knexFactory from 'knex';
import type { Knex } from 'knex';
import { createLibsqlKnex } from 'knex-libsql-client';
import { isInMemoryDatabase, resolveDatabaseUrl, resolveDbClient } from './config.js';
import type { DbClientKind } from './config.js';

/**
 * The raw SQLite client: one knex instance, its pool and its per-connection pragmas.
 *
 * Split from `index.ts` because the connection policy (wait budget, pool width) grew its own
 * reasons and the file that owns the repositories is ratcheted for length; nothing here imports a
 * repository, so the dependency still points one way.
 */

/**
 * How long a connection waits for a competing writer before SQLite answers `SQLITE_BUSY`.
 *
 * SQLite's own default is 0 (fail at once); better-sqlite3 ships 5000 ms. Five seconds is shorter
 * than a real import writes, so a second connection used to give up while the first was still
 * legitimately inside a transaction. 10 s is the connection's own wait — unrelated to any caller's
 * timeout — and `SQLITE_BUSY_TIMEOUT_MS` overrides it.
 */
export const DEFAULT_BUSY_TIMEOUT_MS = 10_000;

/**
 * Connections per file database. WAL lets readers work while one writer holds its transaction, and
 * a one-connection pool cannot: every request queues behind the slowest writer, and a queued query
 * that its caller abandons is what surfaces as `Unable to acquire a connection`. Memory databases
 * are pinned to one connection below — every `:memory:` connection is a different, empty database.
 */
export const DEFAULT_FILE_POOL_MAX = 4;

/** Reads a positive integer from the environment, falling back on anything unparseable. */
const intFromEnv = (name: string, fallback: number, min: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
};

export interface KnexClientOptions {
  /** Overrides `SQLITE_BUSY_TIMEOUT_MS`. */
  busyTimeoutMs?: number;
  /** Overrides `SQLITE_POOL_MAX`; ignored for memory databases, which always use one connection. */
  poolMax?: number;
  /** Overrides the 30 s wait for a free connection. */
  acquireTimeoutMs?: number;
  /** Selects the DB driver. Default: better-sqlite3. */
  client?: DbClientKind;
  /** For libsql server mode: URL (libsql://, http(s)://, ws(s)://, file:). */
  url?: string;
}

const createBetterSqliteClient = (
  dbPath: string,
  options: KnexClientOptions,
  memory: boolean,
  poolMax: number,
  busyTimeoutMs: number,
): Knex =>
  knexFactory({
    client: 'better-sqlite3',
    connection: { filename: dbPath },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: poolMax,
      acquireTimeoutMillis: options.acquireTimeoutMs ?? 30_000,
      afterCreate: (
        connection: unknown,
        done: (error: Error | null, connection: unknown) => void,
      ): void => {
        try {
          const database = connection as { pragma(source: string): unknown };
          database.pragma('foreign_keys = ON');
          database.pragma('journal_mode = WAL');
          // The pragma is per connection, not per database file: every pooled connection carries
          // its own wait budget.
          database.pragma(`busy_timeout = ${busyTimeoutMs}`);
          done(null, connection);
        } catch (error) {
          done(error instanceof Error ? error : new Error(String(error)), connection);
        }
      },
    },
  });

const isRemoteLibsqlUrl = (url: string): boolean => /^(libsql|https?|wss?):/.test(url);

const createLibsqlClient = (
  dbPath: string,
  options: KnexClientOptions,
  memory: boolean,
  poolMax: number,
  busyTimeoutMs: number,
): Knex => {
  const url =
    options.url ??
    resolveDatabaseUrl() ??
    (memory ? ':memory:' : dbPath.startsWith('file:') ? dbPath : `file:${dbPath}`);
  const initCommands = isRemoteLibsqlUrl(url)
    ? ['PRAGMA foreign_keys = ON']
    : [
        'PRAGMA foreign_keys = ON',
        'PRAGMA journal_mode = WAL',
        `PRAGMA busy_timeout = ${busyTimeoutMs}`,
      ];
  return createLibsqlKnex({
    connection: { url, initCommands },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: poolMax,
      acquireTimeoutMillis: options.acquireTimeoutMs ?? 30_000,
    },
  }) as unknown as Knex;
};

/** SQLite client (better-sqlite3 by default, libsql/sqld when configured). */
export const createKnexClient = (dbPath: string, options: KnexClientOptions = {}): Knex => {
  const memory = isInMemoryDatabase(dbPath);
  const busyTimeoutMs =
    options.busyTimeoutMs ?? intFromEnv('SQLITE_BUSY_TIMEOUT_MS', DEFAULT_BUSY_TIMEOUT_MS, 0);
  // `:memory:` is per connection: a second connection would be a second empty database with no
  // migrations, so this one project cannot be widened without breaking every in-memory spec.
  const poolMax = memory
    ? 1
    : (options.poolMax ?? intFromEnv('SQLITE_POOL_MAX', DEFAULT_FILE_POOL_MAX, 1));
  const client = options.client ?? resolveDbClient();

  if (client === 'libsql') {
    return createLibsqlClient(dbPath, options, memory, poolMax, busyTimeoutMs);
  }
  return createBetterSqliteClient(dbPath, options, memory, poolMax, busyTimeoutMs);
};
