import { Controller, Inject } from '@nestjs/common';
import { DeliveryVerifier, SubscriberController } from '@ravileal/anime-tracker-event-hub';
import type { DeliveryMeta, SubscriberResult } from '@ravileal/anime-tracker-event-hub';
import type { DownloadCompletedPayload } from './importer.port.js';
import { QueueService } from './queue.service.js';

/**
 * `POST /api/v1/events/download.completed` — the api's hub subscriber (task T4.3).
 *
 * The T4.1 base class owns the transport contract: numeric `X-Event-Hub-Event` (400 otherwise),
 * HMAC verification over the raw body (401 when `HUB_SUBSCRIBER_SECRET` is set), and 200 only after
 * `handle` resolved. This subclass owns exactly one thing: handing the payload to the queue, which
 * resolves the item, runs the importer port and moves the state machine.
 *
 * The route answers 200 for an unknown download on purpose (the hub retries non-2xx forever for a
 * torrent that is not ours) and is idempotent on repeated deliveries.
 */
@Controller('api/v1/events/download.completed')
export class DownloadCompletedController extends SubscriberController<DownloadCompletedPayload> {
  constructor(
    @Inject(DeliveryVerifier) verifier: DeliveryVerifier,
    @Inject(QueueService) private readonly queue: QueueService,
  ) {
    super(verifier, 'download.completed');
  }

  protected async handle(
    payload: DownloadCompletedPayload,
    _meta: DeliveryMeta,
  ): Promise<SubscriberResult> {
    return this.queue.complete(payload ?? {});
  }
}
