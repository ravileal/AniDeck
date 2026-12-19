import { Logger } from '@nestjs/common';
import type { EventPublisherPort, PublishResult } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { OutboxRepository, QueueRepository } from '../db/ports.js';
import type { OutboxItem, QueueItem } from '../db/types.js';
import type { EpisodeGrabbedPayload } from './dto/grab.events.js';
import { HUB_UNAVAILABLE } from './grab.helpers.js';
import {
  classifyOutboxResult,
  HUB_REJECTED,
  MAX_ATTEMPTS_EXHAUSTED,
  outboxBackoffMs,
} from './outbox.policy.js';

export interface OutboxDeliveryDeps {
  readonly outbox: OutboxRepository;
  readonly queue: QueueRepository;
  readonly publisher: EventPublisherPort;
  readonly config: AppConfig;
}

interface GrabbedFields {
  readonly title: string;
  readonly seriesId: number;
  readonly season: number;
  readonly episodes: number[];
}

/**
 * One delivery motion of the durable outbox (spec 59): re-read the queue row, publish the frozen
 * payload with its stable idempotency key, then apply the ack or the classified failure to both
 * rows. Single-flight and timers belong to `OutboxService`.
 */
export class OutboxDelivery {
  private readonly logger = new Logger(OutboxDelivery.name);

  constructor(private readonly deps: OutboxDeliveryDeps) {}

  async attempt(queueItemId: string, at: string): Promise<QueueItem | null> {
    const outbox = await this.deps.outbox.findByQueueItemId(queueItemId);
    if (outbox === null || outbox.state !== 'pending') return this.deps.queue.findById(queueItemId);

    const item = await this.deps.queue.findById(queueItemId);
    if (item === null) return null;
    if (item.state === 'cancelled') {
      await this.deps.outbox.markCancelled(outbox.id, at);
      return item;
    }

    const result = await this.publishQueued(outbox);
    const verdict = classifyOutboxResult(result);
    if (verdict.kind === 'delivered')
      return this.complete(outbox, verdict.eventId, verdict.status, at);
    if (verdict.kind === 'permanent')
      return this.permanentFailure(outbox, item, verdict.status, at);
    return this.retryableFailure(outbox, item, verdict.status, at);
  }

