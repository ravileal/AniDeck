/** The collaborators every queue service shares, gathered once by `QueueService`. */
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import type { ImporterPort } from './importer.port.js';
import type { PlayerPort } from '../player/player.port.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import type { TransmissionPort } from './transmission.port.js';

export interface QueueDeps {
  readonly queue: QueueRepository;
  readonly releases: ReleaseRepository;
  readonly series: SeriesRepository;
  readonly publisher: EventPublisherPort;
  readonly importer: ImporterPort;
  readonly transmission: TransmissionPort;
  readonly config: AppConfig;
  readonly clock: TorrentWatchdogClock;
  readonly player: PlayerPort | null;
}

/** Every transition answers `GET /:id` after the write; the read service owns that document. */
export type DetailReader = (id: string) => Promise<QueueItemDto>;
