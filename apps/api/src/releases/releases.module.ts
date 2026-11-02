import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module.js';
import { DatabaseModule } from '../db/database.module.js';
import { ReleaseDescriptionsModule } from './release-descriptions.module.js';
import { ReleasesController } from './releases.controller.js';
import { releaseSearchProvider } from './releases.providers.js';
import { ReleasesService } from './releases.service.js';

/**
 * Release search feature module (task T9.1).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons. `AppConfigModule` is
 * global but imported explicitly so the module stands on its own in tests.
 */
@Module({
  imports: [DatabaseModule, AppConfigModule, ReleaseDescriptionsModule],
  controllers: [ReleasesController],
  providers: [ReleasesService, releaseSearchProvider],
  exports: [ReleasesService],
})
export class ReleasesModule {}