  private async publishQueued(outbox: OutboxItem): Promise<PublishResult> {
    try {
      return await this.deps.publisher.publish('download.queued', outbox.payload, {
        idempotencyKey: outbox.idempotencyKey,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(this.logger.warn.bind(this.logger), 'outbox_publish_failed', outbox, {
        attempt: outbox.attempts + 1,
        status: 0,
        nextAttemptAt: null,
        error: message,
      });
      return { eventId: null, status: 0 };
    }
  }

  private async complete(
    outbox: OutboxItem,
    eventId: number,
    status: number,
    at: string,
  ): Promise<QueueItem | null> {
    const targetState = outbox.origin === 'grab' ? 'published' : 'queued';
    const acknowledged = await this.deps.outbox.acknowledge({
      id: outbox.id,
      queueItemId: outbox.queueItemId,
      eventId,
      targetState,
      status,
      at,
    });
    if (acknowledged === null) return this.deps.queue.findById(outbox.queueItemId);

    this.log(this.logger.log.bind(this.logger), 'outbox_delivered', outbox, {
      attempt: outbox.attempts,
      status,
      eventId,
      nextAttemptAt: null,
    });
    if (outbox.origin !== 'grab') return acknowledged.item;
    return this.publishGrabbed(outbox, acknowledged.item);
  }

  private async publishGrabbed(outbox: OutboxItem, item: QueueItem): Promise<QueueItem | null> {
    // Spec 59/I-1: the ack already committed `published`; a cancel that landed since must win, so
    // re-read before publishing `episode.grabbed` and abandon the audit when the row moved.
    const current = await this.deps.queue.findById(item.id);
    if (current === null || current.state !== 'published') return current;
    const grabbed = await this.publishGrabbedBestEffort(outbox, current);
    // Conditional audit: only a row still `published` gets the `published → published` event row,
    // so a cancel during the publish can never be rewritten back to `published`.
    const updated = await this.deps.queue.transitionFrom(current.id, 'published', 'published', {
      eventId: grabbed.eventId,
      lastError: grabbed.eventId === null ? HUB_UNAVAILABLE : null,
    });
    return updated ?? (await this.deps.queue.findById(current.id));
  }

  private async publishGrabbedBestEffort(
    outbox: OutboxItem,
    item: QueueItem,
  ): Promise<PublishResult> {
    try {
      return await this.deps.publisher.publish(
        'episode.grabbed',
        this.grabbedPayload(outbox, item),
        { idempotencyKey: `${outbox.idempotencyKey}:grabbed` },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`could not publish episode.grabbed for download ${item.id}: ${message}`);
      return { eventId: null, status: 0 };
    }
  }

  private grabbedPayload(outbox: OutboxItem, item: QueueItem): EpisodeGrabbedPayload {
    const fields = grabbedFields(outbox, item);
    return {
      event: 'Grab',
      title: fields.title,
      series_id: fields.seriesId,
      season: fields.season,
      episodes: fields.episodes,
      download_id: item.id,
      path: null,
    };
  }

  private async retryableFailure(
    outbox: OutboxItem,
    item: QueueItem,
    status: number,
    at: string,
  ): Promise<QueueItem | null> {
    const attempts = outbox.attempts + 1;
    if (attempts >= this.deps.config.outboxMaxAttempts) {
      await this.deps.outbox.failExhausted({
        id: outbox.id,
        queueItemId: item.id,
        attempts,
        lastStatus: status,
        lastError: MAX_ATTEMPTS_EXHAUSTED,
        queueLastError: HUB_UNAVAILABLE,
        at,
      });
      this.logFailure(outbox, attempts, status, at, MAX_ATTEMPTS_EXHAUSTED);
      return this.deps.queue.findById(item.id);
    }

    const delay = outboxBackoffMs(
      attempts,
      this.deps.config.outboxRetryBaseMs,
      this.deps.config.outboxRetryMaxMs,
    );
    const nextAttemptAt = new Date(Date.parse(at) + delay).toISOString();
    const queueAudit =
      outbox.attempts === 0 ? { queueItemId: item.id, lastError: HUB_UNAVAILABLE } : null;
    await this.deps.outbox.recordPendingFailure({
      id: outbox.id,
      attempts,
      lastStatus: status,
      lastError: HUB_UNAVAILABLE,
      nextAttemptAt,
      at,
      queueAudit,
    });
    this.logFailure(outbox, attempts, status, nextAttemptAt, HUB_UNAVAILABLE);
    return this.deps.queue.findById(item.id);
  }

  private async permanentFailure(
    outbox: OutboxItem,
    item: QueueItem,
    status: number,
    at: string,
  ): Promise<QueueItem | null> {
    const attempts = outbox.attempts + 1;
    await this.deps.outbox.failPermanent({
      id: outbox.id,
      queueItemId: item.id,
      attempts,
      lastStatus: status,
      lastError: HUB_REJECTED,
      queueLastError: HUB_REJECTED,
      at,
    });
    this.logFailure(outbox, attempts, status, at, HUB_REJECTED);
    return this.deps.queue.findById(item.id);
  }

  private logFailure(
    outbox: OutboxItem,
    attempt: number,
    status: number,
    nextAttemptAt: string,
    error: string,
  ): void {
    this.log(this.logger.warn.bind(this.logger), 'outbox_attempt_failed', outbox, {
      attempt,
      status,
      nextAttemptAt,
      error,
    });
  }

  private log(
    write: (message: string) => void,
    event: string,
    outbox: OutboxItem,
    fields: {
      attempt: number;
      status: number;
      nextAttemptAt: string | null;
      eventId?: number;
      error?: string;
    },
  ): void {
    write(
      JSON.stringify({
        event,
        download_id: outbox.idempotencyKey,
        attempt: fields.attempt,
        status: fields.status,
        next_attempt_at: fields.nextAttemptAt,
        ...(fields.eventId === undefined ? {} : { event_id: fields.eventId }),
        ...(fields.error === undefined ? {} : { error: fields.error }),
      }),
    );
  }
}

/** Reads the series/episodes fields the frozen `download.queued` carries, degrading safely. */
const grabbedFields = (outbox: OutboxItem, item: QueueItem): GrabbedFields => {
  const payload = outbox.payload;
  const episodes = Array.isArray(payload.episodes)
    ? payload.episodes.filter((value): value is number => typeof value === 'number')
    : item.episodes;
  return {
    title: typeof payload.series_title === 'string' ? payload.series_title : '',
    seriesId: typeof payload.series_id === 'number' ? payload.series_id : item.seriesId,
    season: typeof payload.season === 'number' ? payload.season : item.season,
    episodes,
  };
};
