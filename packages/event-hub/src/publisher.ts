import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventHubError } from '@ravileal/event-hub';
import type { EventHubClient } from '@ravileal/event-hub';
import type { EventHubOptions } from './options.js';
import { EVENT_HUB_CLIENT, EVENT_HUB_OPTIONS } from './tokens.js';
import type { AppTopic, EventPublisherPort, PublishOptions, PublishResult } from './types.js';

/** Statuses the hub returns for an accepted event: 202 fresh, 200 already-known idempotency key. */
const ACCEPTED_STATUSES = new Set([200, 202]);

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Publishes app events to the hub (task T4.1).
 *
 * Behaviour that the rest of the app relies on:
 * - 202 and 200 are both success (the second is the hub's idempotent duplicate answer);
 * - one retry on a *network* error (ECONNREFUSED / DNS / reset), not on an HTTP error;
 * - a hub outage never throws by default: it is logged and returns `{eventId:null, status:0}` so
 *   the caller can keep the queue row in `queued` and republish later (T4.2);
 * - `strict: true` turns the outage into a rejection for callers that must not lose the event.
 */
@Injectable()
export class EventPublisher implements EventPublisherPort {
  private readonly logger = new Logger(EventPublisher.name);

  constructor(
    @Inject(EVENT_HUB_CLIENT) private readonly client: EventHubClient,
    @Inject(EVENT_HUB_OPTIONS) private readonly options: EventHubOptions,
  ) {}

  async publish<T>(topic: AppTopic, payload: T, options: PublishOptions): Promise<PublishResult> {
    try {
      return await this.send(topic, payload, options);
    } catch (error) {
      if (!this.isNetworkError(error)) return this.fail(topic, error);

      this.logger.warn(
        `event-hub unreachable publishing ${topic} (${describe(error)}); retrying once`,
      );
      try {
        return await this.send(topic, payload, options);
      } catch (retryError) {
        return this.fail(topic, retryError);
      }
    }
  }

  private async send<T>(
    topic: AppTopic,
    payload: T,
    options: PublishOptions,
  ): Promise<PublishResult> {
    const { status, data } = await this.client.publishEvent(topic, payload, {
      idempotencyKey: options.idempotencyKey,
    });

    if (!ACCEPTED_STATUSES.has(status)) {
      this.logger.warn(`event-hub answered ${status} for ${topic}; treating the event as rejected`);
      return { eventId: null, status };
    }

    return { eventId: typeof data?.id === 'number' ? data.id : null, status };
  }

  /** An HTTP rejection is deliberate; anything else thrown by fetch is a transport failure. */
  private isNetworkError(error: unknown): boolean {
    return !(error instanceof EventHubError);
  }

  private fail(topic: AppTopic, error: unknown): PublishResult {
    if (this.options.strict) throw error;

    const status = error instanceof EventHubError ? error.status : 0;
    this.logger.error(
      `event-hub publish failed for ${topic} (${describe(error)}); returning eventId null`,
    );
    return { eventId: null, status };
  }
}
