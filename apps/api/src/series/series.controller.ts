import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CreateSeriesDto, UpdateSeriesDto } from './series.dto.js';
import type { EpisodeDownloadDto, EpisodeDto, SeriesWithEpisodesDto } from './series.dto.js';
import type { ScoringDto, ScoringPreviewDto } from './series.scoring.dto.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';

/**
 * `GET/POST /api/v1/series`, detail, PATCH, episodes and DELETE (task T2.2).
 *
 * The controller is deliberately thin: query-string coercion and the `X-Total-Count` list header
 * live here, every persistence and hub decision lives in `SeriesService`.
 */
@Controller('api/v1/series')
export class SeriesController {
  constructor(
    @Inject(SeriesService) private readonly service: SeriesService,
    @Inject(SeriesScoringService) private readonly scoring: SeriesScoringService,
  ) {}

  @Get()
  async list(
    @Query('monitored') monitored: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const series = await this.service.list({
      monitored: parseOptionalBoolean('monitored', monitored),
    });
    response.setHeader('X-Total-Count', String(series.length));
    return series;
  }

  @Post()
  create(@Body() body: CreateSeriesDto) {
    return this.service.create(body);
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number): Promise<SeriesWithEpisodesDto> {
    return this.service.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() body: UpdateSeriesDto) {
    return this.service.update(id, body);
  }

  @Get(':id/scoring')
  getScoring(@Param('id', ParseIntPipe) id: number): Promise<ScoringDto> {
    return this.scoring.get(id);
  }

  @Patch(':id/scoring')
  patchScoring(@Param('id', ParseIntPipe) id: number, @Body() body: unknown): Promise<ScoringDto> {
    return this.scoring.patch(id, body);
  }

  @Post(':id/scoring/preview')
  @HttpCode(200)
  previewScoring(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
    @Query('season') season: string | undefined,
    @Query('episode') episode: string | undefined,
  ): Promise<ScoringPreviewDto> {
    return this.scoring.preview(id, body, {
      season: parseOptionalInteger('season', season),
      episode: parseOptionalInteger('episode', episode),
    });
  }

  /** Back to the global profile (T11.2): clears the series override. */
  @Delete(':id/scoring')
  @HttpCode(204)
  async removeScoring(@Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.scoring.remove(id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Query('deleteFiles') deleteFiles: string | undefined,
  ): Promise<void> {
    await this.service.remove(id, parseOptionalBoolean('deleteFiles', deleteFiles) ?? false);
  }

  @Get(':id/episodes')
  async listEpisodes(
    @Param('id', ParseIntPipe) id: number,
    @Query('season') season: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const episodes = await this.service.listEpisodes(id, parseOptionalInteger('season', season));
    response.setHeader('X-Total-Count', String(episodes.length));
    return episodes;
  }

  /** The episode's monitor flag (task T20.1). */
  @Patch(':id/episodes/:season/:number')
  updateEpisode(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Param('number', ParseIntPipe) number: number,
    @Body() body: { monitored?: unknown },
  ): Promise<EpisodeDto> {
    return this.service.updateEpisodeMonitored(id, season, number, body?.monitored);
  }

  /** Removes one episode's imported file (task T20.1). */
  @Delete(':id/episodes/:season/:number/file')
  @HttpCode(204)
  async removeEpisodeFile(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Param('number', ParseIntPipe) number: number,
  ): Promise<void> {
    await this.service.deleteEpisodeFile(id, season, number);
  }

  /** The torrent behind one episode's download (task T9.17). */
  @Get(':id/episodes/:season/:number/download')
  download(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Param('number', ParseIntPipe) number: number,
  ): Promise<EpisodeDownloadDto> {
    return this.service.download(id, season, number);
  }
}

/** Accepts exactly `true`/`false` (the contract's spelling); anything else is a 400. */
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
