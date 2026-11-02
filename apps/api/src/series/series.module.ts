import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { DownloadsModule } from '../downloads/downloads.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { MetadataController } from './metadata.controller.js';
import { SeriesController } from './series.controller.js';
import { aniListClientProvider, ANILIST_CLIENT } from './series.providers.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';

/**
 * Tracking list feature module (task T2.2).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons, not a second
 * connection. The event publisher comes from the global `EventHubModule` (T4.1). `ReleasesModule`
 * gives the series preview the release search a series with no stored row runs once (T14.3).
 */
@Module({
  imports: [DatabaseModule, DownloadsModule, ReleasesModule],
  controllers: [SeriesController, MetadataController],
  providers: [SeriesService, SeriesScoringService, aniListClientProvider],
  exports: [SeriesService, ANILIST_CLIENT],
})
export class SeriesModule {}
