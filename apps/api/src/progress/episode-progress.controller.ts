import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
} from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EpisodeProgressService } from './episode-progress.service.js';
import type { EpisodeProgressReportDto } from './progress.dto.js';
import { requirePlayerToken } from './player-auth.js';

/**
 * `POST`/`GET /api/v1/episodes/:episodeId/progress` (T37 F5, `/tmp/t37-f5-contract.md`
 * §Progresso de episódio).
 *
 * Both routes are the player's alone, so the `X-Player-Token` check runs **before** anything else —
 * before the id is parsed and before the body is validated. A client without the token learns
 * nothing about the request it just sent: not whether the episode exists, not what shape the body
 * should have.
 *
 * `POST` answers 204 with no body: the report is a fact the player writes, not a resource it needs
 * back, and the screens read the derived verdict through the GET (or the episode list). The id
 * arrives as text because a malformed one is a 404, exactly like the playback route.
 */
@Controller('api/v1/episodes')
export class EpisodeProgressController {
  constructor(
    @Inject(EpisodeProgressService) private readonly service: EpisodeProgressService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post(':episodeId/progress')
  @HttpCode(HttpStatus.NO_CONTENT)
  async save(
    @Param('episodeId') episodeId: string,
    @Headers('x-player-token') token: string | string[] | undefined,
    @Body() body: unknown,
  ): Promise<void> {
    requirePlayerToken(this.config, token);
    await this.service.save(episodeId, body);
  }

  @Get(':episodeId/progress')
  async read(
    @Param('episodeId') episodeId: string,
    @Headers('x-player-token') token: string | string[] | undefined,
  ): Promise<EpisodeProgressReportDto> {
    requirePlayerToken(this.config, token);
    return this.service.read(episodeId);
  }
}
