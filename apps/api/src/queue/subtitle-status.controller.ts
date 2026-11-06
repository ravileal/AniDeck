import { Controller, Inject } from '@nestjs/common';
import { DeliveryVerifier, SubscriberController } from '@ravileal/anime-tracker-event-hub';
import type { AppTopic, DeliveryMeta, SubscriberResult } from '@ravileal/anime-tracker-event-hub';
import { QueueService } from './queue.service.js';
import type { SubtitleStatusPayload } from './queue.service.js';

/**
 * `POST /api/v1/events/subtitle.status` — the api's subtitle subscriber (task T26.1).
 *
 * The translator publishes one event per file it finished handling, on the same hub the downloads
 * already travel, and `infra/sandbox/events.json` subscribes this route to it. Until now the topic
 * had no consumer at all, which is why `QueueItemDTO.translation` was always `null`: nobody ever
 * heard the answer.
 *
 * The transport contract is the T4.1 base class's (numeric `X-Event-Hub-Event`, HMAC over the raw
 * body, 200 only after `handle` resolved); this subclass only hands the payload to the queue, which
 * resolves the file to a row and records the status.
 *
 * The route answers 200 even for a file the tracker never imported. The hub retries any non-2xx
 * forever, and a path that is not ours is not a failure it could ever fix by trying again.
 */

/**
 * `AppTopic` in the pinned SDK predates this subscriber (the topic exists in the hub topology, not
 * yet in the client's union), so the name is asserted here rather than widening a frozen package
 * from inside a feature module — the same call the airing subscriber makes.
 */
const SUBTITLE_STATUS_TOPIC = 'subtitle.status' as AppTopic;

@Controller('api/v1/events/subtitle.status')
export class SubtitleStatusController extends SubscriberController<SubtitleStatusPayload> {
  constructor(
    @Inject(DeliveryVerifier) verifier: DeliveryVerifier,
    @Inject(QueueService) private readonly queue: QueueService,
  ) {
    super(verifier, SUBTITLE_STATUS_TOPIC);
  }

  protected async handle(
    payload: SubtitleStatusPayload,
    _meta: DeliveryMeta,
  ): Promise<SubscriberResult> {
    return { ...(await this.queue.recordSubtitleStatus(payload ?? {})) };
  }
}
