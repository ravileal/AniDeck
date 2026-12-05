import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDatabase } from '../../src/db/index.js';
import type { DatabaseContext } from '../../src/db/index.js';

/**
 * A database file that belongs to this vitest worker alone.
 *
 * Two sources of `database is locked` in a SQLite test suite: one file shared by parallel workers,
 * and one file shared by several apps inside the same worker. Neither is possible here — the path
 * is created under `mkdtemp` (unique even if the pool id is missing) and named with the worker, so a
 * failure of this scheme shows up in the filename instead of as an intermittent lock. The `:memory:`
 * database the api helpers use is stricter still: it is per connection, so no lock can exist.
 */
export const workerDatabasePath = (label = 'db'): string => {
  const worker = process.env.VITEST_WORKER_ID ?? process.env.VITEST_POOL_ID ?? '0';
  const dir = mkdtempSync(join(tmpdir(), `anime-tracker-${label}-w${worker}-`));
  return join(dir, 'test.db');
};

/**
 * Every DB test gets its own directory under the OS temp dir — never inside the repository
 * (task T1.1 rule: tests use temp dirs under the workspace or os.tmpdir()).
 */
export interface TempDatabase {
  dir: string;
  path: string;
  context: DatabaseContext;
  cleanup(): Promise<void>;
}

export const createTempDatabase = async (
  options: { migrate?: boolean } = {},
): Promise<TempDatabase> => {
  const path = workerDatabasePath();
  const context = await openDatabase({ path, migrate: options.migrate ?? true });
  return {
    dir: dirname(path),
    path,
    context,
    async cleanup(): Promise<void> {
      await context.close();
      rmSync(dirname(path), { recursive: true, force: true });
    },
  };
};

/** Names of the user tables currently in the file, sorted. */
export const tableNames = async (context: DatabaseContext): Promise<string[]> => {
  const rows: unknown = await context.knex.raw(
    "select name from sqlite_master where type = 'table' order by name",
  );
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row === 'object' && row !== null ? (row as { name?: unknown }).name : ''))
    .filter((name): name is string => typeof name === 'string');
};

/** Column names of one table from `pragma table_info`, in schema order. */
export const columnNames = async (context: DatabaseContext, table: string): Promise<string[]> => {
  const rows: unknown = await context.knex.raw(`pragma table_info('${table}')`);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row === 'object' && row !== null ? (row as { name?: unknown }).name : ''))
    .filter((name): name is string => typeof name === 'string');
};

/** Index names for a table, sorted — used to prove `down()` actually drops what `up()` created. */
export const indexNames = async (context: DatabaseContext): Promise<string[]> => {
  const rows: unknown = await context.knex.raw(
    "select name from sqlite_master where type = 'index' and name not like 'sqlite_%' order by name",
  );
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row === 'object' && row !== null ? (row as { name?: unknown }).name : ''))
    .filter((name): name is string => typeof name === 'string');
};
