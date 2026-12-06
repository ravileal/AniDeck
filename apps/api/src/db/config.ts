import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

/** Default from docs/contracts.md §Runtime configuration. */
export const DEFAULT_DB_PATH = './data/anime-tracker.db';

export type DbClientKind = 'better-sqlite3' | 'libsql';

export const resolveDbClient = (explicit?: string): DbClientKind => {
  const raw = (explicit ?? process.env.DB_CLIENT ?? 'better-sqlite3').trim().toLowerCase();
  return raw === 'libsql' ? 'libsql' : 'better-sqlite3';
};

/**
 * `DB_PATH` wins over the default. Paths stay relative to the process cwd (the api runs from
 * `apps/api`), which is what the compose files and the runbook assume.
 * For libsql server mode, `DB_URL` (or an explicit url) is used instead.
 */
export const resolveDatabasePath = (explicitPath?: string): string =>
  explicitPath ?? process.env.DB_PATH ?? DEFAULT_DB_PATH;

export const resolveDatabaseUrl = (explicitUrl?: string): string | undefined => {
  const raw = explicitUrl ?? process.env.DB_URL;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
};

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

/**
 * Remaining fraction of the file below which an episode counts as watched (T37 F5,
 * `/tmp/t37-f5-contract.md` §Progresso de episódio): the last 15% is credits and a preview, so
 * stopping there means the episode is done — `watched = duration > 0 && (1 - position/duration)
 * <= ratio`.
 */
export const DEFAULT_WATCHED_REMAINING_RATIO = 0.15;

/**
 * The threshold, read from `WATCHED_REMAINING_RATIO` at call time.
 *
 * The contract puts the number in this file (env with a default) instead of the typed `AppConfig`,
 * because it is a storage-adjacent judging rule — the same family as the DB path these functions
 * already own. Garbage (an unparseable value, a negative one, anything above `1`) falls back to the
 * default instead of throwing: a typo must not keep the whole api from booting, and the derivation
 * stays the documented one. Values are clamped into `[0, 1]` when readable, so an operator can say
 * `0` (never watched) or `1` (anything watched) on purpose.
 */
export const resolveWatchedRemainingRatio = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): number => {
  const raw = env.WATCHED_REMAINING_RATIO;
  if (raw === undefined || raw.trim() === '') return DEFAULT_WATCHED_REMAINING_RATIO;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_WATCHED_REMAINING_RATIO;
  }
  return parsed;
};
