import { createHash, timingSafeEqual } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { TranslatorOutcomeStatus } from './translation.policy.js';

export interface TranslationJobCallback {
  job_id: string;
  lease_token: string;
  status: TranslatorOutcomeStatus;
  reason?: string | null;
  seconds?: number | null;
  tvdb_id?: number | null;
}

const OUTCOME_STATUSES = ['ok', 'skipped', 'deferred', 'failure'] as const;

const invalid = (): BadRequestException => new BadRequestException({ error: 'invalid_body' });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requiredString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const outcomeStatus = (value: unknown): TranslatorOutcomeStatus | null =>
  typeof value === 'string' && (OUTCOME_STATUSES as readonly string[]).includes(value)
    ? (value as TranslatorOutcomeStatus)
    : null;

const parseReason = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid();
  return value;
};

const parseSeconds = (value: unknown): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw invalid();
  return value;
};

const parseTvdbId = (value: unknown): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw invalid();
  return value;
};

/** Validates the callback body, throwing 400 `invalid_body` for any malformed field. */
export const parseTranslationCallback = (body: unknown): TranslationJobCallback => {
  if (!isRecord(body)) throw invalid();
  const jobId = requiredString(body['job_id']);
  const leaseToken = requiredString(body['lease_token']);
  const status = outcomeStatus(body['status']);
  if (jobId === null || leaseToken === null || status === null) throw invalid();
  const reason = parseReason(body['reason']);
  const seconds = parseSeconds(body['seconds']);
  const tvdbId = parseTvdbId(body['tvdb_id']);
  return {
    job_id: jobId,
    lease_token: leaseToken,
    status,
    reason,
    ...(seconds === undefined ? {} : { seconds }),
    ...(tvdbId === undefined ? {} : { tvdb_id: tvdbId }),
  };
};

const hash = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Timing-safe comparison of `X-Translation-Token`; an empty configured token rejects all. */
export const isAuthorizedTranslationToken = (configured: string, provided: unknown): boolean => {
  if (configured === '' || typeof provided !== 'string' || provided === '') return false;
  return timingSafeEqual(hash(configured), hash(provided));
};
