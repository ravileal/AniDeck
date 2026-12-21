import { Global, Module } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { DatabaseModule } from '../db/database.module.js';
import {
  OUTBOX_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  OutboxRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import { OUTBOX_CLOCK, OutboxService, SYSTEM_OUTBOX_CLOCK } from './outbox.service.js';
import type { OutboxClock } from './outbox.service.js';

/**
 * Spec 59: one app-wide `OutboxService` (one timer, one single-flight map), exported globally so
 * the grab providers in the feature modules share the same drain instead of a second path.
 */
@Global()
@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: OUTBOX_CLOCK, useValue: SYSTEM_OUTBOX_CLOCK },
    {
      provide: OutboxService,
      inject: [
        OUTBOX_REPOSITORY,
        QUEUE_REPOSITORY,
        EVENT_PUBLISHER,
        APP_CONFIG,
        OUTBOX_CLOCK,
        RELEASE_REPOSITORY,
        SERIES_REPOSITORY,
      ],
      useFactory: (
        outbox: OutboxRepository,
        queue: QueueRepository,
        publisher: EventPublisherPort,
        config: AppConfig,
        clock: OutboxClock,
        releases: ReleaseRepository,
        series: SeriesRepository,
      ): OutboxService =>
        new OutboxService({
          outbox,
          queue,
          publisher,
          config,
          clock,
          legacy: { releases, series },
        }),
    },
  ],
  exports: [OutboxService, OUTBOX_CLOCK],
})
export class OutboxModule {}
