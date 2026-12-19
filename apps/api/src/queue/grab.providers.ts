/**
 * `GrabService` wiring, shared by the three modules that provide a grab (root, watch, downloads).
 *
 * A grab holds one instance per module today (it is stateless: every write goes through the shared
 * repositories and publisher), so the port list lives here instead of being copied three times.
 */
import type { Provider } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { DATABASE_CONTEXT } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import { GrabService } from './grab.service.js';
import { OutboxService } from './outbox.service.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

export const grabProviders: Provider[] = [
  {
    provide: GrabService,
    inject: [DATABASE_CONTEXT, EVENT_PUBLISHER, TorrentWatchdogClock, APP_CONFIG, OutboxService],
    useFactory: (
      database: DatabaseContext,
      publisher: EventPublisherPort,
      clock: TorrentWatchdogClock,
      config: AppConfig,
      outbox: OutboxService,
    ): GrabService => new GrabService({ database, publisher, clock, config, outbox }),
  },
];
