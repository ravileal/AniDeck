import { Body, Controller, Delete, Get, HttpCode, Inject, Patch, Post } from '@nestjs/common';
import type { ScoringDto, ScoringPreviewDto } from '../series/series.scoring.dto.js';
import { ScoringService } from './scoring.service.js';

/**
 * `GET/PATCH/DELETE /api/v1/scoring` and `POST /api/v1/scoring/preview` (task T11.2).
 *
 * The global counterpart of the per-series rules routes: same DTOs, `seriesId: null`, and the
 * preview names the series it measures against because a preview always re-scores real rows.
 */
@Controller('api/v1/scoring')
export class ScoringController {
  constructor(@Inject(ScoringService) private readonly service: ScoringService) {}

  @Get()
  get(): Promise<ScoringDto> {
    return this.service.get();
  }

  @Patch()
  patch(@Body() body: unknown): Promise<ScoringDto> {
    return this.service.patch(body);
  }

  @Delete()
  @HttpCode(204)
  async remove(): Promise<void> {
    await this.service.remove();
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() body: unknown): Promise<ScoringPreviewDto> {
    return this.service.preview(body);
  }
}
