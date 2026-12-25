import type { Logger } from '@nestjs/common';
import type { AppTopic, EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { TranslationJob } from '../db/types.js';
import type { SubtitleStatusPayload } from '../queue/queue.contracts.js';

/** The narrow recorder port `QueueEventService.recordSubtitleStatus` satisfies. */
export interface SubtitleStatusRecorder {
  recordSubtitleStatus(payload: SubtitleStatusPayload): Promise<unknown>;
}

export interface TranslationStatusDeps {
  readonly publisher: EventPublisherPort | null;
  readonly queueEvents: SubtitleStatusRecorder | null;
  readonly secret: string;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
}

export interface StatusExtras {
  seconds?: number | null;
  tvdbId?: number | null;
  idempotencyKey?: string;
}

const SUBTITLE_STATUS_TOPIC = 'subtitle.status' as AppTopic;

export const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const redactSecret = (secret: string, message: string): string =>
  secret === '' ? message : message.split(secret).join('[redacted]');

export const mapJobStatusToSubtitle = (status: string): string => {
  switch (status) {
    case 'done':
      return 'ok';
    case 'skipped':
      return 'skipped';
    case 'deferred':
      return 'deferred';
    case 'failed':
      return 'failure';
    default:
      return status;
  }
};

/**
 * Publishes `subtitle.status` to the hub and records it locally, best effort. A hub failure logs
 * and never undoes the local transition; the configured callback token is redacted from every log.
 */
export class TranslationStatus {
  constructor(private readonly deps: TranslationStatusDeps) {}

  private safe(message: string): string {
    return redactSecret(this.deps.secret, message);
  }

  async publish(
    job: Pick<TranslationJob, 'id' | 'path'>,
    status: string,
    reason: string | null,
    extras: StatusExtras = {},
  ): Promise<void> {
    if (this.deps.publisher === null) return;
    const payload: Record<string, unknown> = {
      event: 'translation',
      source: 'anideck',
      status,
      file: job.path,
      path: job.path,
      reason,
    };
    if (extras.seconds !== undefined) payload['seconds'] = extras.seconds;
    if (extras.tvdbId !== undefined) payload['tvdb_id'] = extras.tvdbId;
    const key = extras.idempotencyKey ?? `translation:${job.id}:${status}`;
    try {
      await this.deps.publisher.publish(SUBTITLE_STATUS_TOPIC, payload, { idempotencyKey: key });
    } catch (error) {
      this.deps.logger.error(
        this.safe(`could not publish subtitle.status (${key}): ${describeError(error)}`),
      );
    }
  }

  async record(
    job: Pick<TranslationJob, 'id' | 'path'>,
    status: string,
    reason: string | null,
    extras: StatusExtras = {},
  ): Promise<void> {
    if (this.deps.queueEvents === null) return;
    try {
      await this.deps.queueEvents.recordSubtitleStatus({
        status,
        file: job.path,
        path: job.path,
        reason,
        seconds: extras.seconds ?? null,
        tvdb_id: extras.tvdbId ?? null,
      });
    } catch (error) {
      this.deps.logger.warn(
        this.safe(`could not record subtitle status for ${job.id}: ${describeError(error)}`),
      );
    }
  }
}
