import { Logger } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslationJob, TranslationJobResult } from '../db/types.js';
import type { TranslatorExecutorPort } from './translator-executor.client.js';
import type { TranslationClock } from './translation.clock.js';
import { TRANSLATOR_LEASE_NAME } from './translation.clock.js';
import type { TranslationJobCallback } from './translation.callback.js';
import { TranslationHeartbeat } from './translation.heartbeat.js';
import type { ActiveJob } from './translation.heartbeat.js';
import { nextAfterOutcome } from './translation.policy.js';
import {
  describeError,
  mapJobStatusToSubtitle,
  redactSecret,
  TranslationStatus,
} from './translation.status.js';
import type { StatusExtras, SubtitleStatusRecorder } from './translation.status.js';

export interface TranslationRunnerDeps {
  readonly config: AppConfig;
  readonly jobs: TranslationJobsRepository;
  readonly executor: TranslatorExecutorPort;
  readonly publisher: EventPublisherPort | null;
  readonly queueEvents: SubtitleStatusRecorder | null;
  readonly clock: TranslationClock;
  readonly owner: string;
  readonly onWake: () => Promise<void>;
}

const BUSY_RETRY_MS = 30_000;

/**
 * Job execution half of the scheduler: expired-lease recovery, one claim + wake/submit dispatch,
 * chained heartbeat and the authenticated callback transition. The scheduler owns the timer and
 * serialization; this class owns the state machine steps and `subtitle.status` side effects.
 */
export class TranslationRunner {
  private readonly logger = new Logger('TranslationScheduler');
  private readonly status: TranslationStatus;
  private readonly heartbeat: TranslationHeartbeat;
  private readonly secret: string;
  private runningJob: ActiveJob | null = null;

  constructor(private readonly deps: TranslationRunnerDeps) {
    this.secret = deps.config.translationJobToken;
    this.status = new TranslationStatus({
      publisher: deps.publisher,
      queueEvents: deps.queueEvents,
      secret: this.secret,
      logger: this.logger,
    });
    this.heartbeat = new TranslationHeartbeat({
      config: deps.config,
      jobs: deps.jobs,
      executor: deps.executor,
      clock: deps.clock,
      owner: deps.owner,
      logger: this.logger,
      onLeaseLost: (job) => this.handleLeaseLost(job),
    });
  }

  private safe(message: string): string {
    return redactSecret(this.secret, message);
  }

  hasRunningJob(): boolean {
    return this.runningJob !== null;
  }

  async whenHeartbeatIdle(): Promise<void> {
    await this.heartbeat.whenIdle();
  }

  stop(): void {
    this.heartbeat.close();
    this.runningJob = null;
  }

  /** Lease loss only clears the matching active job; a newer job must keep running. */
  private async handleLeaseLost(job: ActiveJob): Promise<void> {
    if (
      this.runningJob !== null &&
      this.runningJob.jobId === job.jobId &&
      this.runningJob.leaseToken === job.leaseToken
    ) {
      this.runningJob = null;
    }
    await this.deps.onWake();
  }

  async recoverExpired(nowMs: number): Promise<void> {
    const now = new Date(nowMs).toISOString();
    const recovered = await this.deps.jobs.recoverExpired(now, (job) =>
      nextAfterOutcome(job, { status: 'failure', reason: 'unexpected' }, nowMs),
    );
    for (const job of recovered) {
      if (this.runningJob?.jobId === job.id) {
        this.heartbeat.stop();
        this.runningJob = null;
      }
      const mapped = mapJobStatusToSubtitle(job.status);
      await this.status.publish(job, mapped, job.reason, {
        idempotencyKey: `translation:${job.id}:${mapped}:recovered:${job.updatedAt}`,
      });
    }
  }

