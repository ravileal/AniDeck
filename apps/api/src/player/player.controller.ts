import { Controller, Get, Inject, Param, Req } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { PlaybackDto } from './dto/playback.dto.js';
import { PlayerService } from './player.service.js';

/**
 * Playback routes (task T36 frente B, docs/contracts.md §Playback):
 *
 *   GET /api/v1/episodes/:id/playback
 *   GET /api/v1/queue/:id/playback
 *
 * One controller for both because they answer the same body and share every status decision; the
 * paths differ only in the collection segment (`episodes` is plural, `queue` is not — the same
 * spelling the rest of the api uses). The id arrives as text on purpose: a malformed episode id is
 * a 404 `not_found` ("that episode does not exist"), not the 400 `ParseIntPipe` would answer, so
 * the route's whole error surface stays the three documented ones — 503/404/502.
 */
@Controller('api/v1')
export class PlayerController {
  constructor(@Inject(PlayerService) private readonly service: PlayerService) {}

  @Get('episodes/:id/playback')
  episode(@Param('id') id: string, @Req() request: IncomingMessage): Promise<PlaybackDto> {
    return this.service.forEpisode(id, hostOf(request));
  }

  @Get('queue/:id/playback')
  queue(@Param('id') id: string, @Req() request: IncomingMessage): Promise<PlaybackDto> {
    return this.service.forQueue(id, hostOf(request));
  }
}

/**
 * The `Host` the browser used to reach the api. The service needs it to fix a loopback `PLAYER_URL`
 * (`127.0.0.1` in a stack the operator opens by LAN address), which is exactly what broke the iframe
 * with "refused to connect" when the player was first wired into the sandbox.
 */
function hostOf(request: IncomingMessage): string | undefined {
  const forwarded = request.headers['x-forwarded-host'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : (forwarded ?? request.headers.host);
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}
