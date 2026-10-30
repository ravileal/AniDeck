import { Body, Controller, HttpStatus, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateGrabDto } from './dto/grab.dto.js';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { GrabService } from './grab.service.js';

/**
 * `POST /api/v1/queue` (task T4.2).
 *
 * The controller owns only the two status codes the contract distinguishes: 202 for a fresh grab
 * and 200 for the idempotent replay of an active queue item for the same release. Everything else
 * (404, validation, hub publishing) lives in `GrabService`.
 */
@Controller('api/v1/queue')
export class GrabController {
  constructor(@Inject(GrabService) private readonly service: GrabService) {}

  @Post()
  async grab(
    @Body() body: CreateGrabDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<QueueItemDto> {
    const { item, created } = await this.service.grab(body);
    response.status(created ? HttpStatus.ACCEPTED : HttpStatus.OK);
    return item;
  }
}