  async dispatchNext(nowMs: number): Promise<void> {
    if (this.runningJob !== null) return;
    const claimed = await this.deps.jobs.claimDue(
      this.deps.owner,
      new Date(nowMs).toISOString(),
      this.deps.config.translationLeaseTtlMs,
    );
    if (claimed === null) return;
    const { job, leaseToken } = claimed;
    try {
      await this.deps.executor.wake();
      const answer = await this.deps.executor.submit({
        jobId: job.id,
        leaseToken,
        path: job.path,
        fingerprint: job.fingerprint,
      });
      if (answer === 'busy') {
        await this.rescheduleBusy(job, leaseToken, nowMs);
        await this.deps.onWake();
        return;
      }
      const active: ActiveJob = {
        jobId: job.id,
        leaseToken,
        path: job.path,
        fingerprint: job.fingerprint,
      };
      this.runningJob = active;
      this.heartbeat.start(active);
      await this.status.publish(job, 'translating', '', {
        idempotencyKey: `translation:${job.id}:translating:${leaseToken}`,
      });
    } catch (error) {
      this.logger.warn(
        this.safe(`translation dispatch failed for ${job.id}: ${describeError(error)}`),
      );
      await this.failDispatch(job, leaseToken, nowMs);
      await this.deps.onWake();
    }
  }

  async complete(callback: TranslationJobCallback): Promise<{ accepted: boolean }> {
    const current = await this.deps.jobs.findById(callback.job_id);
    if (current === null) return { accepted: false };
    const nowMs = this.deps.clock.now();
    const transition = nextAfterOutcome(
      current,
      {
        status: callback.status,
        reason: callback.reason ?? null,
        seconds: callback.seconds ?? null,
        tvdbId: callback.tvdb_id ?? null,
      },
      nowMs,
    );
    const updated = await this.deps.jobs.complete(
      callback.job_id,
      callback.lease_token,
      transition,
    );
    if (updated === null) return { accepted: false };
    this.releaseActive(callback.job_id, callback.lease_token);
    const mapped = mapJobStatusToSubtitle(updated.status);
    const extras: StatusExtras = {
      seconds: callback.seconds,
      tvdbId: callback.tvdb_id,
      idempotencyKey: `translation:${updated.id}:${mapped}:${callback.lease_token}`,
    };
    await this.status.publish(updated, mapped, transition.reason, extras);
    await this.status.record(updated, mapped, transition.reason, {
      seconds: callback.seconds ?? null,
      tvdbId: callback.tvdb_id ?? null,
    });
    await this.deps.onWake();
    return { accepted: true };
  }

  private releaseActive(jobId: string, leaseToken: string): void {
    if (
      this.runningJob !== null &&
      this.runningJob.jobId === jobId &&
      this.runningJob.leaseToken === leaseToken
    ) {
      this.heartbeat.stop();
      this.runningJob = null;
    }
  }

  private async rescheduleBusy(
    job: TranslationJob,
    leaseToken: string,
    nowMs: number,
  ): Promise<void> {
    const updated = await this.deps.jobs.complete(job.id, leaseToken, {
      status: 'queued',
      reason: null,
      attempts: job.attempts,
      deferCount: job.deferCount,
      nextAttemptAt: new Date(nowMs + BUSY_RETRY_MS).toISOString(),
    });
    if (updated === null) {
      await this.deps.jobs.releaseLease(TRANSLATOR_LEASE_NAME, this.deps.owner);
    }
  }

  private async failDispatch(
    job: TranslationJob,
    leaseToken: string,
    nowMs: number,
  ): Promise<void> {
    const transition: TranslationJobResult = nextAfterOutcome(
      job,
      { status: 'failure', reason: 'unexpected' },
      nowMs,
    );
    const persisted = await this.deps.jobs.complete(job.id, leaseToken, transition);
    if (persisted === null) {
      await this.deps.jobs.releaseLease(TRANSLATOR_LEASE_NAME, this.deps.owner);
      return;
    }
    const mapped = mapJobStatusToSubtitle(persisted.status);
    await this.status.publish(persisted, mapped, transition.reason, {
      idempotencyKey: `translation:${persisted.id}:${mapped}:${leaseToken}`,
    });
  }
}
