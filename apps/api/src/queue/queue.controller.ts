import { Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { QueueItemDto } from './dto/queue-item.dto.js';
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
  constructor(@Inject(QueueService) private readonly service: QueueService) {}

  @Get()
  async list(
    @Query('state') state: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<QueueItemDto[]> {
    const items = await this.service.list(state);
    response.setHeader('X-Total-Count', String(items.length));
    return items;
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<QueueItemDto> {
    return this.service.detail(id);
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
   * `POST /api/v1/queue/refresh` (T25.1): asks the hub to take a download-progress sample now.
   * Declared **before** the `:id` routes so a literal path never reaches a param route.
   */
  @Post('refresh')
  @HttpCode(202)
  refresh(): Promise<{ requested: true }> {
    return this.service.refreshProgress();
  }

  /** `DELETE /api/v1/queue/:id/file` (T25.1): removes the torrent and the payload it downloaded. */
  @Delete(':id/file')
  @HttpCode(204)
  async removeFiles(@Param('id') id: string): Promise<void> {
    await this.service.deleteDownloadFiles(id);
  }
}
