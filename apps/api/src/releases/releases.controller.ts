import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  ParseIntPipe,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { ReleasesService } from './releases.service.js';

/**
 * `GET /api/v1/series/:seriesId/releases` (task T9.1).
 *
 * Thin on purpose: it coerces the three query parameters, delegates the pipeline to the service and
 * sets the `X-Total-Count` header the list contract requires. Query parsing mirrors
 * `series.controller.ts` so `season=0` and `refresh=maybe` are 400s here too.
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

/** Accepts exactly `true`/`false` (the contract's spelling) and defaults to `true` when absent. */
const parseOptionalBoolean = (name: string, raw: string | undefined): boolean | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new BadRequestException(`${name} must be true or false`);
};

/** Positive integer query parameter, or `undefined` when absent. */
const parseOptionalInteger = (name: string, raw: string | undefined): number | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) throw new BadRequestException(`${name} must be a positive integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestException(`${name} must be a positive integer`);
  }
  return parsed;
};
