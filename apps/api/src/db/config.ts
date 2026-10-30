import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

/** Default from docs/contracts.md §Runtime configuration. */
export const DEFAULT_DB_PATH = './data/anime-tracker.db';

/**
 * `DB_PATH` wins over the default. Paths stay relative to the process cwd (the api runs from
 * `apps/api`), which is what the compose files and the runbook assume.
 */
export const resolveDatabasePath = (explicitPath?: string): string =>
  explicitPath ?? process.env.DB_PATH ?? DEFAULT_DB_PATH;

export const isInMemoryDatabase = (dbPath: string): boolean =>
  dbPath === ':memory:' || dbPath.startsWith('file::memory:');

/** Creates the parent directory for a file database (task T1.1 requirement); memory DBs are a no-op. */
export const ensureDatabaseDirectory = (dbPath: string): string | null => {
  if (isInMemoryDatabase(dbPath)) return null;
  const absolute = isAbsolute(dbPath) ? dbPath : resolve(dbPath);
  const directory = dirname(absolute);
  if (directory === '' || directory === '.') return directory;
  mkdirSync(directory, { recursive: true });
  return directory;
};
