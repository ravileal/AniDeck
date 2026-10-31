import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { QueueFilesService } from './queue.files.service.js';
import type { QueueFilesResultDto, TorrentFileDto } from './queue.files.dto.js';

/**
 * Pack-file selection routes (task T9.20).
 *
 * `GET` answers the live file list with its `wanted` flags so the modal can initialise its
 * switches; `POST` publishes the selection (202) and never writes to Transmission itself. Every
 * status decision lives in `QueueFilesService`.
 */
@Controller('api/v1/queue/:id/files')
export class QueueFilesController {
  constructor(@Inject(QueueFilesService) private readonly service: QueueFilesService) {}

  @Get()
  list(@Param('id') id: string): Promise<TorrentFileDto[]> {
    return this.service.list(id);
  }

  @Post()
  @HttpCode(202)
  select(@Param('id') id: string, @Body() body: unknown): Promise<QueueFilesResultDto> {
    const wanted =
      typeof body === 'object' && body !== null ? (body as { wanted?: unknown }).wanted : undefined;
    return this.service.select(id, wanted);
  }
}
