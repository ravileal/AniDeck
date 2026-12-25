import type {
  ClaimedTranslationJob,
  EnqueueTranslationJob,
  TranslationJob,
  TranslationJobResult,
} from './types.js';

/**
 * Persistence port of the translation control plane (Task 1).
 *
 * `enqueue` is the single writer of job transitions: a terminal job with the same fingerprint is
 * ignored, a changed fingerprint resets it, and a failed job requeues with attempts reset.
 * `claimDue` acquires the `translator` lease and claims one due batch job in the same transaction;
 * `complete` accepts only the token of the running job and releases the lease.
 */
export interface TranslationJobsRepository {
  enqueue(input: EnqueueTranslationJob): Promise<{
    job: TranslationJob;
    created: boolean;
    reset: boolean;
  }>;
  requestAgain(path: string, fingerprint: string, at: string): Promise<TranslationJob | null>;
  claimDue(owner: string, now: string, leaseTtlMs: number): Promise<ClaimedTranslationJob | null>;
  renewLease(name: string, owner: string, expiresAt: string): Promise<boolean>;
  releaseLease(name: string, owner: string): Promise<void>;
  complete(
    jobId: string,
    leaseToken: string,
    update: TranslationJobResult,
  ): Promise<TranslationJob | null>;
  recoverExpired(
    now: string,
    decide: (job: TranslationJob) => TranslationJobResult,
  ): Promise<TranslationJob[]>;
  findById(id: string): Promise<TranslationJob | null>;
  findByPath(path: string): Promise<TranslationJob | null>;
  nextDueAt(): Promise<string | null>;
}
