/** Module-owned wiring for the queue seams, their ports and the recovery deps (T65, spec 21). */
import type { Provider } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anideck-event-hub';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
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
import { OutboxService } from './outbox.service.js';
import { QueueReadService } from './queue.reads.js';
import { QueueService } from './queue.service.js';
import type { DownloadControl, QueueRows } from './queue.ports.js';
import { TORRENT_HEALTH_PORT } from './torrent-health.port.js';
import type { TorrentHealthPort } from './torrent-health.port.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TranslationService } from '../translation/translation.service.js';
export const QUEUE_ROWS = Symbol('QUEUE_ROWS');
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
    inject: [QUEUE_ROWS, TORRENT_HEALTH_PORT, TRANSMISSION_PORT, QueueEventService, APP_CONFIG],
    useFactory: (
      rows: QueueRows,
      health: TorrentHealthPort,
      transmission: TransmissionPort,
      events: QueueEventService,
      config: AppConfig,
    ): QueueReadService =>
      new QueueReadService({ ...rows, recoveryDeps: { health, transmission, events, config } }),
  },
  {
    provide: QueueLifecycleService,
    inject: [
      QUEUE_ROWS,
      DOWNLOAD_CONTROL,
      EVENT_PUBLISHER,
      APP_CONFIG,
      QueueReadService,
      OutboxService,
    ],
    useFactory: (
      rows: QueueRows,
      control: DownloadControl,
      publisher: EventPublisherPort,
      config: AppConfig,
      reads: QueueReadService,
      outbox: OutboxService,
    ): QueueLifecycleService =>
      new QueueLifecycleService({ ...rows, ...control, publisher, config, outbox }, (id) =>
        reads.detail(id),
      ),
  },
  {
    provide: QueueEventService,
    inject: [
      QUEUE_ROWS,
      IMPORT_PORT,
      APP_CONFIG,
      EVENT_PUBLISHER,
      TRANSMISSION_PORT,
      TranslationService,
    ],
    useFactory: (
      rows: QueueRows,
      importer: ImporterPort,
      config: AppConfig,
      publisher: EventPublisherPort,
      transmission: TransmissionPort,
      translation: TranslationService,
    ): QueueEventService =>
      new QueueEventService({
        queue: rows.queue,
        releases: rows.releases,
        importer,
        config,
        publisher,
        transmission,
        translation,
      }),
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
