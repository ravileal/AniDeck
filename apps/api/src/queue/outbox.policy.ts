import type { PublishResult } from '@ravileal/anideck-event-hub';

/** Named causes written to the outbox/queue row (spec 59). */
export const HUB_REJECTED = 'hub_rejected';
export const MAX_ATTEMPTS_EXHAUSTED = 'max_attempts_exhausted';

export type OutboxVerdict =
  | { readonly kind: 'delivered'; readonly eventId: number; readonly status: number }
  | { readonly kind: 'retryable'; readonly status: number }
  | { readonly kind: 'permanent'; readonly status: number };

const ACCEPTED_STATUSES = new Set([200, 202]);

const isNumericEventId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

/**
 * 200/202 with a numeric event id is an acknowledgement (fresh or duplicate); any other 4xx —
 * except timeout 408 and rate-limit 429 — is a contract refusal that must fail directly.
 */
export const classifyOutboxResult = (result: PublishResult): OutboxVerdict => {
  if (ACCEPTED_STATUSES.has(result.status) && isNumericEventId(result.eventId)) {
    return { kind: 'delivered', eventId: result.eventId, status: result.status };
  }
  if (isPermanentStatus(result.status)) return { kind: 'permanent', status: result.status };
  return { kind: 'retryable', status: result.status };
};

const isPermanentStatus = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

/** Exponential backoff for the next attempt number (1-based failures), capped by config. */
export const outboxBackoffMs = (attempts: number, baseMs: number, maxMs: number): number => {
  const exponent = Math.max(0, Math.min(attempts - 1, 30));
  return Math.min(maxMs, baseMs * 2 ** exponent);
};
