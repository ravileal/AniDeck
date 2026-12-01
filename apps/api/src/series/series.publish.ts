import type { Logger } from '@nestjs/common';
import type { AppTopic, EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { describe } from './series.errors.js';

/** One best-effort hub publish: what goes out and the key that makes a retry idempotent. */
export interface PublishRequest<T> {
  topic: AppTopic;
  payload: T;
  idempotencyKey: string;
}

/**
 * Best-effort publish: the write is already durable, so a hub outage must not turn a successful
 * add/delete into a 5xx (documented v1 decision, task T2.2 requirement). The failure is logged and
 * swallowed; the caller's answer stands.
 */
export const publishBestEffort = async <T>(
  publisher: EventPublisherPort,
  logger: Logger,
  request: PublishRequest<T>,
): Promise<void> => {
  try {
    await publisher.publish(request.topic, request.payload, {
      idempotencyKey: request.idempotencyKey,
    });
  } catch (error) {
    logger.error(
      `could not publish ${request.topic} (${request.idempotencyKey}): ${describe(error)}`,
    );
  }
};
