import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReleaseDescriptionsModule } from '../releases/release-descriptions.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { ScoringController } from './scoring.controller.js';
import { ScoringService } from './scoring.service.js';

/**
 * The one global scoring profile (task T11.2).
 *
 * `DatabaseModule` gives the controller the settings row, the repositories and the raw series
 * patch read the preview needs. `ReleasesModule` gives the preview the one search pipeline it may
 * run for a series with no stored row (T14.3) — the same one `?refresh=true` uses. One module, one
 * profile: there is deliberately no per-series variant here — the series routes stay in
 * `SeriesModule`.
 */
@Module({
  imports: [DatabaseModule, ReleaseDescriptionsModule, ReleasesModule],
  controllers: [ScoringController],
  providers: [ScoringService],
  exports: [ScoringService],
})
export class ScoringModule {}
