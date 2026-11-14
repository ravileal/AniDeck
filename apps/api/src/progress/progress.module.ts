import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { PlayerModule } from '../player/player.module.js';
import { EpisodeListEnricher } from './episode-list.enricher.js';
import { EpisodeProgressController } from './episode-progress.controller.js';
import { EpisodeProgressService } from './episode-progress.service.js';

/**
 * Playback progress feature module (T37 F5).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons. `PlayerModule` is
 * imported for `PLAYER_PORT` — the episode list asks the player which torrents it carries in order
 * to build thumbnail URLs, and nothing else here talks to it: the report itself is pure storage.
 *
 * `EpisodeListEnricher` is exported because the series routes are what return the episode list; the
 * enricher lives here so `progress` and `thumbUrl` are defined in one file instead of being
 * re-derived by every endpoint that returns an episode.
 */
@Module({
  imports: [DatabaseModule, PlayerModule],
  controllers: [EpisodeProgressController],
  providers: [EpisodeProgressService, EpisodeListEnricher],
  exports: [EpisodeProgressService, EpisodeListEnricher],
})
export class ProgressModule {}
