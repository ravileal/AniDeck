import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { SeriesModule } from '../series/series.module.js';
import { AiringController } from './airing.controller.js';
import { AiringScanService } from './airing.service.js';
import { AiringSubscriber } from './airing.subscriber.js';

/**
 * Scheduled airing scan feature module (task T10.2).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons. `SeriesModule` is
 * imported for `ANILIST_CLIENT` only — the scan must pace through the *same* AniList client, cache
 * included, as the add and the metadata routes. The hub subscriber base resolves `DeliveryVerifier`
 * from the global `EventHubModule` (T4.1).
 */
@Module({
  imports: [DatabaseModule, SeriesModule],
  controllers: [AiringController, AiringSubscriber],
  providers: [AiringScanService],
  exports: [AiringScanService],
})
export class AiringModule {}
