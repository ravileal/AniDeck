import { Controller, Get } from '@nestjs/common';

/** Shape returned by `GET /health`. */
export type HealthResponse = { status: 'ok' };

@Controller('health')
export class HealthController {
  @Get()
  check(): HealthResponse {
    return { status: 'ok' };
  }
}
