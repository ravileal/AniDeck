import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { TranslationModule } from '../translation/translation.module.js';
import { PlayerClient } from './player.client.js';
import { PlayerController } from './player.controller.js';
import {
  PLAYBACK_TRANSLATION_PORT,
  PLAYER_FILE_VERDICTS,
  PLAYER_PORT,
  PLAYER_SESSION_PORT,
} from './player.port.js';
import { PlayerService } from './player.service.js';
import { QueueTranslationDispatcher } from './player.translation.js';

/**
 * Playback feature module (task T36 frente B).
 *
 * `DatabaseModule` is imported again even though `AppModule` already does: Nest shares the module
 * instance, so this is the same knex pool and the same repository singletons (the same pattern
 * `SeriesModule` follows). `TranslationModule` provides the control-plane job service the
 * permanent request delegates to.
 *
 * The two ports are the seam the specs use: `PLAYER_PORT` is the liveplay HTTP adapter and
 * `PLAYBACK_TRANSLATION_PORT` the permanent translator request, both replaced by fakes under test
 * so nothing here ever touches the network.
 */
@Module({
  imports: [DatabaseModule, TranslationModule],
  controllers: [PlayerController],
  providers: [
    PlayerService,
    { provide: PLAYER_PORT, useClass: PlayerClient },
    { provide: PLAYBACK_TRANSLATION_PORT, useClass: QueueTranslationDispatcher },
    // T47: the importer and the series screen ask the same instance "can the player open this
    // file?" — one verdict store per process, backed by the service that already owns the probes.
    { provide: PLAYER_FILE_VERDICTS, useExisting: PlayerService },
    // T52: the same instance owns the player-side delete — stopping the session and dropping the
    // cached HLS of a file the user just removed.
    { provide: PLAYER_SESSION_PORT, useExisting: PlayerService },
  ],
  // T37 F5: the episode list resolves thumbnail file indexes through `PLAYER_PORT`, and the
  // "assistir enquanto baixa" route answers with `PlayerService`'s playback. Exporting the same
  // instances is what keeps one player client per process.
  exports: [PlayerService, PLAYER_PORT, PLAYER_FILE_VERDICTS, PLAYER_SESSION_PORT],
})
export class PlayerModule {}
