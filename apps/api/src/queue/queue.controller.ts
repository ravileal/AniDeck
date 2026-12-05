import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { QueueHistoryDto, QueueSwapFeedDto } from './dto/queue-history.dto.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { QueueChangeNotifier } from './queue.change.notifier.js';
import { QueueService } from './queue.service.js';

/**
 * Queue read APIs and the two manual transitions (task T4.3).
 *
 * `POST /api/v1/queue` (the grab) stays in `GrabController`; this controller owns list/detail plus
 * retry/cancel, both of which answer 202 with the updated `QueueItemDTO` (contracts §Endpoints).
 * The list header and the query-string coercion live here, every state decision lives in
 * `QueueService`.
 */
@Controller('api/v1/queue')
export class QueueController {
  constructor(
    @Inject(QueueService) private readonly service: QueueService,
    @Inject(QueueChangeNotifier) private readonly changes: QueueChangeNotifier,
  ) {}

  @Get()
  async list(
    @Query('state') state: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<QueueItemDto[]> {
    const items = await this.service.list(state);
    response.setHeader('X-Total-Count', String(items.length));
    return items;
  }

  /**
   * `GET /api/v1/queue/swaps` (T28.3): the notification feed. Declared before `:id` so the literal
   * segment never reaches the param route (the same rule `stream` and `refresh` follow).
   */
  @Get('swaps')
  swaps(
    @Query('sinceHours') sinceHours?: string,
    @Query('limit') limit?: string,
  ): Promise<QueueSwapFeedDto> {
    return this.service.swaps(sinceHours, limit);
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.detail(id);
  }

  /** `GET /api/v1/queue/:id/history` (T28.3): the chain and the swaps behind one download. */
  @Get(':id/history')
  history(@Param('id') id: string): Promise<QueueHistoryDto> {
    return this.service.history(id);
  }

  @Post(':id/retry')
  @HttpCode(202)
  retry(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.retry(id);
  }

  @Post(':id/cancel')
  @HttpCode(202)
  cancel(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.cancel(id);
  }

  /**
   * `POST /api/v1/queue/:id/pause` (T43). 200, not 202: the torrent is stopped before the answer,
   * so there is no asynchronous work the status would be promising. It is not a cancel — the row
   * keeps its state and gains `pausedAt`.
   */
  @Post(':id/pause')
  @HttpCode(200)
  pause(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.pause(id);
  }

  /** `POST /api/v1/queue/:id/resume` (T43): the other half of a pause, also answered with 200. */
  @Post(':id/resume')
  @HttpCode(200)
  resume(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.resume(id);
  }

  /**
   * `POST /api/v1/queue/:id/jump` (T-jumpq): puts the torrent at the front of the download queue.
   * 200 like pause/resume — the client answered before the row was written.
   */
  @Post(':id/jump')
  @HttpCode(200)
  jump(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.jump(id);
  }

  /**
   * `POST /api/v1/queue/refresh` (T25.1, announced since T29.1): asks the hub to take a
   * download-progress sample now. Declared **before** the `:id` routes so a literal path never
   * reaches a param route.
   *
   * The tick itself only produces numbers, so the rows are announced after it: every tab watching
   * the stream gets a rebuilt list instead of waiting for the next write. The answering tab gets its
   * own frame from the same subscription.
   */
  @Post('refresh')
  @HttpCode(202)
  async refresh(): Promise<{ requested: true }> {
    const answer = await this.service.refreshProgress();
    this.changes.notify();
    return answer;
  }

  /** `DELETE /api/v1/queue/:id/file` (T25.1): removes the torrent and the payload it downloaded. */
  @Delete(':id/file')
  @HttpCode(204)
  async removeFiles(@Param('id') id: string): Promise<void> {
    await this.service.deleteDownloadFiles(id);
  }
}
