import { isTranslationJobStatus } from '../types.js';
import type {
  EnqueueTranslationJob,
  TranslationJob,
  TranslationJobResult,
  TranslationJobStatus,
} from '../types.js';

/** Row shape of `translation_jobs`; the interface keys match the migration columns 1:1. */
export interface TranslationJobRow {
  id: string;
  path: string;
  fingerprint: string;
  status: string;
  reason: string | null;
  attempts: number;
  defer_count: number;
  priority: number;
  next_attempt_at: string;
  lease_token: string | null;
  lease_expires_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export type TranslationJobFields = Partial<TranslationJobRow>;

export const isTerminalTranslationStatus = (status: TranslationJobStatus): boolean =>
  status === 'done' || status === 'skipped';

export const mapTranslationJob = (row: TranslationJobRow): TranslationJob => {
  if (!isTranslationJobStatus(row.status)) {
    throw new Error(`invalid translation_jobs status: ${row.status}`);
  }
  return {
    id: row.id,
    path: row.path,
    fingerprint: row.fingerprint,
    status: row.status,
    reason: row.reason,
    attempts: row.attempts,
    deferCount: row.defer_count,
    priority: row.priority,
    nextAttemptAt: row.next_attempt_at,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

export const newTranslationJobRow = (input: EnqueueTranslationJob): TranslationJobRow => ({
  id: input.id,
  path: input.path,
  fingerprint: input.fingerprint,
  status: 'queued',
  reason: null,
  attempts: 0,
  defer_count: 0,
  priority: 0,
  next_attempt_at: input.at,
  lease_token: null,
  lease_expires_at: null,
  last_error: null,
  created_at: input.at,
  updated_at: input.at,
});

export const resetTranslationJobFields = (
  fingerprint: string,
  at: string,
): TranslationJobFields => ({
  fingerprint,
  status: 'queued',
  reason: null,
  attempts: 0,
  defer_count: 0,
  priority: 0,
  next_attempt_at: at,
  lease_token: null,
  lease_expires_at: null,
  last_error: null,
  updated_at: at,
});

/** Same-fingerprint update; `null` means the terminal row ignores the duplicate. */
export const sameFingerprintFields = (
  row: TranslationJobRow,
  at: string,
): TranslationJobFields | null => {
  if (row.status === 'done' || row.status === 'skipped') return null;
  if (row.status === 'failed') {
    return {
      status: 'queued',
      reason: null,
      attempts: 0,
      priority: row.priority + 1,
      next_attempt_at: at,
      lease_token: null,
      lease_expires_at: null,
      last_error: null,
      updated_at: at,
    };
  }
  return { priority: row.priority + 1, updated_at: at };
};

/** Fields written when a running job leaves `running` (complete or expired-lease recovery). */
export const translationResultFields = (
  row: TranslationJobRow,
  update: TranslationJobResult,
  updatedAt: string,
): TranslationJobFields => ({
  status: update.status,
  reason: update.reason,
  attempts: update.attempts ?? row.attempts,
  defer_count: update.deferCount ?? row.defer_count,
  next_attempt_at: update.nextAttemptAt ?? row.next_attempt_at,
  last_error: update.lastError !== undefined ? update.lastError : row.last_error,
  lease_token: null,
  lease_expires_at: null,
  updated_at: updatedAt,
});
