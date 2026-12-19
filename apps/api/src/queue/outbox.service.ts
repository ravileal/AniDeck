import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { NewQueueItem, OutboxOrigin, QueueItem } from '../db/types.js';
import type { OutboxRepository, QueueRepository } from '../db/ports.js';
import { activeEpisodesForHash } from './active-episodes.js';
import { HUB_UNAVAILABLE } from './grab.helpers.js';
import { OutboxDelivery } from './outbox.delivery.js';
import { buildQueuedPayload } from './queue.payload.js';

/** Injectable clock/timer seam so tests can drive backoff and the single timer deterministically. */
export interface OutboxClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const SYSTEM_OUTBOX_CLOCK: OutboxClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
      (handle as { unref(): void }).unref();
    }
    return handle;
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export const OUTBOX_CLOCK = 'ANIDECK_OUTBOX_CLOCK';

/** Repositories the boot legacy reconciliation reads to rebuild a missing `download.queued`. */
export interface OutboxLegacyDeps {
  readonly releases: ReleaseRepository;
  readonly series: SeriesRepository;
}

export interface OutboxServiceDeps {
  readonly outbox: OutboxRepository;
  readonly queue: QueueRepository;
  readonly publisher: EventPublisherPort;
  readonly config: AppConfig;
  readonly clock?: OutboxClock;
  readonly legacy?: OutboxLegacyDeps;
}

export interface EnqueueGrabInput {
  /** Queue row with its uuid already assigned, so the frozen payload embeds the same id. */
  readonly item: NewQueueItem & { id: string };
  readonly buildPayload: (item: QueueItem) => object;
}

export interface RearmAttemptInput {
  readonly item: QueueItem;
  readonly payload: object;
  readonly origin?: OutboxOrigin;
}

/**
 * Durable outbox drain (spec 59): boot drain, one unref'd `setTimeout` for the earliest pending
 * row (never `setInterval`), per-item single-flight and wake on new/rearmed work. The delivery
 * decision itself lives in `OutboxDelivery`; this class owns scheduling and concurrency only.
 */
