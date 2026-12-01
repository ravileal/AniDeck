/**
 * Queue read/transition logic (task T4.3): list, detail, retry, cancel and the
 * `download.completed` subscriber work.
 *
 * State machine rules come from `packages/domain` (T1.2) and the persisted writes from
 * `QueueRepository` (T1.1); this service only decides *which* edge is legal for a request and what
 * the hub sees. The work is split into three collaborators over one shared `QueueDeps`:
 * `QueueReadService` (the JSON documents), `QueueLifecycleService` (the transitions and the
 * download-client operations) and `QueueEventService` (the hub subscribers and the progress tick).
 * This class keeps the public surface the controllers and the specs already inject and calls.
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { EVENT_PUBLISHER } from '@ravileal/anime-tracker-event-hub';
import type { EventPublisherPort } from '@ravileal/anime-tracker-event-hub';
import { QUEUE_REPOSITORY, RELEASE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository, ReleaseRepository, SeriesRepository } from '../db/ports.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { PLAYER_PORT } from '../player/player.port.js';
import type { PlayerPort } from '../player/player.port.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import { IMPORT_PORT } from './importer.port.js';
import type { DownloadCompletedPayload, ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import type { QueueDeps } from './queue.deps.js';
import type {
  CompletionOutcome,
  SubtitleStatusOutcome,
  SubtitleStatusPayload,
} from './queue.contracts.js';
import { TorrentWatchdogClock } from './torrent-watchdog.clock.js';
import { TRANSMISSION_PORT } from './transmission.port.js';
import type { TransmissionPort } from './transmission.port.js';

export {
  IMPORT_FAILED,
  PLAYER_SIDE_DOWNLOAD,
  PROGRESS_TICK_SLUG,
  PROGRESS_TICK_TIMEOUT_MS,
} from './queue.contracts.js';
export type {
  CompletionOutcome,
  SubtitleStatusOutcome,
  SubtitleStatusPayload,
} from './queue.contracts.js';

@Injectable()
export class QueueService {
  private readonly reads: QueueReadService;
  private readonly lifecycle: QueueLifecycleService;
  private readonly events: QueueEventService;

  constructor(
    @Inject(QUEUE_REPOSITORY) queue: QueueRepository,
    @Inject(RELEASE_REPOSITORY) releases: ReleaseRepository,
    @Inject(SERIES_REPOSITORY) series: SeriesRepository,
    @Inject(EVENT_PUBLISHER) publisher: EventPublisherPort,
    @Inject(IMPORT_PORT) importer: ImporterPort,
    @Inject(TRANSMISSION_PORT) transmission: TransmissionPort,
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(TorrentWatchdogClock) clock: TorrentWatchdogClock,
    /**
     * The player's client is a second download client (T36). It is optional because the queue must
     * work on a stack without a player: absent means "nothing can be player-side", never a crash.
     */
    @Optional()
    @Inject(PLAYER_PORT)
    player: PlayerPort | null = null,
  ) {
    const deps: QueueDeps = {
      queue,
      releases,
      series,
      publisher,
      importer,
      transmission,
      config,
      clock,
      player,
    };
    this.reads = new QueueReadService(deps);
    this.lifecycle = new QueueLifecycleService(deps, (id) => this.reads.detail(id));
    this.events = new QueueEventService(deps);
  }

  /** `GET /api/v1/queue?state=` — newest first, with every transition, file and translation. */
  list(state?: string): Promise<QueueItemDto[]> {
    return this.reads.list(state);
  }

  /** `GET /api/v1/queue/:id` — includes the transition history with the hub event ids. */
  detail(id: string): Promise<QueueItemDto> {
    return this.reads.detail(id);
  }

  /** `GET /api/v1/queue/:id/history` (T28.3): the watchdog chain of one download. */
  history(id: string): Promise<QueueHistoryDto> {
    return this.reads.history(id);
  }

  /** `GET /api/v1/queue/swaps?sinceHours=&limit=` (T28.3): the notification feed. */
  swaps(sinceHoursRaw?: string, limitRaw?: string): Promise<QueueSwapFeedDto> {
    return this.reads.swaps(sinceHoursRaw, limitRaw);
  }

  /** `POST /api/v1/queue/:id/retry` — only from `failed`, 409 otherwise. */
  retry(id: string): Promise<QueueItemDto> {
    return this.lifecycle.retry(id);
  }

  /** `POST /api/v1/queue/:id/cancel` — active states only, then removes the torrent. */
  cancel(id: string): Promise<QueueItemDto> {
    return this.lifecycle.cancel(id);
  }

  /** `POST /api/v1/queue/:id/pause` (T43): stops the torrent and records `pausedAt`. */
  pause(id: string): Promise<QueueItemDto> {
    return this.lifecycle.pause(id);
  }

  /** `POST /api/v1/queue/:id/resume` (T43): `torrent-start` and the marker cleared. */
  resume(id: string): Promise<QueueItemDto> {
    return this.lifecycle.resume(id);
  }

  /** `POST /api/v1/queue/refresh` (T25.1): runs the hub's `download-progress-tick` now. */
  refreshProgress(): Promise<{ requested: true }> {
    return this.events.refreshProgress();
  }

  /** `DELETE /api/v1/queue/:id/file` (T25.1): removes the torrent and its payload. */
  deleteDownloadFiles(id: string): Promise<void> {
    return this.lifecycle.deleteDownloadFiles(id);
  }

  /** Domain work of `POST /api/v1/events/download.completed`. */
  complete(payload: DownloadCompletedPayload): Promise<CompletionOutcome> {
    return this.events.complete(payload);
  }

  /** Domain work of `POST /api/v1/events/subtitle.status` (T26.1). */
  recordSubtitleStatus(payload: SubtitleStatusPayload): Promise<SubtitleStatusOutcome> {
    return this.events.recordSubtitleStatus(payload);
  }
}
