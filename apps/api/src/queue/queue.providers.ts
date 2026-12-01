/**
 * Module-owned wiring for the three queue seams, the facade the controllers inject and the cancel's
 * library half (T65). Each seam gets the ports it declares in `queue.ports.ts`, sharing the two
 * slices resolved once here: `QUEUE_ROWS` (the rows a document joins) and `DOWNLOAD_CONTROL`.
 */
import type { Provider } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { DATABASE_CONTEXT } from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import { PLAYER_PORT } from '../player/player.port.js';
import type { PlayerPort } from '../player/player.port.js';
import { IMPORT_PORT } from './importer.port.js';
import type { ImporterPort } from './importer.port.js';
import { CANCEL_REMOVAL, cancelRemovalProvider } from './queue.cancel.providers.js';
import type { CancelRemoval } from './queue.cancel.providers.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import { QueueService } from './queue.service.js';
import type { DownloadControl, QueueRows } from './queue.ports.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';

/** The three rows every queue document joins, resolved from the pool the api already opened. */
export const QUEUE_ROWS = Symbol('QUEUE_ROWS');

/** What a transition drives outside its row: the clients (T36) and the cancel's files (T65). */
export const DOWNLOAD_CONTROL = Symbol('DOWNLOAD_CONTROL');

export const queueProviders: Provider[] = [
  cancelRemovalProvider,
  {
    provide: QUEUE_ROWS,
    inject: [DATABASE_CONTEXT],
    useFactory: (database: DatabaseContext): QueueRows => ({
      queue: database.queue,
      releases: database.releases,
      series: database.series,
    }),
  },
  {
    provide: DOWNLOAD_CONTROL,
    inject: [TRANSMISSION_PORT, PLAYER_PORT, TorrentWatchdogClock, CANCEL_REMOVAL],
    useFactory: (
      transmission: TransmissionPort,
      player: PlayerPort,
      clock: TorrentWatchdogClock,
      removal: CancelRemoval,
    ): DownloadControl => ({ transmission, player, clock, removal }),
  },
  {
    provide: QueueReadService,
    inject: [QUEUE_ROWS],
    useFactory: (rows: QueueRows): QueueReadService => new QueueReadService(rows),
  },
  {
    provide: QueueLifecycleService,
    inject: [QUEUE_ROWS, DOWNLOAD_CONTROL, EVENT_PUBLISHER, APP_CONFIG, QueueReadService],
    useFactory: (
      rows: QueueRows,
      control: DownloadControl,
      publisher: EventPublisherPort,
      config: AppConfig,
      reads: QueueReadService,
    ): QueueLifecycleService =>
      new QueueLifecycleService({ ...rows, ...control, publisher, config }, (id) =>
        reads.detail(id),
      ),
  },
  {
    provide: QueueEventService,
    inject: [QUEUE_ROWS, IMPORT_PORT, APP_CONFIG],
    useFactory: (rows: QueueRows, importer: ImporterPort, config: AppConfig): QueueEventService =>
      new QueueEventService({ queue: rows.queue, importer, config }),
  },
  {
    provide: QueueService,
    inject: [QueueReadService, QueueLifecycleService, QueueEventService],
    useFactory: (
      reads: QueueReadService,
      lifecycle: QueueLifecycleService,
      events: QueueEventService,
    ): QueueService => new QueueService(reads, lifecycle, events),
  },
];
