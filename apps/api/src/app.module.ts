import { Module, RequestMethod } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { EventHubModule } from '@ravileal/anideck-event-hub';
import { AiringModule } from './airing/airing.module.js';
import { HubCommandClient } from './common/hub-command.client.js';
import { HUB_COMMAND_PORT } from './common/hub-command.port.js';
import { ConfigController } from './config/config.controller.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './db/database.module.js';
import { DownloadsModule } from './downloads/downloads.module.js';
import { HealthController } from './health.controller.js';
import { LibraryBootScanService } from './importer/library-boot-scan.service.js';
import { LibraryScanController } from './importer/library-scan.controller.js';
import { LibraryScanService } from './importer/library-scan.service.js';
import { LogsModule } from './logs/logs.module.js';
import { IMPORTER_PROVIDERS } from './importer/importer.providers.js';
import { DownloadCompletedController } from './queue/download-completed.controller.js';
import { GrabController } from './queue/grab.controller.js';
import { grabProviders } from './queue/grab.providers.js';
import { OutboxModule } from './queue/outbox.module.js';
import { PlayerModule } from './player/player.module.js';
import { PlayerProxyMiddleware } from './player/player.proxy.js';
import { ProgressModule } from './progress/progress.module.js';
import { QueueChangeNotifier } from './queue/queue.change.notifier.js';
import { QueueController } from './queue/queue.controller.js';
import { QueueFilesController } from './queue/queue.files.controller.js';
import { QueueFilesService } from './queue/queue.files.service.js';
import { queueProviders } from './queue/queue.providers.js';
import { QueueStreamController } from './queue/queue.stream.controller.js';
import { QueueStreamService } from './queue/queue.stream.service.js';
import { SubtitleStatusController } from './queue/subtitle-status.controller.js';
import { TorrentHealthAdapter } from './queue/torrent-health.adapter.js';
import { TORRENT_HEALTH_PORT } from './queue/torrent-health.port.js';
import { QueueCoverageService } from './queue/coverage.service.js';
import { TorrentSwapService } from './queue/torrent-swap.service.js';
import { TorrentWatchdogService } from './queue/torrent-watchdog.service.js';
import { TorrentWatchdogSubscriber } from './queue/torrent-watchdog.subscriber.js';
import { WatchdogClockModule } from './queue/watchdog-clock.module.js';
import { TransmissionModule } from './queue/transmission.module.js';
import { ReleasesModule } from './releases/releases.module.js';
import { ScoringModule } from './scoring/scoring.module.js';
import { SeriesModule } from './series/series.module.js';
import { WatchModule } from './watch/watch.module.js';
import { StaticIngressMiddleware } from './static.js';
import { TranslationModule } from './translation/translation.module.js';
import { TvDiagController } from './tvdiag.controller.js';

/**
 * Queue controllers in the order they must reach the Express router.
 *
 * Express matches routes in registration order, so the static `GET /api/v1/queue/stream` has to be
 * declared BEFORE `QueueController`'s `GET /api/v1/queue/:id`. With the parameter route first,
 * `:id` captures `stream`, `QueueService.detail` looks up an item named "stream" and the stream
 * endpoint answers 404 — the route is still in the Nest log, it just never runs. Exported so the
 * regression spec can boot both controllers in this exact order instead of duplicating the list.
 */
export const QUEUE_HTTP_CONTROLLERS = [QueueStreamController, QueueController] as const;

/**
 * Root module (task T1.3): typed config, persistence and the `/health` + `/config` routes the
 * sandbox healthcheck and the web UI read. Feature modules declare their own `api/v1` segment (no
 * global prefix, see `main.ts`); the static ingress is a `MiddlewareConsumer` middleware so it
 * runs before the not-found handler.
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    TranslationModule,
    OutboxModule,
    EventHubModule.forRoot({}),
    SeriesModule,
    ReleasesModule,
    DownloadsModule,
    AiringModule,
    ScoringModule,
    WatchdogClockModule,
    // T96: the download client as an exported module, so the series delete injects the same
    // instance the queue does instead of resolving `null` through an optional token.
    TransmissionModule,
    // T36: playback. Always mounted — with `PLAYER_ENABLED=0` both routes answer 503 instead of 404,
    // so the web can tell "the feature is off on this stack" from "this episode does not exist".
    PlayerModule,
    // T37 F5: episode progress, the banner backfill's read side and the thumbnail URLs.
    ProgressModule,
    // T37 F5: "assistir enquanto baixa" (POST …/watch).
    WatchModule,
    LogsModule,
  ],
  controllers: [
    HealthController,
    ConfigController,
    TvDiagController,
    GrabController,
    ...QUEUE_HTTP_CONTROLLERS,
    QueueFilesController,
    DownloadCompletedController,
    SubtitleStatusController,
    TorrentWatchdogSubscriber,
    // T36/T91: the scan's only port (`POST /api/v1/library/scan`); the boot runs the same use case.
    LibraryScanController,
  ],
  providers: [
    ...grabProviders,
    ...queueProviders,
    QueueFilesService,
    // T29.1: the "queue changed" bus, self-wired to the repository's mutation hook.
    QueueChangeNotifier,
    QueueStreamService,
    // T28.3: the synchronous hub command, its torrent-health adapter, the swap writer and the
    // pass that decides when to use them. T28.5 moved the cadence into the hub: the pass is driven
    // by `torrent.watchdog.tick` and `TorrentWatchdogClock` is the only writer of that activity.
    { provide: HUB_COMMAND_PORT, useClass: HubCommandClient },
    { provide: TORRENT_HEALTH_PORT, useClass: TorrentHealthAdapter },
    QueueCoverageService,
    TorrentSwapService,
    TorrentWatchdogService,
    // T6.2: the real importer and the modules it asks (T4.3 shipped `StubImporter` behind the port).
    ...IMPORTER_PROVIDERS,
    // T36/T91: the files already in the library — the manual route's use case, plus the boot that
    // runs it over the disk at every start.
    LibraryScanService,
    LibraryBootScanService,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      // The player proxy comes first: it owns `/player/*`, which the static ingress would
      // otherwise answer with the SPA's `index.html` (see `player.proxy.ts`).
      .apply(PlayerProxyMiddleware, StaticIngressMiddleware)
      .forRoutes({ path: '/{*splat}', method: RequestMethod.ALL });
  }
}
