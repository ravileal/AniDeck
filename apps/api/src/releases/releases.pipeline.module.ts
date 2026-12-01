import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReleaseDescriptionsModule } from './release-descriptions.module.js';
import { CoverageReader } from './releases.coverage.read.js';
import { ReleaseFeed } from './releases.feed.js';
import { ReleaseProfiles } from './releases.profile.js';
import { releaseSearchProvider } from './releases.providers.js';
import { ReleaseRefresher } from './releases.refresh.js';
import { ReleaseRepricer } from './releases.reprice.js';

/**
 * The pipeline `ReleasesService` delegates to (T9.1, T18.6, T20.1): the effective profile, the
 * indexer search, the pricing of stored rows, the served feed and the coverage projection.
 *
 * They are providers of their own module so `ReleasesModule` stays what its name says — the routes,
 * one controller and one service — and so a spec can wire the pipeline with the fakes it already
 * has. The search port is provided here because the refresher is its only consumer below the
 * service.
 */
@Module({
  imports: [DatabaseModule, ReleaseDescriptionsModule],
  providers: [
    releaseSearchProvider,
    ReleaseProfiles,
    ReleaseRefresher,
    ReleaseRepricer,
    ReleaseFeed,
    CoverageReader,
  ],
  exports: [ReleaseProfiles, ReleaseRefresher, ReleaseRepricer, ReleaseFeed, CoverageReader],
})
export class ReleasesPipelineModule {}
