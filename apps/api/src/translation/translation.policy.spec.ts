import { describe, expect, it } from 'vitest';
import type { TranslationJob, TranslationJobStatus } from '../db/types.js';
import {
  MAX_ATTEMPTS,
  RETRY_BACKOFF_MS,
  SPACE_BACKOFF_MS,
  TERMINAL_SKIP_REASONS,
  fingerprintOf,
  nextAfterOutcome,
  shouldAcceptPlaybackRequest,
} from './translation.policy.js';

/**
 * Task 2 of the translation control plane: the pure job policy. State coverage: every outcome
 * status, every terminal skip reason, both backoff ladders (including the 12 h cap) and every
 * `TranslationJobStatus` in `shouldAcceptPlaybackRequest`, with positive and negative assertions.
 */

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const at = (iso: string): string => `2026-12-25T${iso}.000Z`;

const jobWith = (status: TranslationJobStatus, fingerprint = '10:100'): TranslationJob => ({
  id: 'job-1',
  path: '/animes/Show/ep01.mkv',
  fingerprint,
  status,
  reason: null,
  attempts: 0,
  deferCount: 0,
  priority: 0,
  nextAttemptAt: '2026-12-25T10:00:00.000Z',
  leaseToken: null,
  leaseExpiresAt: null,
  lastError: null,
  createdAt: '2026-12-25T10:00:00.000Z',
  updatedAt: '2026-12-25T10:00:00.000Z',
});

describe('policy constants', () => {
  it('pins the backoff ladders, attempt ceiling and terminal skip reasons', () => {
    expect(SPACE_BACKOFF_MS).toEqual([900_000, 3_600_000, 21_600_000, 43_200_000]);
    expect(RETRY_BACKOFF_MS).toEqual([60_000, 600_000]);
    expect(MAX_ATTEMPTS).toBe(3);
    expect(TERMINAL_SKIP_REASONS).toEqual([
      'has_pt',
      'no_translatable_subtitle',
      'original_replaced',
    ]);
  });
});

describe('fingerprintOf', () => {
  it('formats size and mtime in nanoseconds', () => {
    expect(fingerprintOf({ size: 1234, mtimeMs: 1_700_000_000_000 })).toBe(
      '1234:1700000000000000000',
    );
    expect(fingerprintOf({ size: 0, mtimeMs: 0 })).toBe('0:0');
  });

  it('truncates the sub-nanosecond fraction instead of rounding it', () => {
    expect(fingerprintOf({ size: 42, mtimeMs: 1.9999999 })).toBe('42:1999999');
    expect(fingerprintOf({ size: 42, mtimeMs: 1.0000019 })).toBe('42:1000001');
  });
});

