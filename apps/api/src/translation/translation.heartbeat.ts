import type { Logger } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslatorExecutorPort } from './translator-executor.client.js';
import type { TranslationClock } from './translation.clock.js';
import { TRANSLATOR_LEASE_NAME } from './translation.clock.js';
import { describeError, redactSecret } from './translation.status.js';

export interface ActiveJob {
  readonly jobId: string;
  readonly leaseToken: string;
  readonly path: string;
  readonly fingerprint: string;
}

export interface TranslationHeartbeatDeps {
  readonly config: AppConfig;
  readonly jobs: TranslationJobsRepository;
  readonly executor: TranslatorExecutorPort;
  readonly clock: TranslationClock;
  readonly owner: string;
  readonly logger: Pick<Logger, 'warn'>;
  readonly onLeaseLost: (job: ActiveJob) => Promise<void> | void;
}

/**
 * Chained unref heartbeat of one running job: renews the DB lease and pings the executor health
 * every `translationHeartbeatMs`, stopping for good on `stop()` or a lost lease.
 */
export class TranslationHeartbeat {
  private timer: unknown = null;
  private run: Promise<void> | null = null;
  private generation = 0;
  private active: ActiveJob | null = null;
  private closed = false;

  constructor(private readonly deps: TranslationHeartbeatDeps) {}

  start(job: ActiveJob): void {
    this.stop();
    this.active = job;
    const generation = this.generation;
    this.schedule(job, generation);
  }

  stop(): void {
    this.generation += 1;
    this.active = null;
    this.clearTimer();
  }

  close(): void {
    this.closed = true;
    this.stop();
  }

  async whenIdle(): Promise<void> {
    while (this.run !== null) await this.run;
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.deps.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(job: ActiveJob, generation: number): void {
    if (this.closed || generation !== this.generation) return;
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      if (this.closed || generation !== this.generation || this.active !== job) return;
      const run = this.beat(job, generation).catch((error: unknown) => {
        this.deps.logger.warn(
          redactSecret(
            this.deps.config.translationJobToken,
            `translation heartbeat failed for ${job.jobId}: ${describeError(error)}`,
          ),
        );
      });
      this.run = run;
      void run.finally(() => {
        if (this.run === run) this.run = null;
      });
    }, this.deps.config.translationHeartbeatMs);
  }

  private async beat(job: ActiveJob, generation: number): Promise<void> {
    try {
      const expiresAt = new Date(
        this.deps.clock.now() + this.deps.config.translationLeaseTtlMs,
      ).toISOString();
      const renewed = await this.deps.jobs.renewLease(
        TRANSLATOR_LEASE_NAME,
        this.deps.owner,
        expiresAt,
      );
      // A newer job may have started while this renewal was in flight; its heartbeat wins.
      if (generation !== this.generation || this.active !== job) return;
      if (!renewed) {
        this.stop();
        await this.deps.onLeaseLost(job);
        return;
      }
      try {
        await this.deps.executor.health();
      } catch (error) {
        this.deps.logger.warn(
          redactSecret(
            this.deps.config.translationJobToken,
            `translator health probe failed for ${job.jobId}: ${describeError(error)}`,
          ),
        );
      }
    } finally {
      // Even a failed renewal keeps the chain alive; the next beat retries the lease and health.
      if (!this.closed && generation === this.generation && this.active === job) {
        this.schedule(job, generation);
      }
    }
  }
}
