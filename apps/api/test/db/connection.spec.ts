import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Knex } from 'knex';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createKnexClient,
  DEFAULT_BUSY_TIMEOUT_MS,
  DEFAULT_FILE_POOL_MAX,
  openDatabase,
} from '../../src/db/index.js';
import { workerDatabasePath } from './helpers.js';

/**
 * The connection contract that keeps a loaded machine from turning into a timeout.
 *
 * It pins three numbers instead of a mood:
 *
 * - `busy_timeout` — how long a connection waits for a competing writer. SQLite's default is 0 and
 *   better-sqlite3's is 5000, both shorter than a real write transaction, so a second connection
 *   used to answer `SQLITE_BUSY` ("database is locked") while the first was still working.
 * - pool size — a one-connection pool serializes every request behind the slowest transaction, and a
 *   query abandoned by its caller is what Nest logs as `Unable to acquire a connection`.
 * - one database file per worker, never the repository default.
 *
 * The read-behind-a-writer test carries the weight: with `max: 1` the read cannot start until the
 * transaction commits, so its 200 ms budget fails.
 */

const dirs: string[] = [];
const clients: Knex[] = [];

/** A throwaway directory; the file inside it is this spec's alone. */
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'anime-tracker-connection-'));
  dirs.push(dir);
  return dir;
};

const openClient = (path: string, options: Parameters<typeof createKnexClient>[1] = {}): Knex => {
  const client = createKnexClient(path, options);
  clients.push(client);
  return client;
};

/** `pragma X` answers one row keyed by the pragma's own column name (`busy_timeout` → `timeout`). */
const pragma = async (client: Knex, statement: string, column: string): Promise<unknown> => {
  const rows: unknown = await client.raw(`pragma ${statement}`);
  return Array.isArray(rows) && rows.length > 0
    ? (rows[0] as Record<string, unknown>)[column]
    : undefined;
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  for (const client of clients.splice(0)) await client.destroy();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('sqlite test connection', () => {
  it('waits 10s for a competing writer and keeps foreign keys on, in memory and on disk', async () => {
    const memory = openClient(':memory:');
    const file = openClient(join(tempDir(), 'test.db'));

    for (const client of [memory, file]) {
      expect(await pragma(client, 'busy_timeout', 'timeout')).toBe(DEFAULT_BUSY_TIMEOUT_MS);
      expect(await pragma(client, 'foreign_keys', 'foreign_keys')).toBe(1);
    }
    expect(DEFAULT_BUSY_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
  });

  it('honours SQLITE_BUSY_TIMEOUT_MS instead of the built-in 5s', async () => {
    const dir = tempDir();
    // Two clients on the same file: exactly the shape of an api and a worker sharing one database.
    const server = join(dir, 'test.db');
    const client = openClient(server, { busyTimeoutMs: 250 });
    const holder = openClient(server, { busyTimeoutMs: 250 });
    await client.raw('create table t (id integer primary key, v text)');
    expect(await pragma(client, 'busy_timeout', 'timeout')).toBe(250);

    // The second connection holds the write lock inside a transaction pinned to one connection;
    // at 250 ms the waiter gives up instead of hanging until the holder commits.
    const held = holder.transaction(async (trx) => {
      await trx.raw('insert into t (v) values (?)', ['held']);
      await delay(600);
    });
    await delay(100);

    const started = Date.now();
    await expect(client.raw('insert into t (v) values (?)', ['blocked'])).rejects.toThrow(
      /busy|locked/i,
    );
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(200);
    // It answered at its own 250 ms budget, not when the holder released the lock at ~600 ms.
    expect(elapsed).toBeLessThan(500);
    await held;
  });

  it('reads while another connection holds its write transaction (pool wider than one)', async () => {
    expect(DEFAULT_FILE_POOL_MAX).toBeGreaterThan(1);
    const client = openClient(join(tempDir(), 'test.db'));
    await client.raw('create table t (id integer primary key, v text)');
    await client.raw('insert into t (v) values (?)', ['seed']);

    // The writer holds the transaction across an await, so the event loop is free to run the read.
    const writer = client.transaction(async (trx) => {
      await trx.raw('insert into t (v) values (?)', ['inside']);
      await delay(400);
    });

    await delay(100);
    const started = Date.now();
    const rows = await client('t').count<{ total: number }[]>({ total: '*' });
    const elapsed = Date.now() - started;
    await writer;

    // With `max: 1` the count would wait for the commit (~300 ms of the 400); the pool gives it its
    // own connection, and WAL lets it read the last committed snapshot.
    expect(elapsed).toBeLessThan(200);
    expect(Number(rows[0]?.total)).toBe(1);
  });

  it('opens one file per worker, and two workers never share rows', async () => {
    const first = workerDatabasePath('isolation');
    const second = workerDatabasePath('isolation');
    dirs.push(dirname(first), dirname(second));

    expect(first).not.toBe(second);
    expect(first).not.toBe('./data/anime-tracker.db');
    expect(dirname(first)).toContain(
      `w${process.env.VITEST_WORKER_ID ?? process.env.VITEST_POOL_ID ?? '0'}`,
    );

    const a = await openDatabase({ path: first, migrate: true });
    const b = await openDatabase({ path: second, migrate: true });
    try {
      await a.series.create({
        anilistId: 10001,
        titleRomaji: 'Only in A',
        format: 'TV',
        rootFolder: '/library/only-in-a',
      });
      expect(await a.series.list()).toHaveLength(1);
      expect(await b.series.list()).toHaveLength(0);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