@Injectable()
export class OutboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxService.name);
  private readonly clock: OutboxClock;
  private readonly delivery: OutboxDelivery;
  private readonly inFlight = new Map<string, Promise<QueueItem | null>>();
  private drainChain: Promise<void> = Promise.resolve();
  private timer: unknown = null;
  private scheduleToken = 0;
  private closed = false;

  constructor(private readonly deps: OutboxServiceDeps) {
    this.clock = deps.clock ?? SYSTEM_OUTBOX_CLOCK;
    this.delivery = new OutboxDelivery({
      outbox: deps.outbox,
      queue: deps.queue,
      publisher: deps.publisher,
      config: deps.config,
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.reconcileLegacyQueued();
      await this.runDrain();
      await this.scheduleNext();
    } catch (error) {
      this.logger.error(`outbox boot drain failed: ${describe(error)}`);
    }
  }

  /**
   * Spec 59 legacy/crash reconciliation: a `queued` row without an active outbox (`pending`,
   * `delivered`, `cancelled`) — left by a pre-outbox hub outage or a crash between writes — gets
   * a pending outbox with a payload rebuilt from the row (`failed` outboxes are re-armed in
   * place). A row whose series or download handle cannot be recovered becomes `failed` with the
   * same visible reason and retry.
   */
  private async reconcileLegacyQueued(): Promise<void> {
    const rows = await this.deps.outbox.listQueuedWithoutActiveOutbox();
    for (const row of rows) {
      try {
        const payload = await this.buildLegacyPayload(row);
        const at = new Date(this.clock.now()).toISOString();
        if (payload === null) {
          const failed = await this.deps.queue.transition(row.id, 'failed', {
            lastError: HUB_UNAVAILABLE,
          });
          if (failed !== null) {
            this.logger.warn(
              JSON.stringify({
                event: 'outbox_legacy_unrecoverable',
                download_id: row.id,
                attempt: 0,
                status: null,
                next_attempt_at: null,
                error: HUB_UNAVAILABLE,
              }),
            );
          }
          continue;
        }
        const rearmed = await this.deps.outbox.rearm({
          outboxId: randomUUID(),
          queueItemId: row.id,
          payload,
          origin: 'grab',
          at,
        });
        this.logger.warn(
          JSON.stringify({
            event: 'outbox_legacy_rearmed',
            download_id: rearmed.idempotencyKey,
            attempt: rearmed.attempts,
            status: null,
            next_attempt_at: rearmed.nextAttemptAt,
          }),
        );
      } catch (error) {
        this.logger.error(
          `outbox legacy reconcile failed for download ${row.id}: ${describe(error)}`,
        );
      }
    }
  }

  private async buildLegacyPayload(row: QueueItem): Promise<object | null> {
    if (this.deps.legacy === undefined) return null;
    if (row.magnet === null && row.torrentUrl === null) return null;
    const series = await this.deps.legacy.series.findById(row.seriesId);
    if (series === null) return null;
    const release =
      row.releaseId === null ? null : await this.deps.legacy.releases.findById(row.releaseId);
    const activeEpisodes = await activeEpisodesForHash(this.deps.queue, row.infoHash, row.season);
    return buildQueuedPayload(this.deps.config, row, release, series.titleRomaji, activeEpisodes);
  }

  /** Spec 59 extend/watch: refresh the frozen payload of a still-pending outbox row. */
  async refreshPendingPayload(queueItemId: string, payload: object): Promise<void> {
    const at = new Date(this.clock.now()).toISOString();
    await this.deps.outbox.refreshPendingPayload(queueItemId, payload, at);
  }

  onModuleDestroy(): void {
    this.closed = true;
    this.scheduleToken += 1;
    this.clearTimer();
  }

  async enqueueGrabAndAttempt(input: EnqueueGrabInput): Promise<QueueItem> {
    const at = new Date(this.clock.now()).toISOString();
    await this.deps.outbox.enqueueWithQueueItem(input.item, input.buildPayload, {
      outboxId: randomUUID(),
      origin: 'grab',
      at,
    });
    const item = await this.attemptThenSchedule(input.item.id);
    if (item === null) throw new Error(`queue item ${input.item.id} disappeared after enqueue`);
    return item;
  }

  async rearmAndAttempt(input: RearmAttemptInput): Promise<QueueItem | null> {
    const at = new Date(this.clock.now()).toISOString();
    const armed = await this.deps.outbox.rearmRetry({
      outboxId: randomUUID(),
      queueItemId: input.item.id,
      payload: input.payload,
      origin: input.origin ?? 'retry',
      at,
    });
    if (armed === null) return null;
    const item = await this.attemptThenSchedule(armed.item.id);
    return item ?? (await this.deps.queue.findById(armed.item.id)) ?? armed.item;
  }

  /** One attempt for a queue item; concurrent callers join the flight instead of double-posting. */
  attempt(queueItemId: string): Promise<QueueItem | null> {
    const running = this.inFlight.get(queueItemId);
    if (running !== undefined) return running;
    const flight = this.delivery
      .attempt(queueItemId, new Date(this.clock.now()).toISOString())
      .finally(() => {
        this.inFlight.delete(queueItemId);
      });
    this.inFlight.set(queueItemId, flight);
    return flight;
  }

  /** Recomputes the single timer after work was created, retried or cancelled on the rows. */
  async wake(): Promise<void> {
    if (this.closed) return;
    try {
      await this.scheduleNext();
    } catch (error) {
      this.logger.error(`outbox timer reschedule failed: ${describe(error)}`);
    }
  }

  /** Waits for the boot drain and every attempt currently in flight (tests' deterministic clock). */
  async whenIdle(): Promise<void> {
    await this.drainChain;
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight.values()]);
      await this.drainChain;
    }
  }

  private async attemptThenSchedule(queueItemId: string): Promise<QueueItem | null> {
    try {
      return await this.attempt(queueItemId);
    } finally {
      await this.wake();
    }
  }

  private runDrain(nowMs = this.clock.now()): Promise<void> {
    const next = this.drainChain.then(() => this.drainDue(nowMs));
    this.drainChain = next.catch((error: unknown) => {
      this.logger.error(`outbox drain failed: ${describe(error)}`);
    });
    return this.drainChain;
  }

  private async drainDue(nowMs: number): Promise<void> {
    const pending = await this.deps.outbox.listPending();
    for (const row of pending) {
      const dueAt = Date.parse(row.nextAttemptAt);
      if (!Number.isFinite(dueAt) || dueAt > nowMs) continue;
      try {
        await this.attempt(row.queueItemId);
      } catch (error) {
        this.logger.error(
          `outbox attempt for download ${row.idempotencyKey} threw: ${describe(error)}`,
        );
      }
    }
  }

  private async scheduleNext(): Promise<void> {
    const token = (this.scheduleToken += 1);
    if (this.closed) return;
    this.clearTimer();
    const pending = await this.deps.outbox.listPending();
    if (token !== this.scheduleToken || this.closed) return;
    const next = pending[0];
    if (next === undefined) return;
    const dueAt = Date.parse(next.nextAttemptAt);
    if (!Number.isFinite(dueAt)) {
      this.logger.warn(`outbox row ${next.id} has an invalid next_attempt_at`);
      return;
    }
    const delayMs = Math.max(0, dueAt - this.clock.now());
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      void this.runDrain().then(() => this.wake());
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
