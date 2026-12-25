/**
 * Translation control plane types (Task 1). One row per library path in `translation_jobs`, plus
 * the `translator` lease row that serializes batch work across API replicas.
 */
export const TRANSLATION_JOB_STATUSES = [
  'queued',
  'running',
  'done',
  'skipped',
  'deferred',
  'failed',
] as const;

export type TranslationJobStatus = (typeof TRANSLATION_JOB_STATUSES)[number];

export const isTranslationJobStatus = (value: unknown): value is TranslationJobStatus =>
  typeof value === 'string' && (TRANSLATION_JOB_STATUSES as readonly string[]).includes(value);

/** The persisted job as the repository answers it (never a raw row). */
export interface TranslationJob {
  id: string;
  path: string;
  /** `size:mtime_ns` of the library file when the job was requested. */
  fingerprint: string;
  status: TranslationJobStatus;
  reason: string | null;
  attempts: number;
  deferCount: number;
  priority: number;
  nextAttemptAt: string;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One row of `translation_lease`; the batch semaphore is always named `translator`. */
export interface TranslationLease {
  name: string;
  owner: string;
  expiresAt: string;
}

/** The fields a completion/recovery writes on a running job; omitted fields keep their value. */
export interface TranslationJobResult {
  status: TranslationJobStatus;
  reason: string | null;
  attempts?: number;
  deferCount?: number;
  nextAttemptAt?: string;
  lastError?: string | null;
}

export interface EnqueueTranslationJob {
  id: string;
  path: string;
  fingerprint: string;
  at: string;
}

export interface ClaimedTranslationJob {
  job: TranslationJob;
  leaseToken: string;
}
