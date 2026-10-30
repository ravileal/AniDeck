import knexFactory from 'knex';
import type { Knex } from 'knex';
import { ensureDatabaseDirectory, resolveDatabasePath } from './config.js';
import { createMigrationSource } from './migrations/index.js';
import { KnexEpisodeRepository } from './repositories/episode.repository.js';
import { KnexQueueRepository } from './repositories/queue.repository.js';
import { KnexReleaseRepository } from './repositories/release.repository.js';
import { KnexSeriesRepository } from './repositories/series.repository.js';
import type { Repositories } from './ports.js';

/**
 * Database lifecycle for the api (task T1.1): create the knex client, run/rollback migrations,
 * expose the repositories and close cleanly. Kept Nest-free — `nest.providers.ts` is the only
 * file in this directory that knows about the DI container.
 */

/** knex's bookkeeping table; the plan's own tables are the six in §4 plus this one. */
export const MIGRATION_TABLE = 'knex_migrations';

export interface DatabaseContext extends Repositories {
  readonly knex: Knex;
  /** `GET /health` probe: true when a trivial query succeeds. */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface OpenDatabaseOptions {
  /** Overrides `DB_PATH`; relative paths resolve against the process cwd. */
  path?: string;
  /** Run pending migrations on open (the Nest factory does; tests usually ask explicitly). */
  migrate?: boolean;
  /** Create the parent directory (default true, requirement of T1.1). */
  ensureDirectory?: boolean;
}

/** better-sqlite3 client with the pragmas the schema relies on (FKs for the cascades). */
export const createKnexClient = (dbPath: string): Knex =>
  knexFactory({
    client: 'better-sqlite3',
    connection: { filename: dbPath },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate: (
        connection: unknown,
        done: (error: Error | null, connection: unknown) => void,
      ): void => {
        try {
          const database = connection as { pragma(source: string): unknown };
          database.pragma('foreign_keys = ON');
          database.pragma('journal_mode = WAL');
          done(null, connection);
        } catch (error) {
          done(error instanceof Error ? error : new Error(String(error)), connection);
        }
      },
    },
  });

export interface MigrationResult {
  batch: number;
  migrations: string[];
}

/** Applies every pending migration, in file-name order, through knex's migration runner. */
export const runMigrations = async (db: Knex): Promise<MigrationResult> => {
  const [batch, migrations] = await db.migrate.latest({
    migrationSource: createMigrationSource(),
    tableName: MIGRATION_TABLE,
  });
  return { batch, migrations };
};

/** Rolls back every applied batch (real `down()`, used by tests and by a dev reset). */
export const rollbackMigrations = async (db: Knex): Promise<MigrationResult> => {
  const [batch, migrations] = await db.migrate.rollback(
    { migrationSource: createMigrationSource(), tableName: MIGRATION_TABLE },
    true,
  );
  return { batch, migrations };
};

export const createDatabaseContext = (db: Knex): DatabaseContext => ({
  knex: db,
  series: new KnexSeriesRepository(db),
  episodes: new KnexEpisodeRepository(db),
  releases: new KnexReleaseRepository(db),
  queue: new KnexQueueRepository(db),
  async ping(): Promise<boolean> {
    try {
      await db.raw('select 1 as ok');
      return true;
    } catch {
      return false;
    }
  },
  async close(): Promise<void> {
    await db.destroy();
  },
});

/**
 * Opens the database described by `DB_PATH` (or the explicit path), creating the directory and
 * optionally migrating. Callers own the context and must `close()` it.
 */
export const openDatabase = async (options: OpenDatabaseOptions = {}): Promise<DatabaseContext> => {
  const dbPath = resolveDatabasePath(options.path);
  if (options.ensureDirectory !== false) ensureDatabaseDirectory(dbPath);
  const db = createKnexClient(dbPath);
  if (options.migrate === true) await runMigrations(db);
  return createDatabaseContext(db);
};

export { DEFAULT_DB_PATH, ensureDatabaseDirectory, resolveDatabasePath } from './config.js';
export { DuplicateAnilistIdError, InvalidQueueStateError } from './errors.js';
export { migrations, createMigrationSource } from './migrations/index.js';
export type { MigrationModule, NamedMigration } from './migrations/index.js';
export { KnexEpisodeRepository } from './repositories/episode.repository.js';
export { KnexQueueRepository } from './repositories/queue.repository.js';
export { KnexReleaseRepository } from './repositories/release.repository.js';
export { KnexSeriesRepository } from './repositories/series.repository.js';
export type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  Repositories,
  SeriesRepository,
} from './ports.js';
export type * from './types.js';
