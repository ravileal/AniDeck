import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { TranslationJobsRepository } from '../db/ports.js';
import type { TranslatorExecutorPort } from './translator-executor.client.js';
import type { TranslationClock } from './translation.clock.js';
import { SYSTEM_TRANSLATION_CLOCK } from './translation.clock.js';
import type { TranslationJobCallback } from './translation.callback.js';
import { describeError, redactSecret } from './translation.status.js';
import type { SubtitleStatusRecorder } from './translation.status.js';
import { TranslationRunner } from './translation.runner.js';
import type { TranslationWakePort } from './translation.service.js';

export const LIVE_CUE_WINDOW_MS = 2_000;

export {
  SYSTEM_TRANSLATION_CLOCK,
  TRANSLATION_CLOCK,
  TRANSLATOR_LEASE_NAME,
} from './translation.clock.js';
export type { TranslationClock } from './translation.clock.js';
export type { TranslationJobCallback } from './translation.callback.js';
export type { SubtitleStatusRecorder } from './translation.status.js';

export interface TranslationSchedulerDeps {
  readonly config: AppConfig;
  readonly jobs: TranslationJobsRepository;
  readonly executor: TranslatorExecutorPort;
  readonly publisher?: EventPublisherPort | null;
  readonly queueEvents?: SubtitleStatusRecorder | null;
  readonly clock?: TranslationClock;
  readonly owner?: string;
}

/**
 * Translation control-plane scheduler (Task 4).
 *
 * One unref'd timer, a serialized drain chain and a single-flight `tick()`. `claimDue` takes the
 * DB-backed `translator` lease and claims one due job atomically; the executor is woken and
 * submitted to; an accepted job keeps the lease alive through a chained heartbeat and finishes via
 * the authenticated callback. A busy executor gets a 30 s requeue without consuming an attempt;
 * wake/submit failures and expired leases follow the transient backoff policy and publish
 * `subtitle.status` for the resulting state.
 */
@Injectable()
export class TranslationScheduler
  implements OnApplicationBootstrap, OnModuleDestroy, TranslationWakePort
{
  private readonly logger = new Logger(TranslationScheduler.name);
  private readonly jobs: TranslationJobsRepository;
  private readonly clock: TranslationClock;
  private readonly secret: string;
  private readonly executor: TranslatorExecutorPort;
  private readonly runner: TranslationRunner;

  private chain: Promise<void> = Promise.resolve();
  private tickRun: Promise<void> | null = null;
  private timer: unknown = null;
  private timerRun: Promise<void> | null = null;
  private scheduleToken = 0;
  private lastLiveCueAt: number | null = null;
  private closed = false;

  constructor(deps: TranslationSchedulerDeps) {
    this.jobs = deps.jobs;
    this.clock = deps.clock ?? SYSTEM_TRANSLATION_CLOCK;
    this.secret = deps.config.translationJobToken;
    this.executor = deps.executor;
    this.runner = new TranslationRunner({
      config: deps.config,
      jobs: deps.jobs,
      executor: deps.executor,
      publisher: deps.publisher ?? null,
      queueEvents: deps.queueEvents ?? null,
      clock: this.clock,
      owner: deps.owner ?? randomUUID(),
      onWake: () => this.wake(),
    });
  }

  private safe(message: string): string {
    return redactSecret(this.secret, message);
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.tick();
      await this.scheduleNext();
    } catch (error) {
      this.logger.error(this.safe(`translation scheduler boot failed: ${describeError(error)}`));
    }
  }

  onModuleDestroy(): void {
    this.closed = true;
    this.scheduleToken += 1;
    this.clearTimer();
    this.runner.stop();
  }

  /** Wake from a new/prioritized job: just recompute the single timer (never blocks the caller). */
  async wake(): Promise<void> {
    if (this.closed) return;
    try {
      await this.scheduleNext();
    } catch (error) {
      this.logger.error(
        this.safe(`translation scheduler reschedule failed: ${describeError(error)}`),
      );
    }
  }

  /** One single-flight drain: recover expired leases, then claim and dispatch at most one job. */
  tick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.tickRun !== null) return this.tickRun;
    const tracked = this.chain
      .then(() => this.runTick())
      .catch((error: unknown) => {
        this.logger.error(this.safe(`translation scheduler tick failed: ${describeError(error)}`));
      })
      .finally(() => {
        if (this.tickRun === tracked) this.tickRun = null;
      });
    this.chain = tracked;
    this.tickRun = tracked;
    return tracked;
  }

  /**
   * Record live `/cues` activity: the translator is woken best effort and no new batch job is
   * dispatched for the next 2 s, giving the player's live cues priority over batch translation.
   */
  async noteLiveCue(atMs: number): Promise<void> {
    this.lastLiveCueAt = atMs;
    if (this.closed) return;
    try {
      await this.executor.wake();
    } catch (error) {
      this.logger.warn(this.safe(`live translation wake failed: ${describeError(error)}`));
    }
    await this.wake();
  }

  /** Resolves when the current drain, timer callback and heartbeat pass have settled (tests). */
  async whenIdle(): Promise<void> {
    for (;;) {
      await this.chain;
      await this.runner.whenHeartbeatIdle();
      if (this.timerRun !== null) {
        await this.timerRun;
        continue;
      }
      if (this.tickRun !== null) {
        await this.tickRun;
        continue;
      }
      break;
    }
  }

  /** Authenticated callback of the executor; stale tokens answer `accepted:false` untouched. */
  async complete(callback: TranslationJobCallback): Promise<{ accepted: boolean }> {
    return this.runner.complete(callback);
  }

  private async runTick(): Promise<void> {
    if (this.closed) return;
    const nowMs = this.clock.now();
    await this.runner.recoverExpired(nowMs);
    if (this.inLiveCueWindow(nowMs)) return;
    await this.runner.dispatchNext(nowMs);
  }

  private inLiveCueWindow(nowMs: number): boolean {
    return this.lastLiveCueAt !== null && nowMs - this.lastLiveCueAt < LIVE_CUE_WINDOW_MS;
  }

  private async scheduleNext(): Promise<void> {
    const token = (this.scheduleToken += 1);
    if (this.closed) return;
    this.clearTimer();
    if (this.runner.hasRunningJob()) return;
    const due = await this.jobs.nextDueAt();
    if (token !== this.scheduleToken || this.closed || this.runner.hasRunningJob()) return;
    if (due === null) return;
    const dueMs = Date.parse(due);
    if (!Number.isFinite(dueMs)) {
      this.logger.warn('translation job has an invalid next_attempt_at');
      return;
    }
    const liveUntilMs =
      this.lastLiveCueAt === null ? dueMs : this.lastLiveCueAt + LIVE_CUE_WINDOW_MS;
    const delayMs = Math.max(0, Math.max(dueMs, liveUntilMs) - this.clock.now());
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      const run = this.tick().then(() => this.wake());
      this.timerRun = run;
      void run.finally(() => {
        if (this.timerRun === run) this.timerRun = null;
      });
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}
