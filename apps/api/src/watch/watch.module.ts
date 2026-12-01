import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { PlayerModule } from '../player/player.module.js';
import { grabProviders } from '../queue/grab.providers.js';
import { WatchdogClockModule } from '../queue/watchdog-clock.module.js';
import { ReleasesModule } from '../releases/releases.module.js';
import { SeriesModule } from '../series/series.module.js';
import { EpisodeWatchController } from './watch.controller.js';
import { WatchPreparer } from './watch.preparer.js';
import { watchProviders } from './watch.providers.js';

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
 *
 * `WatchPreparer` is the part that outlives the request (T71): it runs the player add and the
 * playback resolution after the 202 is sent, and records the outcome on the queue row. It lives in
 * this module so the route, its controller and the background half are one deployable unit.
 */
@Module({
  imports: [DatabaseModule, SeriesModule, ReleasesModule, PlayerModule, WatchdogClockModule],
  controllers: [EpisodeWatchController],
  providers: [WatchPreparer, ...grabProviders, ...watchProviders],
})
export class WatchModule {}
