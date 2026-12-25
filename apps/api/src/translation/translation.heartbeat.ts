import type { Logger } from '@nestjs/common';
import type { AppConfig } from '../config/config.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslatorExecutorPort } from './translator-executor.client.js';
import type { TranslationClock } from './translation.clock.js';
import { TRANSLATOR_LEASE_NAME } from './translation.clock.js';
import { describeError, redactSecret } from './translation.status.js';

export const MAX_CONSECUTIVE_UNHEALTHY_BEATS = 3;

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
  private consecutiveUnhealthyBeats = 0;

  constructor(private readonly deps: TranslationHeartbeatDeps) {}

  start(job: ActiveJob): void {
    this.stop();
    this.consecutiveUnhealthyBeats = 0;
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

  private isCurrent(job: ActiveJob, generation: number): boolean {
    return generation === this.generation && this.active === job;
  }

  private async probeHealth(): Promise<{ healthy: boolean; error: unknown }> {
    try {
      return { healthy: await this.deps.executor.health(), error: null };
    } catch (error) {
      return { healthy: false, error };
    }
  }

  private async abandon(job: ActiveJob): Promise<void> {
    this.stop();
    await this.deps.onLeaseLost(job);
  }

  private noteUnhealthy(job: ActiveJob, error: unknown): boolean {
    this.consecutiveUnhealthyBeats += 1;
    const detail = error === null ? '' : `: ${describeError(error)}`;
    this.deps.logger.warn(
      redactSecret(
        this.deps.config.translationJobToken,
        `translator unhealthy for ${job.jobId} (${this.consecutiveUnhealthyBeats}/${MAX_CONSECUTIVE_UNHEALTHY_BEATS})${detail}`,
      ),
    );
    return this.consecutiveUnhealthyBeats >= MAX_CONSECUTIVE_UNHEALTHY_BEATS;
  }

  private async beat(job: ActiveJob, generation: number): Promise<void> {
    try {
      const probe = await this.probeHealth();
      // A newer job may have started while this health probe was in flight; its heartbeat wins.
      if (!this.isCurrent(job, generation)) return;
      if (probe.healthy) {
        this.consecutiveUnhealthyBeats = 0;
      } else if (this.noteUnhealthy(job, probe.error)) {
        await this.abandon(job);
        return;
      }
      const expiresAt = new Date(
        this.deps.clock.now() + this.deps.config.translationLeaseTtlMs,
      ).toISOString();
      const renewed = await this.deps.jobs.renewLease(
        TRANSLATOR_LEASE_NAME,
        this.deps.owner,
        expiresAt,
      );
      // A newer job may have started while this renewal was in flight; its heartbeat wins.
      if (!this.isCurrent(job, generation)) return;
      if (!renewed) {
        await this.abandon(job);
        return;
      }
    } finally {
      // Even a failed renewal keeps the chain alive; the next beat retries the lease and health.
      if (!this.closed && this.isCurrent(job, generation)) {
        this.schedule(job, generation);
      }
    }
  }
}
