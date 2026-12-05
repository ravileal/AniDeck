/**
 * Queue read/transition logic (task T4.3): list, detail, retry, cancel and the
 * `download.completed` subscriber work.
 *
 * State machine rules come from `packages/domain` (T1.2) and the persisted writes from
 * `QueueRepository` (T1.1); this service only decides *which* edge is legal for a request and what
 * the hub sees. The work is split into three seams — `QueueReadService` (the JSON documents),
 * `QueueLifecycleService` (the transitions and the download-client operations) and
 * `QueueEventService` (the hub subscribers and the progress tick) — and each one is a provider of
 * its own, wired by the module with the ports it declares (`queue.providers.ts`). This class takes
 * those three seams and keeps the public surface the controllers and the specs call.
 */
import { Injectable } from '@nestjs/common';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import type { DownloadCompletedPayload } from './importer.port.js';
import { QueueEventService } from './queue.events.js';
import { QueueLifecycleService } from './queue.lifecycle.js';
import { QueueReadService } from './queue.reads.js';
import type {
  CompletionOutcome,
  SubtitleStatusOutcome,
  SubtitleStatusPayload,
} from './queue.contracts.js';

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
  constructor(
    private readonly reads: QueueReadService,
    private readonly lifecycle: QueueLifecycleService,
    private readonly events: QueueEventService,
  ) {}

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

  /** `POST /api/v1/queue/:id/jump` (T-jumpq): moves the torrent to the front of the client queue. */
  jump(id: string): Promise<QueueItemDto> {
    return this.lifecycle.jump(id);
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
