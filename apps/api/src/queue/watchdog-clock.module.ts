import { Module } from '@nestjs/common';
import { HubActivityClient } from '../common/hub-activity.client.js';
import { HUB_ACTIVITY_PORT } from '../common/hub-activity.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/**
 * The watchdog's hub clock, as a module of its own (T28.5).
 *
 * Two feature modules inject `TorrentWatchdogClock`: `AppModule` (the watchdog and the retry path)
 * and `DownloadsModule` (its own `GrabService` instance, which wakes the clock on every grab). Nest
 * resolves a provider per module, so the alternative was to duplicate the port wiring in both —
 * exactly the kind of second copy that drifts. `AppConfigModule` is global, so this module only owns
 * the HTTP port and the clock itself.
 */
@Module({
  providers: [{ provide: HUB_ACTIVITY_PORT, useClass: HubActivityClient }, TorrentWatchdogClock],
  exports: [TorrentWatchdogClock],
})
export class WatchdogClockModule {}
