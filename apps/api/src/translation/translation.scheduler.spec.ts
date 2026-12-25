import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppTopic, EventPublisherPort, PublishOptions } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import { KnexTranslationJobsRepository } from '../db/repositories/translation-jobs.repository.js';
import type { TranslationJob } from '../db/types.js';
import { createTempDatabase } from '../../test/db/helpers.js';
import type { TempDatabase } from '../../test/db/helpers.js';
import { SYSTEM_TRANSLATION_CLOCK, TranslationScheduler } from './translation.scheduler.js';
import type {
  SubtitleStatusRecorder,
  TranslationClock,
  TranslationSchedulerDeps,
} from './translation.scheduler.js';
import type { TranslatorExecutorPort } from './translator-executor.client.js';
import { TranslatorUnavailableError } from './translator-executor.client.js';
import { MAX_CONSECUTIVE_UNHEALTHY_BEATS } from './translation.heartbeat.js';

/**
 * Task 4: scheduler lease/backoff/heartbeat/callback against a real temporary repository and a
 * deterministic clock. Every case measures the row before/during/after and asserts both the state
 * that must exist and the state that must not exist.
 */

const PATH = '/animes/Show/Show - S01E01.mkv';
const FINGERPRINT = '1234:1700000000000000000';
const AT = '2026-12-25T10:00:00.000Z';
const AT_MS = Date.parse(AT);
const SECRET = 'shared-callback-secret';

const iso = (ms: number): string => new Date(ms).toISOString();

class ManualClock implements TranslationClock {
  private current = AT_MS;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.current + Math.max(0, delayMs), callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  advance(ms: number): void {
    this.current += ms;
  }

  pending(): { id: number; at: number; delay: number }[] {
    return [...this.timers.entries()]
      .map(([id, timer]) => ({ id, at: timer.at, delay: timer.at - this.current }))
      .sort((left, right) => left.at - right.at);
  }

  fire(handle: unknown): void {
    const id = handle as number;
    const timer = this.timers.get(id);
    if (timer === undefined) throw new Error(`no timer ${String(handle)}`);
    this.timers.delete(id);
    timer.callback();
  }

  fireNext(): void {
    const next = this.pending()[0];
    if (next === undefined) throw new Error('no pending timer');
    this.fire(next.id);
  }
}

interface PublishedEvent {
  topic: AppTopic;
  payload: Record<string, unknown>;
  options: PublishOptions;
}

let temp: TempDatabase;
let repo: KnexTranslationJobsRepository;
const schedulers: TranslationScheduler[] = [];

beforeEach(async () => {
  temp = await createTempDatabase();
  repo = new KnexTranslationJobsRepository(temp.context.knex);
});

afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) scheduler.onModuleDestroy();
  await temp.cleanup();
});

const config = {
  hubUrl: 'http://hub:8095',
  translatorUrl: 'http://translator:8080',
  translationJobToken: SECRET,
  translationLeaseTtlMs: 300_000,
  translationHeartbeatMs: 60_000,
  translationEphemeralName: 'translator',
} as unknown as AppConfig;

const leaseRows = async (): Promise<{ name: string; owner: string; expires_at: string }[]> =>
  temp.context.knex('translation_lease').select('name', 'owner', 'expires_at').orderBy('name');

const enqueue = async (id = 'job-1', at = AT): Promise<TranslationJob> => {
  const { job } = await repo.enqueue({ id, path: PATH, fingerprint: FINGERPRINT, at });
  return job;
};

const captureWarnLogs = (): { logs: string[]; restore: () => void } => {
  const logs: string[] = [];
  const capture = (...args: unknown[]): void => {
    logs.push(args.map(String).join(' '));
  };
  const spy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(capture);
  return { logs, restore: () => spy.mockRestore() };
};

interface HarnessOptions {
  executor?: Partial<TranslatorExecutorPort>;
  clock?: ManualClock;
  publisher?: EventPublisherPort;
  config?: AppConfig;
}

