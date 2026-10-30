import { InvalidQueueStateError } from './errors.js';
import { isQueueState, isReleaseVerdict } from './types.js';
import type { ParsedReleaseData, QueueState, ReleaseVerdict } from './types.js';

/**
 * SQLite has no JSON/date types, so JSON and timestamps are stored as TEXT and encoded/decoded
 * here. That keeps the repository layer portable: no SQLite-only JSON operators, parsing in TS
 * (task T1.1 requirement).
 */

export const nowIso = (): string => new Date().toISOString();

export const toJsonText = (value: unknown): string => JSON.stringify(value ?? null);

export const toStringArrayJson = (values: readonly string[] | undefined): string =>
  JSON.stringify(values ?? []);

export const toObjectJson = (value: ParsedReleaseData | undefined): string =>
  JSON.stringify(value ?? {});

export const parseStringArray = (raw: unknown): string[] => {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
};

export const parseObject = (raw: unknown): ParsedReleaseData => {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as ParsedReleaseData)
      : {};
  } catch {
    return {};
  }
};

export const parseNumberArray = (raw: unknown): number[] => {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter((item): item is number => typeof item === 'number')
      : [];
  } catch {
    return [];
  }
};

/** Reads back a persisted state; a corrupted row throws instead of being silently coerced. */
export const parseQueueState = (raw: unknown): QueueState => {
  if (!isQueueState(raw)) throw new InvalidQueueStateError(raw);
  return raw;
};

export const parseNullableQueueState = (raw: unknown): QueueState | null =>
  raw === null || raw === undefined ? null : parseQueueState(raw);

export const parseVerdict = (raw: unknown): ReleaseVerdict => {
  if (!isReleaseVerdict(raw)) return 'unsure';
  return raw;
};

export const toBooleanFlag = (value: boolean | undefined, fallback: boolean): number =>
  (value ?? fallback) ? 1 : 0;

export const fromBooleanFlag = (value: number | null | undefined): boolean => value === 1;

/**
 * knex's better-sqlite3 driver answers an insert with the rowid (or an array of them). The value
 * is untyped at the knex boundary, so narrow it explicitly instead of casting to `any`.
 */
export const extractInsertedId = (result: unknown): number => {
  if (Array.isArray(result)) {
    const [first] = result as unknown[];
    if (typeof first === 'number' || typeof first === 'bigint' || typeof first === 'string') {
      return Number(first);
    }
  }
  if (typeof result === 'number' || typeof result === 'bigint') return Number(result);
  throw new Error('insert did not return a row id');
};

/** `count({ total: '*' })` comes back untyped (`[{ total: '3' }]` on better-sqlite3). */
export const readCount = (result: unknown): number => {
  const [row] = Array.isArray(result) ? (result as unknown[]) : [];
  if (typeof row !== 'object' || row === null) return 0;
  const total = (row as { total?: unknown }).total;
  const value = Number(total ?? 0);
  return Number.isFinite(value) ? value : 0;
};

/** SQLite reports unique violations as `SQLITE_CONSTRAINT_UNIQUE` (message varies by version). */
export const isUniqueViolation = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && /UNIQUE constraint failed/i.test(message);
};
