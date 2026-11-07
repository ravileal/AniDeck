import { Controller, Inject } from '@nestjs/common';
import { DeliveryVerifier, SubscriberController } from '@ravileal/anime-tracker-event-hub';
import type { AppTopic, DeliveryMeta, SubscriberResult } from '@ravileal/anime-tracker-event-hub';
import { TorrentWatchdogService } from './torrent-watchdog.service.js';

/**
 * `POST /api/v1/events/torrent.watchdog.tick` — the watchdog's clock, delivered by the hub (T28.5).
 *
 * The hub's `torrent-watchdog-tick` activity publishes this every 60 s while it is active, and the
 * api pauses the activity as soon as a pass finds nothing in flight, so the tick exists exactly
 * while there is a torrent worth probing. The payload (`{"reason":"schedule"}`) is informational:
 * the pass reads the database, never the event.
 *
 * The delivery answer is the pass counters, which is what the hub dashboard shows for the run. A
 * pass that was skipped (another one still probing) answers 200 on purpose — a hub retry must not
 * become a second probe of the same row.
 */

/** Payload the hub activity publishes; every field is informational. */
export interface TorrentWatchdogTickPayload {
  reason?: string;
}

/**
 * `AppTopic` in the pinned SDK predates this clock (the topic exists in the hub topology, not yet in
 * the client's union) — the same assertion `airing.scan` uses rather than widening a frozen package.
 */
const TORRENT_WATCHDOG_TOPIC = 'torrent.watchdog.tick' as AppTopic;

@Controller('api/v1/events/torrent.watchdog.tick')
export class TorrentWatchdogSubscriber extends SubscriberController<TorrentWatchdogTickPayload> {
  constructor(
    @Inject(DeliveryVerifier) verifier: DeliveryVerifier,
    @Inject(TorrentWatchdogService) private readonly watchdog: TorrentWatchdogService,
  ) {
    super(verifier, TORRENT_WATCHDOG_TOPIC);
  }

  protected async handle(
    _payload: TorrentWatchdogTickPayload,
    _meta: DeliveryMeta,
  ): Promise<SubscriberResult> {
    return { ...(await this.watchdog.tick()) };
  }
}
