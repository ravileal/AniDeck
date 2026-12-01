import { Controller, Get, Inject, Param, ParseIntPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { parseOptionalBoolean, parseOptionalInteger } from '../common/query-params.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { ReleasesService } from './releases.service.js';

/**
 * `GET /api/v1/series/:seriesId/releases` (task T9.1).
 *
 * Thin on purpose: it coerces the three query parameters, delegates the pipeline to the service and
 * sets the `X-Total-Count` header the list contract requires. The coercion is the shared
 * `common/query-params` pair, so `season=0` and `refresh=maybe` are 400s here exactly as they are in
 * `series.controller.ts` — one implementation, no convention that can drift between the two.
 *
 * `GET …/releases/coverage` (task T9.9) is the read-only summary; it shares the same strict `season`
 * parser and never accepts `refresh`, because it always answers from persisted rows.
 */
@Controller('api/v1/series/:seriesId/releases')
export class ReleasesController {
  constructor(@Inject(ReleasesService) private readonly service: ReleasesService) {}

  @Get()
  async list(
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Query('season') season: string | undefined,
    @Query('episode') episode: string | undefined,
    @Query('refresh') refresh: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReleaseDto[]> {
    const releases = await this.service.list(seriesId, {
      season: parseOptionalInteger('season', season),
      episode: parseOptionalInteger('episode', episode),
      refresh: parseOptionalBoolean('refresh', refresh) ?? true,
    });
    response.setHeader('X-Total-Count', String(releases.length));
    return releases;
  }

  @Get('coverage')
  async coverage(
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Query('season') season: string | undefined,
  ): Promise<CoverageDto> {
    return this.service.coverage(seriesId, parseOptionalInteger('season', season));
  }
}
