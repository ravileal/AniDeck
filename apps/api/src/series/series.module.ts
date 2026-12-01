import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { DownloadsModule } from '../downloads/downloads.module.js';
import { PlayerModule } from '../player/player.module.js';
import { ProgressModule } from '../progress/progress.module.js';
import { ReleaseDescriptionsModule } from '../releases/release-descriptions.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { MetadataController } from './metadata.controller.js';
import { SeriesController } from './series.controller.js';
import { seriesScoringDepsProvider, seriesServiceDepsProvider } from './series.deps.providers.js';
import { aniListClientProvider, ANILIST_CLIENT } from './series.providers.js';
import { SeriesRefreshService } from './series.refresh.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';
import { translatorClientProvider } from './series.translation.js';

/**
 * Tracking list feature module (task T2.2). `DatabaseModule` is imported again even though
 * `AppModule` already does: Nest shares the module instance, so this is the same knex pool and the
 * same repository singletons, not a second connection. The event publisher comes from the global
 * `EventHubModule` (T4.1), `ReleasesModule` and `ReleaseDescriptionsModule` give the preview its one
 * search and one page reader (T14.3), the two `*DepsProvider` entries assemble the dependency
 * objects the services take (W8a), and `PlayerModule` shares the T47 verdict store per process.
 */
@Module({
  imports: [
    DatabaseModule,
    DownloadsModule,
    PlayerModule,
    ProgressModule,
    ReleaseDescriptionsModule,
    ReleasesModule,
  ],
  controllers: [SeriesController, MetadataController],
  providers: [
    seriesServiceDepsProvider,
    seriesScoringDepsProvider,
    SeriesService,
    SeriesRefreshService,
    SeriesScoringService,
    aniListClientProvider,
    translatorClientProvider,
  ],
  exports: [SeriesService, ANILIST_CLIENT],
})
export class SeriesModule {}
