import { Controller, HttpCode, Inject, Post } from '@nestjs/common';
import type { AiringScanResultDto } from './airing.dto.js';
import { AiringScanService } from './airing.service.js';

/**
 * `POST /api/v1/airing/scan` — run one sweep on demand (task T10.2).
 *
 * A command, not a created resource: 200 even when every candidate failed, because the counters and
 * the `failed` array are the answer. No query string and no body — the selection rule decides what
 * is worth asking, so a caller cannot widen or narrow the run.
 */
@Controller('api/v1/airing')
export class AiringController {
  constructor(@Inject(AiringScanService) private readonly scan: AiringScanService) {}

  @Post('scan')
  @HttpCode(200)
  async scanNow(): Promise<AiringScanResultDto> {
    return this.scan.run();
  }
}
