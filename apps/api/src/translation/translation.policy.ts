import type { TranslationJob, TranslationJobStatus } from '../db/types.js';

/**
 * Pure job policy of the translation control plane (Task 2). No I/O, no clock: callers pass
 * `nowMs` and persist the returned transition through `TranslationJobsRepository`.
 */

export type TranslatorOutcomeStatus = 'ok' | 'skipped' | 'deferred' | 'failure';

export interface TranslatorOutcome {
  status: TranslatorOutcomeStatus;
  reason?: string | null;
  seconds?: number | null;
  tvdbId?: number | null;
}

export interface JobTransition {
  status: TranslationJobStatus;
  reason: string | null;
  attempts: number;
  deferCount: number;
  nextAttemptAt: string;
  terminal: boolean;
}

export const SPACE_BACKOFF_MS: readonly number[] = [900_000, 3_600_000, 21_600_000, 43_200_000];
export const RETRY_BACKOFF_MS: readonly number[] = [60_000, 600_000];
export const MAX_ATTEMPTS = 3;
export const TERMINAL_SKIP_REASONS = [
  'has_pt',
  'no_translatable_subtitle',
  'original_replaced',
] as const;

/** `size:mtime_ns` of a library file; `mtimeMs` carries the sub-millisecond fraction. */
export const fingerprintOf = (stat: { size: number; mtimeMs: number }): string =>
  `${stat.size}:${Math.trunc(stat.mtimeMs * 1_000_000)}`;

const isoAt = (nowMs: number, delayMs = 0): string => new Date(nowMs + delayMs).toISOString();

const reasonOrNull = (reason: string | null | undefined): string | null =>
  reason === null || reason === undefined || reason.trim() === '' ? null : reason;

const backoffAt = (ladder: readonly number[], index: number): number => {
  const clamped = Math.min(Math.max(index, 0), ladder.length - 1);
  return ladder[clamped] ?? ladder[ladder.length - 1] ?? 0;
};

export const nextAfterOutcome = (
  job: { attempts: number; deferCount: number },
  outcome: TranslatorOutcome,
  nowMs: number,
): JobTransition => {
  const reason = reasonOrNull(outcome.reason);

  if (outcome.status === 'ok') {
    return {
      status: 'done',
      reason,
      attempts: job.attempts,
      deferCount: job.deferCount,
      nextAttemptAt: isoAt(nowMs),
      terminal: true,
    };
  }

  if (outcome.status === 'skipped') {
    return {
      status: 'skipped',
      reason,
      attempts: job.attempts,
      deferCount: job.deferCount,
      nextAttemptAt: isoAt(nowMs),
      terminal: true,
    };
  }

  if (outcome.status === 'deferred' && reason === 'no_space') {
    // The index is the zero-based deferral number: 15m, 1h, 6h, then 12h forever.
    const delayMs = backoffAt(SPACE_BACKOFF_MS, job.deferCount);
    return {
      status: 'deferred',
      reason: 'no_space',
      attempts: job.attempts,
      deferCount: job.deferCount + 1,
      nextAttemptAt: isoAt(nowMs, delayMs),
      terminal: false,
    };
  }

  // `failure` or a `deferred` with any other reason is a transient failure.
  const attempts = job.attempts + 1;
  if (attempts < MAX_ATTEMPTS) {
    const delayMs = backoffAt(RETRY_BACKOFF_MS, attempts - 1);
    return {
      status: 'deferred',
      reason: 'retry_wait',
      attempts,
      deferCount: job.deferCount,
      nextAttemptAt: isoAt(nowMs, delayMs),
      terminal: false,
    };
  }

  return {
    status: 'failed',
    reason,
    attempts,
    deferCount: job.deferCount,
    nextAttemptAt: isoAt(nowMs),
    terminal: true,
  };
};

export const shouldAcceptPlaybackRequest = (
  job: TranslationJob | null,
  fingerprint: string,
): 'enqueue' | 'prioritize' | 'ignore' => {
  if (job === null || job.fingerprint !== fingerprint) return 'enqueue';
  switch (job.status) {
    case 'queued':
    case 'running':
    case 'deferred':
    case 'failed':
      return 'prioritize';
    case 'done':
    case 'skipped':
      return 'ignore';
  }
};