const harness = (
  options: HarnessOptions = {},
): {
  scheduler: TranslationScheduler;
  clock: ManualClock;
  wake: ReturnType<typeof vi.fn>;
  submit: ReturnType<typeof vi.fn>;
  health: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
  published: PublishedEvent[];
  record: ReturnType<typeof vi.fn>;
} => {
  const clock = options.clock ?? new ManualClock();
  const published: PublishedEvent[] = [];
  const wake = vi.fn(options.executor?.wake ?? (async () => 'woken' as const));
  const submit = vi.fn(options.executor?.submit ?? (async () => 'accepted' as const));
  const health = vi.fn(options.executor?.health ?? (async () => true));
  const cues = vi.fn(async () => ({ status: 200, body: {} }));
  const executor = { wake, submit, health, cues } as unknown as TranslatorExecutorPort;
  const publish = vi.fn(
    async (topic: AppTopic, payload: Record<string, unknown>, opts: PublishOptions) => {
      published.push({ topic, payload, options: opts });
      return { eventId: published.length, status: 202 };
    },
  );
  const publisher = { publish } as unknown as EventPublisherPort;
  const record = vi.fn(async () => ({ ok: true, recorded: true }));
  const recorder = { recordSubtitleStatus: record } as unknown as SubtitleStatusRecorder;
  const deps: TranslationSchedulerDeps = {
    config: options.config ?? config,
    jobs: repo,
    executor,
    publisher,
    queueEvents: recorder,
    clock,
    owner: 'owner-test',
  };
  const scheduler = new TranslationScheduler(deps);
  schedulers.push(scheduler);
  return { scheduler, clock, wake, submit, health, publish, published, record };
};

const expectRedactedLogs = (logs: string[], jobId: string): void => {
  expect(logs.join('\n')).toContain(jobId);
  expect(logs.join('\n')).not.toContain(SECRET);
};

const fireAfter = async (h: ReturnType<typeof harness>, ms: number): Promise<void> => {
  h.clock.advance(ms);
  h.clock.fireNext();
  await h.scheduler.whenIdle();
};

const fireBeat = (h: ReturnType<typeof harness>): Promise<void> => fireAfter(h, 60_000);

const expectRunningWithLease = async (
  leaseToken: string,
  leaseExpiresAt: string,
): Promise<void> => {
  expect(await repo.findById('job-1')).toMatchObject({
    status: 'running',
    leaseToken,
    leaseExpiresAt,
  });
  expect(await leaseRows()).toEqual([
    { name: 'translator', owner: 'owner-test', expires_at: leaseExpiresAt },
  ]);
};

describe('TranslationScheduler dispatch', () => {
  it('claims a due job, wakes before submitting, runs it and publishes translating', async () => {
    const job = await enqueue();
    const order: string[] = [];
    const h = harness();
    h.wake.mockImplementation(async () => {
      order.push('wake');
      return 'woken';
    });
    h.submit.mockImplementation(async () => {
      order.push('submit');
      return 'accepted';
    });

    await h.scheduler.tick();

    const stored = await repo.findById(job.id);
    expect(stored).toMatchObject({
      status: 'running',
      leaseToken: expect.any(String),
      leaseExpiresAt: iso(AT_MS + 300_000),
    });
    expect(stored?.leaseToken).not.toBeNull();
    expect(order).toEqual(['wake', 'submit']);
    expect(h.wake).toHaveBeenCalledTimes(1);
    expect(h.submit).toHaveBeenCalledWith({
      jobId: job.id,
      leaseToken: stored?.leaseToken,
      path: PATH,
      fingerprint: FINGERPRINT,
    });
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-test', expires_at: iso(AT_MS + 300_000) },
    ]);
    expect(h.published).toHaveLength(1);
    expect(h.published[0]).toMatchObject({
      topic: 'subtitle.status',
      payload: {
        event: 'translation',
        source: 'anideck',
        status: 'translating',
        file: PATH,
        path: PATH,
        reason: '',
      },
    });
    expect(h.published[0]?.payload).not.toHaveProperty('seconds');
    expect(h.published[0]?.payload).not.toHaveProperty('tvdb_id');
    expect(h.record).not.toHaveBeenCalled();
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
  });

  it('reschedules a busy executor to queued 30 s later without consuming an attempt', async () => {
    const job = await enqueue();
    const h = harness({ executor: { submit: async () => 'busy' } });

    await h.scheduler.tick();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      deferCount: 0,
      reason: null,
      nextAttemptAt: iso(AT_MS + 30_000),
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(h.published).toEqual([]);
    expect(h.record).not.toHaveBeenCalled();
  });

  it('treats wake/submit errors as transient failures: 1m, 10m, then failed', async () => {
    const job = await enqueue();
    const h = harness({
      executor: {
        wake: async () => {
          throw new TranslatorUnavailableError('hub down');
        },
      },
    });

    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      deferCount: 0,
      nextAttemptAt: iso(AT_MS + 60_000),
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: { status: 'deferred', reason: 'retry_wait', file: PATH, path: PATH },
    });
    expect(h.published.at(-1)?.payload).not.toHaveProperty('status', 'failure');

    h.clock.advance(60_000);
    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 2,
      nextAttemptAt: iso(AT_MS + 60_000 + 600_000),
    });
    expect(h.published.at(-1)?.payload).not.toHaveProperty('status', 'failure');

    h.clock.advance(600_000);
    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({
      status: 'failed',
      reason: 'unexpected',
      attempts: 3,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: { status: 'failure', reason: 'unexpected', file: PATH, path: PATH },
    });
    expect(await leaseRows()).toEqual([]);
    expect(h.record).not.toHaveBeenCalled();
  });

  it('also treats a submit rejection as an unexpected transient failure', async () => {
    const job = await enqueue();
    const h = harness({
      executor: {
        submit: async () => {
          throw new TranslatorUnavailableError('translator 500');
        },
      },
    });

    await h.scheduler.tick();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: iso(AT_MS + 60_000),
    });
    expect(await leaseRows()).toEqual([]);
  });
});

