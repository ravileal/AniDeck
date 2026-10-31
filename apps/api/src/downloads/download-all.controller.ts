import {
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { DownloadAllService } from './download-all.service.js';
import type { DownloadAllResultDto } from './download-all.service.js';

/**
 * `POST /api/v1/series/:id/download-all` (task T9.18).
 *
 * Thin by design: the id coercion is Nest's `ParseIntPipe` and every decision (search once, skip
 * what is already queued, grab sequentially) lives in `DownloadAllService`. `200` — not `201` —
 * because the call reports what it queued instead of creating one addressable resource.
 */
@Controller('api/v1/series')
export class DownloadAllController {
  constructor(@Inject(DownloadAllService) private readonly service: DownloadAllService) {}

  @Post(':id/download-all')
  @HttpCode(HttpStatus.OK)
  downloadAll(@Param('id', ParseIntPipe) id: number): Promise<DownloadAllResultDto> {
    return this.service.run(id);
  }
}
