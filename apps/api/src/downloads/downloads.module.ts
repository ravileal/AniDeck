import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { grabProviders } from '../queue/grab.providers.js';
import { WatchdogClockModule } from '../queue/watchdog-clock.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { DownloadAllController } from './download-all.controller.js';
import { downloadAllProviders } from './download-all.providers.js';
import { DownloadAllService } from './download-all.service.js';

/**
 * Automatic downloads feature module (task T9.18).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons. `ReleasesModule`
 * exports the search-and-persist service the bulk download reuses. `GrabService` is provided here
 * as well as in `AppModule`: it is stateless, so a second instance is not a second publish path —
 * and both services come from their wiring files, so no port is listed twice with a different shape.
 */
@Module({
  imports: [DatabaseModule, ReleasesModule, WatchdogClockModule],
  controllers: [DownloadAllController],
  providers: [...downloadAllProviders, ...grabProviders],
  exports: [DownloadAllService],
})
export class DownloadsModule {}
