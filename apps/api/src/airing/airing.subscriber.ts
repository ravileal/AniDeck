import { Controller, Inject } from '@nestjs/common';
import { DeliveryVerifier, SubscriberController } from '@ravileal/anime-tracker-event-hub';
import type { AppTopic, DeliveryMeta, SubscriberResult } from '@ravileal/anime-tracker-event-hub';
import { AiringScanService } from './airing.service.js';

/**
 * `POST /api/v1/events/airing.scan` — the api's side of the hub activity (task T10.2).
 *
 * The hub owns the clock: its `airing-scan` activity publishes `airing.scan` every 30 minutes and
 * delivers it here as an ordinary HMAC-signed webhook, exactly like `download.completed`. The
 * payload (`{"reason":"schedule"}`) is informational and ignored — the run reads the database.
 */

/** Payload the hub activity publishes; every field is informational. */
export interface AiringScanPayload {
  reason?: string;
}

/**
 * `AppTopic` in the pinned SDK predates the scheduled scan (the topic exists in the hub 1.4.0
 * topology, not yet in the client's union), so the name is asserted here rather than widening a
 * frozen package from inside a feature module.
 */
const AIRING_SCAN_TOPIC = 'airing.scan' as AppTopic;

@Controller('api/v1/events/airing.scan')
export class AiringSubscriber extends SubscriberController<AiringScanPayload> {
  constructor(
    @Inject(DeliveryVerifier) verifier: DeliveryVerifier,
    @Inject(AiringScanService) private readonly scan: AiringScanService,
  ) {
    super(verifier, AIRING_SCAN_TOPIC);
  }

  protected async handle(
    _payload: AiringScanPayload,
    _meta: DeliveryMeta,
  ): Promise<SubscriberResult> {
    // The counters are the delivery result, and they are returned even when some series failed: the
    // hub retries any non-2xx forever, and one unreachable AniList entry is not a delivery failure.
    // Programmer errors are not caught here — only the per-series failures are swallowed, in the
    // service.
    return { ...(await this.scan.run()) };
  }
}
