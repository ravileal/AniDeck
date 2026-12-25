import type { ConfigEnv } from './env.js';
import { readInteger, readText } from './env.js';

/** Spec 59: durable `download.queued` retry/backoff defaults (ms unless noted). */
export const OUTBOX_DEFAULTS = Object.freeze({
  outboxRetryBaseMs: 5_000,
  outboxRetryMaxMs: 3_600_000,
  outboxMaxAttempts: 20,
});

/** Task 4: translator control-plane defaults; the token is empty (callbacks rejected). */
export const TRANSLATION_DEFAULTS = Object.freeze({
  translationJobToken: '',
  translationLeaseTtlMs: 300_000,
  translationHeartbeatMs: 60_000,
  translationEphemeralName: 'translator',
});

/** Spec 59: validated outbox retry/backoff knobs; invalid values fail the boot by variable name. */
export const readOutboxSection = (env: ConfigEnv, problems: string[]) => ({
  outboxRetryBaseMs: readInteger(env, problems, {
    key: 'OUTBOX_RETRY_BASE_MS',
    fallback: OUTBOX_DEFAULTS.outboxRetryBaseMs,
    min: 1,
    max: 86_400_000,
  }),
  outboxRetryMaxMs: readInteger(env, problems, {
    key: 'OUTBOX_RETRY_MAX_MS',
    fallback: OUTBOX_DEFAULTS.outboxRetryMaxMs,
    min: 1,
    max: 86_400_000,
  }),
  outboxMaxAttempts: readInteger(env, problems, {
    key: 'OUTBOX_MAX_ATTEMPTS',
    fallback: OUTBOX_DEFAULTS.outboxMaxAttempts,
    min: 1,
    max: 1_000,
  }),
});

/** Task 4: translator control-plane knobs; the shared token is never logged or exposed. */
export const readTranslationSection = (env: ConfigEnv, problems: string[]) => ({
  translationJobToken: readText(
    env,
    'TRANSLATION_JOB_TOKEN',
    TRANSLATION_DEFAULTS.translationJobToken,
  ),
  translationLeaseTtlMs: readInteger(env, problems, {
    key: 'TRANSLATION_LEASE_TTL_MS',
    fallback: TRANSLATION_DEFAULTS.translationLeaseTtlMs,
    min: 1_000,
    max: 86_400_000,
  }),
  translationHeartbeatMs: readInteger(env, problems, {
    key: 'TRANSLATION_HEARTBEAT_MS',
    fallback: TRANSLATION_DEFAULTS.translationHeartbeatMs,
    min: 1_000,
    max: 86_400_000,
  }),
  translationEphemeralName: readText(
    env,
    'TRANSLATION_EPHEMERAL_NAME',
    TRANSLATION_DEFAULTS.translationEphemeralName,
  ),
});
