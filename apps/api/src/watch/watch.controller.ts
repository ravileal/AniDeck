import { Controller, Inject, Param, ParseIntPipe, Post, Req, Res } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import { requestHost } from '../common/request-host.js';
import type { WatchEpisodeDto } from './watch.dto.js';
import { WatchService } from './watch.service.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` (T37 F5).
 *
 * Thin by design: the path segments are integers (Nest's `ParseIntPipe`), and the service decides
 * everything else. The status is **202** when this call queued a download — the download is a
 * resource that is not there yet — and **200** when the episode was already playable or already in
 * the queue, because then the call changed nothing. Both carry the same body, so the screen does not
 * branch on the status to read the playback.
 */
@Controller('api/v1/series')
export class EpisodeWatchController {
  constructor(@Inject(WatchService) private readonly service: WatchService) {}

  @Post(':id/episodes/:season/:number/watch')
  async watch(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Param('number', ParseIntPipe) number: number,
    @Res({ passthrough: true }) response: Response,
    @Req() request: IncomingMessage,
  ): Promise<WatchEpisodeDto> {
    const outcome = await this.service.watch(id, season, number, requestHost(request));
    response.status(outcome.status);
    return outcome.body;
  }
}
