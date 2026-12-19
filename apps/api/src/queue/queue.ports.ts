/**
 * The ports each queue seam declares for itself: `QueueService` used to take all nine collaborators
 * and hand the same object to three seams that each read a different slice of it. Now a document is
 * built from the rows and the release/series they join, a transition writes the row and acts on the
 * download clients and the files the row imported, and the subscribers own the importer and the
 * progress tick. `queue.providers.ts` wires each seam, so a port is injectable only where it is used.
 */
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import type { ImporterPort } from './importer.port.js';
import type { PlayerPort } from '../player/player.port.js';
import type { CancelRemoval } from './queue.cancel.providers.js';
import type { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import type { TransmissionPort } from './transmission.port.js';

/** The three rows a queue document joins; the read side never writes through them. */
export interface QueueRows {
  readonly queue: QueueRepository;
  readonly releases: ReleaseRepository;
  readonly series: SeriesRepository;
}

/** What a transition acts on outside its row: the clients, the clock and the files it imported (T65). */
export interface DownloadControl {
  readonly transmission: TransmissionPort;
  readonly player: PlayerPort | null;
  readonly clock: TorrentWatchdogClock;
  readonly removal: CancelRemoval;
}

/** `GET` side: the documents and the rows they are built from. */
export type QueueReadDeps = QueueRows;

import type { QueueItem } from '../db/types.js';

/** Spec 59: retry re-arms/creates the outbox row and runs its immediate fast-path attempt. */
export interface OutboxRetryPort {
  rearmAndAttempt(input: {
    readonly item: QueueItem;
    readonly payload: object;
    readonly origin?: 'grab' | 'retry';
  }): Promise<QueueItem | null>;
  /** Reschedules the single timer after a cancel retired the earliest pending row. */
  wake?(): Promise<void>;
}

/** Transition side: the row it moves, the clients it drives and the event it republishes. */
export interface QueueLifecycleDeps extends QueueRows, DownloadControl {
  readonly publisher: EventPublisherPort;
  readonly config: AppConfig;
  readonly outbox: OutboxRetryPort;
}

/** Subscriber side: the row a delivery lands on, the importer and the hub the tick talks to. */
export interface QueueEventDeps {
  readonly queue: QueueRepository;
  readonly importer: ImporterPort;
  readonly config: AppConfig;
}

/** Every transition answers `GET /:id` after the write; the read service owns that document. */
export type DetailReader = (id: string) => Promise<QueueItemDto>;