describe('TranslationScheduler callback', () => {
  const runningJob = async (
    h: ReturnType<typeof harness>,
  ): Promise<{ job: TranslationJob; leaseToken: string }> => {
    await enqueue();
    await h.scheduler.tick();
    const job = await repo.findById('job-1');
    if (job === null || job.leaseToken === null) throw new Error('job did not start');
    return { job, leaseToken: job.leaseToken };
  };

  it('completes ok, stops the heartbeat, publishes ok and records the subtitle status', async () => {
    const h = harness();
    const { leaseToken } = await runningJob(h);
    const publishCount = h.published.length;

    const result = await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: leaseToken,
      status: 'ok',
      reason: 'fallback_lines=1/2',
      seconds: 12.3,
      tvdb_id: 99,
    });

    expect(result).toEqual({ accepted: true });
    expect(await repo.findById('job-1')).toMatchObject({
      status: 'done',
      reason: 'fallback_lines=1/2',
      attempts: 0,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(h.published).toHaveLength(publishCount + 1);
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: {
        event: 'translation',
        source: 'anideck',
        status: 'ok',
        file: PATH,
        path: PATH,
        reason: 'fallback_lines=1/2',
        seconds: 12.3,
        tvdb_id: 99,
      },
    });
    expect(h.record).toHaveBeenCalledWith({
      status: 'ok',
      file: PATH,
      path: PATH,
      reason: 'fallback_lines=1/2',
      seconds: 12.3,
      tvdb_id: 99,
    });
    expect(h.clock.pending()).toEqual([]);
  });

  it('defers no_space with the 15m ladder without consuming attempts', async () => {
    const h = harness();
    const { leaseToken } = await runningJob(h);

    const result = await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: leaseToken,
      status: 'deferred',
      reason: 'no_space',
    });

    expect(result).toEqual({ accepted: true });
    expect(await repo.findById('job-1')).toMatchObject({
      status: 'deferred',
      reason: 'no_space',
      attempts: 0,
      deferCount: 1,
      nextAttemptAt: iso(AT_MS + 900_000),
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: {
        status: 'deferred',
        reason: 'no_space',
        file: PATH,
        path: PATH,
      },
    });
    expect(h.record).toHaveBeenCalledWith({
      status: 'deferred',
      file: PATH,
      path: PATH,
      reason: 'no_space',
      seconds: null,
      tvdb_id: null,
    });
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([900_000]);
  });

  it('maps a third transient failure callback to failed/failure', async () => {
    const h = harness();
    const { leaseToken } = await runningJob(h);

    await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: leaseToken,
      status: 'failure',
      reason: 'timeout',
    });
    expect(await repo.findById('job-1')).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
    });

    h.clock.advance(60_000);
    await h.scheduler.tick();
    const second = await repo.findById('job-1');
    if (second?.leaseToken === null || second === null) throw new Error('no second lease');

    await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: second.leaseToken,
      status: 'failure',
      reason: 'timeout',
    });
    expect(await repo.findById('job-1')).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 2,
    });

    h.clock.advance(600_000);
    await h.scheduler.tick();
    const third = await repo.findById('job-1');
    if (third?.leaseToken === null || third === null) throw new Error('no third lease');

    await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: third.leaseToken,
      status: 'failure',
      reason: 'timeout',
    });

    expect(await repo.findById('job-1')).toMatchObject({
      status: 'failed',
      reason: 'timeout',
      attempts: 3,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: { status: 'failure', reason: 'timeout', file: PATH, path: PATH },
    });
    expect(h.record).toHaveBeenLastCalledWith({
      status: 'failure',
      file: PATH,
      path: PATH,
      reason: 'timeout',
      seconds: null,
      tvdb_id: null,
    });
  });

  it('accepts a stale lease with accepted:false and changes nothing', async () => {
    const h = harness();
    const { job } = await runningJob(h);
    const publishedBefore = h.published.length;

    const result = await h.scheduler.complete({
      job_id: job.id,
      lease_token: 'stale-lease-token',
      status: 'ok',
      reason: null,
    });

    expect(result).toEqual({ accepted: false });
    expect(await repo.findById(job.id)).toMatchObject({
      status: 'running',
      leaseToken: job.leaseToken,
    });
    expect(h.published).toHaveLength(publishedBefore);
    expect(h.record).not.toHaveBeenCalled();
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
  });

  it('answers accepted:false for an unknown job', async () => {
    const h = harness();

    await expect(
      h.scheduler.complete({
        job_id: 'missing',
        lease_token: 'anything',
        status: 'ok',
      }),
    ).resolves.toEqual({ accepted: false });
    expect(h.published).toEqual([]);
    expect(h.record).not.toHaveBeenCalled();
  });
});