describe('nextAfterOutcome', () => {
  it('keeps no_space out of attempts and uses 15m -> 1h -> 6h -> 12h', () => {
    const first = nextAfterOutcome(
      { attempts: 0, deferCount: 0 },
      { status: 'deferred', reason: 'no_space' },
      NOW,
    );
    expect(first).toEqual({
      status: 'deferred',
      reason: 'no_space',
      attempts: 0,
      deferCount: 1,
      nextAttemptAt: at('12:15:00'),
      terminal: false,
    });

    const second = nextAfterOutcome(
      { attempts: 2, deferCount: 1 },
      { status: 'deferred', reason: 'no_space' },
      NOW,
    );
    expect(second).toMatchObject({
      status: 'deferred',
      reason: 'no_space',
      attempts: 2,
      deferCount: 2,
      nextAttemptAt: at('13:00:00'),
      terminal: false,
    });

    const third = nextAfterOutcome(
      { attempts: 0, deferCount: 2 },
      { status: 'deferred', reason: 'no_space' },
      NOW,
    );
    expect(third).toMatchObject({ deferCount: 3, nextAttemptAt: at('18:00:00') });

    const fourth = nextAfterOutcome(
      { attempts: 0, deferCount: 3 },
      { status: 'deferred', reason: 'no_space' },
      NOW,
    );
    expect(fourth).toMatchObject({
      status: 'deferred',
      reason: 'no_space',
      attempts: 0,
      deferCount: 4,
      nextAttemptAt: '2026-12-26T00:00:00.000Z',
      terminal: false,
    });

    const capped = nextAfterOutcome(
      { attempts: 1, deferCount: 9 },
      { status: 'deferred', reason: 'no_space' },
      NOW,
    );
    expect(capped).toMatchObject({
      status: 'deferred',
      reason: 'no_space',
      attempts: 1,
      deferCount: 10,
      nextAttemptAt: '2026-12-26T00:00:00.000Z',
      terminal: false,
    });
    expect(capped.status).not.toBe('failed');
  });

  it('retries transient failures with 1m and 10m, then fails on the third', () => {
    const first = nextAfterOutcome(
      { attempts: 0, deferCount: 2 },
      { status: 'failure', reason: 'qa_systemic' },
      NOW,
    );
    expect(first).toEqual({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      deferCount: 2,
      nextAttemptAt: at('12:01:00'),
      terminal: false,
    });
    expect(first.reason).not.toBe('qa_systemic');

    const second = nextAfterOutcome(
      { attempts: 1, deferCount: 0 },
      { status: 'failure', reason: 'timeout' },
      NOW,
    );
    expect(second).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 2,
      nextAttemptAt: at('12:10:00'),
      terminal: false,
    });

    const third = nextAfterOutcome(
      { attempts: 2, deferCount: 4 },
      { status: 'failure', reason: 'mux_failed' },
      NOW,
    );
    expect(third).toEqual({
      status: 'failed',
      reason: 'mux_failed',
      attempts: 3,
      deferCount: 4,
      nextAttemptAt: at('12:00:00'),
      terminal: true,
    });

    const exhausted = nextAfterOutcome(
      { attempts: 5, deferCount: 0 },
      { status: 'failure', reason: 'unexpected' },
      NOW,
    );
    expect(exhausted).toMatchObject({
      status: 'failed',
      reason: 'unexpected',
      attempts: 6,
      terminal: true,
    });
  });

  it('treats deferred with any other reason as a transient failure', () => {
    const retry = nextAfterOutcome(
      { attempts: 0, deferCount: 1 },
      { status: 'deferred', reason: 'timeout' },
      NOW,
    );
    expect(retry).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      deferCount: 1,
      nextAttemptAt: at('12:01:00'),
      terminal: false,
    });

    const failed = nextAfterOutcome(
      { attempts: 2, deferCount: 1 },
      { status: 'deferred', reason: 'unexpected' },
      NOW,
    );
    expect(failed).toMatchObject({
      status: 'failed',
      reason: 'unexpected',
      attempts: 3,
      deferCount: 1,
      terminal: true,
    });
  });

  it('maps ok to done and normalizes an empty reason to null', () => {
    expect(
      nextAfterOutcome(
        { attempts: 1, deferCount: 2 },
        { status: 'ok', reason: 'fallback_lines=1/10' },
        NOW,
      ),
    ).toEqual({
      status: 'done',
      reason: 'fallback_lines=1/10',
      attempts: 1,
      deferCount: 2,
      nextAttemptAt: at('12:00:00'),
      terminal: true,
    });

    for (const reason of [undefined, null, '', '   ']) {
      expect(
        nextAfterOutcome({ attempts: 0, deferCount: 0 }, { status: 'ok', reason }, NOW),
      ).toMatchObject({ status: 'done', reason: null, terminal: true });
    }
  });

  it('maps skipped to a terminal state preserving every skip reason', () => {
    for (const reason of TERMINAL_SKIP_REASONS) {
      const transition = nextAfterOutcome(
        { attempts: 1, deferCount: 2 },
        { status: 'skipped', reason },
        NOW,
      );
      expect(transition).toEqual({
        status: 'skipped',
        reason,
        attempts: 1,
        deferCount: 2,
        nextAttemptAt: at('12:00:00'),
        terminal: true,
      });
      expect(transition.status).not.toBe('deferred');
    }
  });
});

describe('shouldAcceptPlaybackRequest', () => {
  it('enqueues when there is no job', () => {
    expect(shouldAcceptPlaybackRequest(null, '10:100')).toBe('enqueue');
  });

  it('prioritizes a same-fingerprint job that is active or failed', () => {
    for (const status of ['queued', 'running', 'deferred', 'failed'] as const) {
      expect(shouldAcceptPlaybackRequest(jobWith(status), '10:100')).toBe('prioritize');
    }
  });

  it('ignores a same-fingerprint job that already reached done or skipped', () => {
    expect(shouldAcceptPlaybackRequest(jobWith('done'), '10:100')).toBe('ignore');
    expect(shouldAcceptPlaybackRequest(jobWith('skipped'), '10:100')).toBe('ignore');
  });

  it('enqueues (reset) when the fingerprint changed in every status', () => {
    for (const status of ['queued', 'running', 'done', 'skipped', 'deferred', 'failed'] as const) {
      expect(shouldAcceptPlaybackRequest(jobWith(status, '10:100'), '20:200')).toBe('enqueue');
    }
  });
});
