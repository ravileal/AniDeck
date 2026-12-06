import type { Knex } from 'knex';
import { validateScoreProfile } from '@ravileal/anime-tracker-indexers';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { createKnexClient } from './client.js';
import {
  ensureDatabaseDirectory,
  isInMemoryDatabase,
  resolveDatabasePath,
  resolveDatabaseUrl,
  resolveDbClient,
} from './config.js';
import { createMigrationSource } from './migrations/index.js';
import { KnexDescriptionRepository } from './repositories/description.repository.js';
import { KnexEpisodeRepository } from './repositories/episode.repository.js';
import { KnexEpisodeProgressRepository } from './repositories/progress.repository.js';
import { KnexQueueRepository } from './repositories/queue.repository.js';
import { KnexReleaseRepository } from './repositories/release.repository.js';
import { KnexSeriesRepository } from './repositories/series.repository.js';
import { KnexSettingsRepository } from './repositories/settings.repository.js';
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
  /**
   * The series scoring override exactly as persisted (task T11.2).
   *
   * `mapSeries` completes a stored profile over the defaults for display, which is right for a row
   * written before T11.2 (a complete profile) but wrong for the partial patch this task stores: the
   * keys the user never named must keep inheriting the global profile. Inheritance therefore reads
   * the raw column through this method, still validating it (`null` when it no longer validates).
   */
  readStoredScoreProfile(seriesId: number): Promise<SeriesScoreProfile | null>;
  /** `GET /health` probe: true when a trivial query succeeds. */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/** The raw `series.score_profile` JSON, validated but not completed over the defaults. */
const readStoredScoreProfile = async (
  db: Knex,
  seriesId: number,
): Promise<SeriesScoreProfile | null> => {
  const row = await db<{ score_profile: string | null }>('series')
    .where('id', seriesId)
    .first('score_profile');
  const raw = row?.score_profile;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    validateScoreProfile(value);
    // A partial patch is answered as-is (cast); `resolveProfile` merges it key by key.
    return value as SeriesScoreProfile;
  } catch {
    return null;
  }
};

export interface OpenDatabaseOptions {
  /** Overrides `DB_PATH`; relative paths resolve against the process cwd. */
  path?: string;
  /** Run pending migrations on open (the Nest factory does; tests usually ask explicitly). */
  migrate?: boolean;
  /** Create the parent directory (default true, requirement of T1.1). */
  ensureDirectory?: boolean;
  /** DB driver: better-sqlite3 (default) or libsql (sqld/server). */
  client?: import('./config.js').DbClientKind;
  /** libsql server URL (libsql://, http(s)://, ws(s)://, file:). */
  url?: string;
}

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
  progress: new KnexEpisodeProgressRepository(db),
  releases: new KnexReleaseRepository(db),
  queue: new KnexQueueRepository(db),
  settings: new KnexSettingsRepository(db),
  descriptions: new KnexDescriptionRepository(db),
  readStoredScoreProfile: async (seriesId: number): Promise<SeriesScoreProfile | null> =>
    readStoredScoreProfile(db, seriesId),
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
  const dbClient = options.client ?? resolveDbClient();
  const url = options.url ?? resolveDatabaseUrl();
  if (
    dbClient !== 'libsql' ||
    (!url && !isInMemoryDatabase(dbPath) && !dbPath.startsWith('file:'))
  ) {
    if (options.ensureDirectory !== false) ensureDatabaseDirectory(dbPath);
  } else if (options.ensureDirectory !== false && !url) {
    ensureDatabaseDirectory(dbPath);
  }
  const db = createKnexClient(dbPath, { client: dbClient, url });
  if (options.migrate === true) await runMigrations(db);
  return createDatabaseContext(db);
};

export { createKnexClient, DEFAULT_BUSY_TIMEOUT_MS, DEFAULT_FILE_POOL_MAX } from './client.js';
export type { KnexClientOptions } from './client.js';
export {
  DEFAULT_DB_PATH,
  ensureDatabaseDirectory,
  resolveDatabasePath,
  resolveDbClient,
  resolveDatabaseUrl,
} from './config.js';
export type { DbClientKind } from './config.js';
export { DuplicateAnilistIdError, InvalidQueueStateError } from './errors.js';
export { migrations, createMigrationSource } from './migrations/index.js';
export type { MigrationModule, NamedMigration } from './migrations/index.js';
export { KnexDescriptionRepository } from './repositories/description.repository.js';
export { KnexEpisodeRepository } from './repositories/episode.repository.js';
export { KnexEpisodeProgressRepository } from './repositories/progress.repository.js';
export { KnexQueueRepository } from './repositories/queue.repository.js';
export { KnexReleaseRepository } from './repositories/release.repository.js';
export { KnexSeriesRepository } from './repositories/series.repository.js';
export { KnexSettingsRepository } from './repositories/settings.repository.js';
export type {
  CachedDescription,
  DescriptionCacheRepository,
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  Repositories,
  SeriesRepository,
  SettingsRepository,
} from './ports.js';
export type * from './types.js';