describe('TranslationScheduler recovery and heartbeat', () => {
  it('recovers an expired lease before claiming and publishes the resulting deferred status', async () => {
    const job = await enqueue();
    const claimed = await repo.claimDue('other-owner', AT, 300_000);
    expect(claimed?.job.id).toBe(job.id);
    const clock = new ManualClock();
    clock.advance(300_001);
    const h = harness({ clock });

    await h.scheduler.tick();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      nextAttemptAt: iso(AT_MS + 300_001 + 60_000),
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(await leaseRows()).toEqual([]);
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: {
        event: 'translation',
        source: 'anideck',
        status: 'deferred',
        file: PATH,
        path: PATH,
        reason: 'retry_wait',
      },
    });
  });

  it('renews the lease and pings health every heartbeat, then stops after the callback', async () => {
    const h = harness();
    await enqueue();
    await h.scheduler.tick();
    const started = await repo.findById('job-1');
    if (started === null || started.leaseToken === null) throw new Error('job did not start');
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

    h.clock.advance(60_000);
    h.clock.fireNext();
    await h.scheduler.whenIdle();

    expect(h.health).toHaveBeenCalledTimes(1);
    const renewed = await repo.findById('job-1');
    expect(renewed).toMatchObject({
      status: 'running',
      leaseExpiresAt: iso(AT_MS + 60_000 + 300_000),
    });
    expect(await leaseRows()).toEqual([
      { name: 'translator', owner: 'owner-test', expires_at: iso(AT_MS + 60_000 + 300_000) },
    ]);
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

    await h.scheduler.complete({
      job_id: 'job-1',
      lease_token: started.leaseToken,
      status: 'ok',
      reason: null,
    });
    expect(h.clock.pending()).toEqual([]);

    h.clock.advance(60_000);
    expect(h.clock.pending()).toEqual([]);
    expect(h.health).toHaveBeenCalledTimes(1);
  });

  it('clears the active job on lease loss and later recovers and redispatches it', async () => {
    const h = harness();
    await enqueue();
    await h.scheduler.tick();
    const started = await repo.findById('job-1');
    if (started === null || started.leaseToken === null) throw new Error('job did not start');
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

    // Another writer removes the lease row while the job is still running.
    await temp.context.knex('translation_lease').where({ name: 'translator' }).del();
    h.clock.advance(60_000);
    h.clock.fireNext();
    await h.scheduler.whenIdle();

    // The lost lease clears the in-memory active job and arms recovery at the lease expiry.
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([240_000]);
    expect(await repo.findById('job-1')).toMatchObject({
      status: 'running',
      leaseToken: started.leaseToken,
    });
    expect(h.published).toHaveLength(1);
    expect(h.published.at(-1)).toMatchObject({ payload: { status: 'translating' } });

    h.clock.advance(240_000);
    h.clock.fireNext();
    await h.scheduler.whenIdle();

    expect(await repo.findById('job-1')).toMatchObject({
      status: 'deferred',
      reason: 'retry_wait',
      attempts: 1,
      leaseToken: null,
      leaseExpiresAt: null,
      nextAttemptAt: iso(AT_MS + 300_000 + 60_000),
    });
    expect(h.published.at(-1)).toMatchObject({
      payload: { status: 'deferred', reason: 'retry_wait' },
    });
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

    h.clock.advance(60_000);
    h.clock.fireNext();
    await h.scheduler.whenIdle();

    const redone = await repo.findById('job-1');
    expect(redone).toMatchObject({ status: 'running', attempts: 1 });
    expect(redone?.leaseToken).not.toBeNull();
    expect(redone?.leaseToken).not.toBe(started.leaseToken);
    expect(h.submit).toHaveBeenCalledTimes(2);
    expect(h.published.at(-1)).toMatchObject({ payload: { status: 'translating' } });
  });

  it('keeps the heartbeat chain alive after a transient renewLease rejection', async () => {
    const h = harness();
    await enqueue();
    await h.scheduler.tick();
    const spy = vi
      .spyOn(repo, 'renewLease')
      .mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
    try {
      h.clock.advance(60_000);
      h.clock.fireNext();
      await h.scheduler.whenIdle();

      expect(spy).toHaveBeenCalledTimes(1);
      expect(h.health).toHaveBeenCalledTimes(1);
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
      expect(await repo.findById('job-1')).toMatchObject({
        status: 'running',
        leaseExpiresAt: iso(AT_MS + 300_000),
      });

      h.clock.advance(60_000);
      h.clock.fireNext();
      await h.scheduler.whenIdle();

      expect(spy).toHaveBeenCalledTimes(2);
      expect(h.health).toHaveBeenCalledTimes(2);
      expect(await repo.findById('job-1')).toMatchObject({
        status: 'running',
        leaseExpiresAt: iso(AT_MS + 120_000 + 300_000),
      });
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
    } finally {
      spy.mockRestore();
    }
  });

  it('logs a redacted warning for an unhealthy beat and still renews the lease', async () => {
    const { logs, restore } = captureWarnLogs();
    try {
      const h = harness({
        executor: {
          health: async () => false,
        },
      });
      await enqueue();
      await h.scheduler.tick();
      const started = await repo.findById('job-1');
      if (started === null || started.leaseToken === null) throw new Error('job did not start');

      h.clock.advance(60_000);
      h.clock.fireNext();
      await h.scheduler.whenIdle();

      expect(h.health).toHaveBeenCalledTimes(1);
      expect(await repo.findById('job-1')).toMatchObject({
        status: 'running',
        leaseToken: started.leaseToken,
        leaseExpiresAt: iso(AT_MS + 60_000 + 300_000),
      });
      expect(await leaseRows()).toEqual([
        { name: 'translator', owner: 'owner-test', expires_at: iso(AT_MS + 60_000 + 300_000) },
      ]);
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
      expect(logs.length).toBeGreaterThan(0);
      expectRedactedLogs(logs, 'job-1');
      expect(h.published).toHaveLength(1);
      expect(h.published.at(-1)).toMatchObject({ payload: { status: 'translating' } });
    } finally {
      restore();
    }
  });

  it('resets the unhealthy counter after a healthy beat (two unhealthy, one healthy, two unhealthy)', async () => {
    const sequence = [false, false, true, false, false];
    const h = harness();
    h.health.mockImplementation(async () => sequence.shift() ?? true);
    await enqueue();
    await h.scheduler.tick();
    const started = await repo.findById('job-1');
    if (started === null || started.leaseToken === null) throw new Error('job did not start');

    for (let beat = 1; beat <= 5; beat += 1) {
      await fireBeat(h);
      await expectRunningWithLease(started.leaseToken, iso(AT_MS + beat * 60_000 + 300_000));
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
    }

    expect(h.health).toHaveBeenCalledTimes(5);
    expect(h.published).toHaveLength(1);
    expect(h.published.at(-1)).toMatchObject({ payload: { status: 'translating' } });
  });

  it('exposes the consecutive unhealthy beat threshold', () => {
    expect(MAX_CONSECUTIVE_UNHEALTHY_BEATS).toBe(3);
  });

  it('abandons the lease after three consecutive unhealthy beats and recovers the job at lease expiry', async () => {
    const { logs, restore } = captureWarnLogs();
    try {
      let probes = 0;
      const h = harness({
        executor: {
          health: async () => {
            probes += 1;
            if (probes === 2) throw new TranslatorUnavailableError(`probe failed with ${SECRET}`);
            return false;
          },
        },
      });
      await enqueue();
      await h.scheduler.tick();
      const started = await repo.findById('job-1');
      if (started === null || started.leaseToken === null) throw new Error('job did not start');
      expect(started.leaseExpiresAt).toBe(iso(AT_MS + 300_000));
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
      expect(h.published).toHaveLength(1);

      // Below the threshold the beat still renews and re-arms the heartbeat.
      for (let beat = 1; beat < MAX_CONSECUTIVE_UNHEALTHY_BEATS; beat += 1) {
        await fireBeat(h);
        await expectRunningWithLease(started.leaseToken, iso(AT_MS + beat * 60_000 + 300_000));
        expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
        expect(h.published).toHaveLength(1);
      }

      // The abandonment beat does not renew; recovery is armed at the last renewed expiry.
      await fireBeat(h);
      const lastRenewedExpiry = iso(
        AT_MS + (MAX_CONSECUTIVE_UNHEALTHY_BEATS - 1) * 60_000 + 300_000,
      );
      await expectRunningWithLease(started.leaseToken, lastRenewedExpiry);
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([240_000]);
      expectRedactedLogs(logs, 'job-1');

      // At lease expiry the job recovers to deferred/retry_wait and the lease is cleared.
      await fireAfter(h, 240_000);
      const retryAt = iso(Date.parse(lastRenewedExpiry) + 60_000);
      expect(await repo.findById('job-1')).toMatchObject({
        status: 'deferred',
        reason: 'retry_wait',
        attempts: 1,
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: retryAt,
      });
      expect(await leaseRows()).toEqual([]);
      expect(h.published).toHaveLength(2);
      expect(h.published.at(-1)).toMatchObject({
        payload: { status: 'deferred', reason: 'retry_wait' },
      });
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
      expect(h.health).toHaveBeenCalledTimes(MAX_CONSECUTIVE_UNHEALTHY_BEATS);

      // The retry ladder redispatches the job with a fresh lease token.
      await fireBeat(h);
      const redone = await repo.findById('job-1');
      expect(redone).toMatchObject({
        status: 'running',
        attempts: 1,
        leaseToken: expect.any(String),
      });
      expect(redone?.leaseToken).not.toBe(started.leaseToken);
      expect(redone?.leaseExpiresAt).toBe(iso(Date.parse(retryAt) + 300_000));
      expect(h.submit).toHaveBeenCalledTimes(2);
      expect(h.submit).toHaveBeenLastCalledWith({
        jobId: 'job-1',
        leaseToken: redone?.leaseToken,
        path: PATH,
        fingerprint: FINGERPRINT,
      });
      expect(h.published.at(-1)).toMatchObject({ payload: { status: 'translating' } });
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
    } finally {
      restore();
    }
  });

  it('a stale beat cannot stop the heartbeat of a newer job', async () => {
    const h = harness();
    await enqueue();
    await h.scheduler.tick();
    const first = await repo.findById('job-1');
    if (first === null || first.leaseToken === null) throw new Error('job did not start');

    let resolveStaleRenew: (renewed: boolean) => void = () => undefined;
    const staleRenew = new Promise<boolean>((resolve) => {
      resolveStaleRenew = resolve;
    });
    const spy = vi.spyOn(repo, 'renewLease').mockImplementationOnce(() => staleRenew);
    try {
      h.clock.advance(60_000);
      h.clock.fireNext();

      await h.scheduler.complete({
        job_id: 'job-1',
        lease_token: first.leaseToken,
        status: 'ok',
        reason: null,
      });
      expect(h.clock.pending()).toEqual([]);

      await repo.enqueue({
        id: 'job-2',
        path: '/animes/Show/Show - S01E02.mkv',
        fingerprint: '9999:1700000000000000000',
        at: iso(AT_MS + 60_000),
      });
      await h.scheduler.tick();
      const second = await repo.findById('job-2');
      if (second === null || second.leaseToken === null)
        throw new Error('second job did not start');
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

      resolveStaleRenew(false);
      await h.scheduler.whenIdle();

      expect(h.health).toHaveBeenCalledTimes(1);
      expect(await repo.findById('job-2')).toMatchObject({
        status: 'running',
        leaseToken: second.leaseToken,
      });
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);

      h.clock.advance(60_000);
      h.clock.fireNext();
      await h.scheduler.whenIdle();

      expect(h.health).toHaveBeenCalledTimes(2);
      expect(await repo.findById('job-2')).toMatchObject({
        status: 'running',
        leaseToken: second.leaseToken,
        leaseExpiresAt: iso(AT_MS + 120_000 + 300_000),
      });
      expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
    } finally {
      spy.mockRestore();
    }
  });

  it('never logs the shared callback token during failures', async () => {
    const logs: string[] = [];
    const capture = (...args: unknown[]): void => {
      logs.push(args.map(String).join(' '));
    };
    const spies = [
      vi.spyOn(Logger.prototype, 'log').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'error').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'debug').mockImplementation(capture),
      vi.spyOn(console, 'log').mockImplementation(capture),
      vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture),
    ];
    try {
      const h = harness({
        executor: {
          wake: async () => {
            throw new TranslatorUnavailableError(`wake failed without ${SECRET}`);
          },
        },
      });
      await enqueue();
      await h.scheduler.tick();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.join('\n')).not.toContain(SECRET);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('exposes a system clock with unref timers', () => {
    expect(SYSTEM_TRANSLATION_CLOCK.now()).toBeGreaterThan(0);
    const handle = SYSTEM_TRANSLATION_CLOCK.setTimeout(() => undefined, 1_000);
    SYSTEM_TRANSLATION_CLOCK.clearTimeout(handle);
  });
});

