import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module.js';
import { DatabaseModule } from '../db/database.module.js';
import { ReleasesController } from './releases.controller.js';
import { ReleasesPipelineModule } from './releases.pipeline.module.js';
import { ReleasesService } from './releases.service.js';

/**
 * Release routes (task T9.1): the controller and the service that orders its calls.
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repositories. `AppConfigModule` is global
 * but imported explicitly so the module stands on its own in tests; the work the service delegates
 * to is provided by `ReleasesPipelineModule`.
 */
@Module({
  imports: [DatabaseModule, AppConfigModule, ReleasesPipelineModule],
  controllers: [ReleasesController],
  providers: [ReleasesService],
  exports: [ReleasesService],
})
export class ReleasesModule {}
