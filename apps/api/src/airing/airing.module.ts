import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { grabProviders } from '../queue/grab.providers.js';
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
 * `ReleasesModule` exports the search-and-persist service the policy reads. The grab comes from
 * `grabProviders`, as in the other modules: `GrabService`'s one `GrabDeps` argument is an interface
 * Nest cannot resolve by type, so only that list supplies the database, publisher, config and hub
 * clock (`WatchdogClockModule`, imported for the same reason as the repositories). The instance is
 * stateless, so a second one writes through the same repositories and publisher, not a second path.
 */
@Module({
  imports: [DatabaseModule, SeriesModule, ReleasesModule, WatchdogClockModule],
  controllers: [AiringController, AiringSubscriber],
  providers: [AiringScanService, AiringGrabService, ...grabProviders],
  exports: [AiringScanService],
})
export class AiringModule {}