describe('TranslationScheduler live cue window', () => {
  it('does not dispatch a due batch job during the 2 s live window and dispatches after it', async () => {
    const job = await enqueue();
    const h = harness();

    await h.scheduler.noteLiveCue(AT_MS);
    expect(h.wake).toHaveBeenCalledTimes(1);

    h.clock.advance(1_000);
    await h.scheduler.tick();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'queued',
      leaseToken: null,
      leaseExpiresAt: null,
    });
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.published).toEqual([]);
    expect(await leaseRows()).toEqual([]);

    h.clock.advance(1_000);
    await h.scheduler.tick();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'running',
      leaseToken: expect.any(String),
    });
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.published.at(-1)).toMatchObject({
      topic: 'subtitle.status',
      payload: { status: 'translating' },
    });
  });

  it('reschedules the pending timer to the end of the live window so the batch is not stranded', async () => {
    const job = await enqueue();
    const h = harness();

    await h.scheduler.wake();
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([0]);

    await h.scheduler.noteLiveCue(AT_MS);
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([2_000]);

    h.clock.advance(1_999);
    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({ status: 'queued' });
    expect(h.submit).not.toHaveBeenCalled();

    h.clock.advance(1);
    h.clock.fireNext();
    await h.scheduler.whenIdle();

    expect(await repo.findById(job.id)).toMatchObject({
      status: 'running',
      leaseToken: expect.any(String),
    });
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
  });

  it('swallows a wake failure in noteLiveCue and still records the live window', async () => {
    const job = await enqueue();
    const h = harness();
    h.wake.mockRejectedValueOnce(new TranslatorUnavailableError('hub down'));

    await expect(h.scheduler.noteLiveCue(AT_MS)).resolves.toBeUndefined();

    h.clock.advance(1_000);
    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({ status: 'queued' });
    expect(h.submit).not.toHaveBeenCalled();

    h.clock.advance(1_000);
    await h.scheduler.tick();
    expect(await repo.findById(job.id)).toMatchObject({ status: 'running' });
    expect(h.submit).toHaveBeenCalledTimes(1);
  });

  it('does not interrupt a batch job that is already running when a live cue arrives', async () => {
    const h = harness();
    await enqueue();
    await h.scheduler.tick();
    const running = await repo.findById('job-1');
    if (running === null || running.leaseToken === null) throw new Error('job did not start');
    const publishedBefore = h.published.length;

    await h.scheduler.noteLiveCue(AT_MS + 500);

    expect(await repo.findById('job-1')).toMatchObject({
      status: 'running',
      leaseToken: running.leaseToken,
    });
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.published).toHaveLength(publishedBefore);
    expect(h.clock.pending().map((timer) => timer.delay)).toEqual([60_000]);
  });
});
