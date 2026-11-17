import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { DownloadsModule } from '../downloads/downloads.module.js';
import { PlayerModule } from '../player/player.module.js';
import { ProgressModule } from '../progress/progress.module.js';
import { ReleaseDescriptionsModule } from '../releases/release-descriptions.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { MetadataController } from './metadata.controller.js';
import { SeriesController } from './series.controller.js';
import { aniListClientProvider, ANILIST_CLIENT } from './series.providers.js';
import { SeriesRefreshService } from './series.refresh.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';
import { translatorClientProvider } from './series.translation.js';

/**
 * Tracking list feature module (task T2.2).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons, not a second
 * connection. The event publisher comes from the global `EventHubModule` (T4.1). `ReleasesModule`
 * gives the series preview the release search a series with no stored row runs once (T14.3), and
 * `ReleaseDescriptionsModule` gives it the one page reader the preview shares with the refresh — the
 * same cache and cap, never a second client behind the same table (T14.1/T15.2).
 */
@Module({
  imports: [
    DatabaseModule,
    DownloadsModule,
    // T47: the episode list reads the last player verdict of each file (and the delete forgets it),
    // so the series feature and the player share one verdict store per process.
    PlayerModule,
    ProgressModule,
    ReleaseDescriptionsModule,
    ReleasesModule,
  ],
  controllers: [SeriesController, MetadataController],
  providers: [
    SeriesService,
    SeriesRefreshService,
    SeriesScoringService,
    aniListClientProvider,
    translatorClientProvider,
  ],
  exports: [SeriesService, ANILIST_CLIENT],
})
export class SeriesModule {}
