import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { GrabService } from '../queue/grab.service.js';
import { WatchdogClockModule } from '../queue/watchdog-clock.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { SeriesModule } from '../series/series.module.js';
import { AiringController } from './airing.controller.js';
import { AiringGrabService } from './airing.grab.js';
import { AiringScanService } from './airing.service.js';
import { AiringSubscriber } from './airing.subscriber.js';

/**
 * Scheduled airing scan feature module (tasks T10.2 and T10.5).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons. `SeriesModule` is
 * imported for `ANILIST_CLIENT` only — the scan must pace through the *same* AniList client, cache
 * included, as the add and the metadata routes. The hub subscriber base resolves `DeliveryVerifier`
 * from the global `EventHubModule` (T4.1).
 *
 * `ReleasesModule` exports the search-and-persist service the policy reads. `GrabService` is
 * provided here as well as in `AppModule` (and in `DownloadsModule`): it is a stateless class that
 * writes through the shared repositories and publisher, so a second instance is not a second
 * publish path — the scan queues exactly like the button does. Its hub clock (T28.5) comes from
 * `WatchdogClockModule`, imported here for the same reason the repositories are.
 */
@Module({
  imports: [DatabaseModule, SeriesModule, ReleasesModule, WatchdogClockModule],
  controllers: [AiringController, AiringSubscriber],
  providers: [AiringScanService, AiringGrabService, GrabService],
  exports: [AiringScanService],
})
export class AiringModule {}
