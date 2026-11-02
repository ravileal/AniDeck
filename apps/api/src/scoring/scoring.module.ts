import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReleaseDescriptionsModule } from '../releases/release-descriptions.module.js';
import { ScoringController } from './scoring.controller.js';
import { ScoringService } from './scoring.service.js';

/**
 * The one global scoring profile (task T11.2).
 *
 * `DatabaseModule` gives the controller the settings row, the repositories and the raw series
 * patch read the preview needs. One module, one profile: there is deliberately no per-series
 * variant here — the series routes stay in `SeriesModule`.
 */
@Module({
  imports: [DatabaseModule, ReleaseDescriptionsModule],
  controllers: [ScoringController],
  providers: [ScoringService],
  exports: [ScoringService],
})
export class ScoringModule {}
