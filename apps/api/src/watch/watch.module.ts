import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { PlayerModule } from '../player/player.module.js';
import { GrabService } from '../queue/grab.service.js';
import { WatchdogClockModule } from '../queue/watchdog-clock.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { SeriesModule } from '../series/series.module.js';
import { EpisodeWatchController } from './watch.controller.js';
import { WatchService } from './watch.service.js';

/**
 * "Assistir enquanto baixa" feature module (T37 F5).
 *
 * It is a thin composition of what already exists: the episode list and its rules come from
 * `SeriesModule` (one season per series, synthetic rows and all), the release search from
 * `ReleasesModule` (the same refresh the desktop uses), the grab from `GrabService` and the answer
 * from `PlayerModule`. Nothing here re-implements a download decision — a second selection rule for
 * the TV would be exactly the kind of drift the shared `series.selection.ts` exists to prevent.
 *
 * `GrabService` is provided here as well as in `AppModule` and `DownloadsModule`: it is a stateless
 * class that writes through the shared repositories and publisher, so a third instance is not a
 * third publish path.
 */
@Module({
  imports: [DatabaseModule, SeriesModule, ReleasesModule, PlayerModule, WatchdogClockModule],
  controllers: [EpisodeWatchController],
  providers: [WatchService, GrabService],
})
export class WatchModule {}
