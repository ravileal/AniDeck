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
  Req,
  Res,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { requestHost } from '../common/request-host.js';
import { EpisodeListEnricher } from '../progress/episode-list.enricher.js';
import { CreateSeriesDto, UpdateSeriesDto } from './series.dto.js';
import type { EpisodeDownloadDto, EpisodeDto, SeriesWithEpisodesDto } from './series.dto.js';
import type { MetadataBackfillDto, SeriesRefreshDto } from './series.refresh.dto.js';
import { DEFAULT_REFRESH_LIMIT, SeriesRefreshService } from './series.refresh.js';
import type { ScoringDto, ScoringPreviewDto } from './series.scoring.dto.js';
import { SeriesScoringService } from './series.scoring.js';
import { SeriesService } from './series.service.js';
import type { RemoveSeriesResultDto } from './series.service.js';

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
    // T37 F5: `progress` and `thumbUrl` are per-episode facts the episode list has to carry; the
    // enricher adds them once per request, here, so the service stays free of the player.
    @Inject(EpisodeListEnricher) private readonly episodes: EpisodeListEnricher,
    // The metadata refresh (banner, genres, studios, score, synopsis) on demand, one row or a batch.
    @Inject(SeriesRefreshService) private readonly refreshService: SeriesRefreshService,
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

  /**
   * `POST /api/v1/series/refresh-metadata?limit=N` — the batch metadata backfill.
   *
   * Declared before `:id` routes on purpose: `refresh-metadata` is a single segment and would
   * otherwise be a candidate for a param route on another verb (`GET /series/:id`), and a reader
   * should see the literal path first. Idempotent: the same call twice writes nothing the second
   * time (`updated: 0`), and `remaining` says how much of the library is still incomplete.
   */
  @Post('refresh-metadata')
  @HttpCode(200)
  refreshMetadata(@Query('limit') limit: string | undefined): Promise<MetadataBackfillDto> {
    return this.refreshService.backfill(
      parseOptionalInteger('limit', limit) ?? DEFAULT_REFRESH_LIMIT,
    );
  }

  /**
   * `POST /api/v1/series/:id/refresh` — re-read one series from AniList, additively.
   *
   * 404 `not_found` (unknown id) / `anilist_not_found` (AniList lost the entry), 503
   * `anilist_unavailable` when AniList is down; 200 with the stored series otherwise.
   */
  @Post(':id/refresh')
  @HttpCode(200)
  refreshOne(@Param('id', ParseIntPipe) id: number): Promise<SeriesRefreshDto> {
    return this.refreshService.refresh(id);
  }

  @Get(':id')
  async get(
    @Param('id', ParseIntPipe) id: number,
    @Req() request: IncomingMessage,
  ): Promise<SeriesWithEpisodesDto> {
    const series = await this.service.get(id);
    return {
      ...series,
      episodes: await this.episodes.enrich(id, series.episodes, requestHost(request)),
    };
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
  @HttpCode(200)
  remove(
    @Param('id', ParseIntPipe) id: number,
    @Query('deleteFiles') deleteFiles: string | undefined,
  ): Promise<RemoveSeriesResultDto> {
    return this.service.remove(id, parseOptionalBoolean('deleteFiles', deleteFiles) ?? false);
  }

  @Get(':id/episodes')
  async listEpisodes(
    @Param('id', ParseIntPipe) id: number,
    @Query('season') season: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Req() request: IncomingMessage,
  ) {
    const episodes = await this.service.listEpisodes(id, parseOptionalInteger('season', season));
    const enriched = await this.episodes.enrich(id, episodes, requestHost(request));
    response.setHeader('X-Total-Count', String(enriched.length));
    return enriched;
  }

  /** The episode's monitor and watched flags (tasks T20.1, T45). */
  @Patch(':id/episodes/:season/:number')
  updateEpisode(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Param('number', ParseIntPipe) number: number,
    @Body() body: { monitored?: unknown; watched?: unknown },
  ): Promise<EpisodeDto> {
    return this.service.updateEpisode(id, season, number, {
      monitored: body?.monitored,
      watched: body?.watched,
    });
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
