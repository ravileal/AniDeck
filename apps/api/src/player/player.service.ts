import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { normaliseInfoHashOrNull } from '@ravileal/anideck-domain';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import {
  EPISODE_REPOSITORY,
  PLAYER_PENDING_SESSIONS_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  EpisodeRepository,
  PendingPlayerSessionsRepository,
  QueueRepository,
  ReleaseRepository,
} from '../db/ports.js';
import type { PlaybackDto } from './dto/playback.dto.js';
import { PlaybackAnswers } from './player.answers.js';
import { describe, ensurePlayerEnabled } from './player.errors.js';
import { LibraryPlayback } from './player.library.js';
import { PLAYBACK_TRANSLATION_PORT, PLAYER_PORT } from './player.port.js';
import type {
  PlayerFileVerdict,
  PlayerFileVerdictPort,
  PlayerPort,
  PlayerSessionPort,
  PlayerSessionRelease,
  PlayerTorrent,
  TranslationDispatcherPort,
} from './player.port.js';
import { PlayerProbes } from './player.probes.js';
import { PlaybackResolver } from './player.resolver.js';
import { PlayerSessions } from './player.sessions.js';
import { SubtitleDecision } from './player.subtitle-decision.js';
import type { PreparePlaybackInput, PreparedPlayback } from './player.target.js';
import { PlayerUrls } from './player.urls.js';

export type {
  PreparePlaybackInput,
  PreparedPlayback,
  PreparedPlaybackStatus,
} from './player.target.js';

/** The torrent is in the player's client: the preparation can answer with the ordinary playback. */
interface TorrentReady {
  ready: true;
  torrents: PlayerTorrent[];
  added: boolean;
}

/** The player could not be given the torrent: `answer` carries the `mode:"none"` verdict. */
interface TorrentFailed {
  ready: false;
  answer: PreparedPlayback;
}

type PlaybackAnswer = { kind: 'ok'; answer: PlaybackDto } | { kind: 'failed' };

/** Whether the player's list already names a file of the torrent (metadata has landed). */
const filesKnown = (torrents: readonly PlayerTorrent[], hash: string): boolean =>
  (torrents.find((candidate) => candidate.hash === hash)?.files.length ?? 0) > 0;

/**
 * `GET /api/v1/episodes/:id/playback` and `GET /api/v1/queue/:id/playback` (task T36 frente B).
 *
 * This class is the assembly point, not the decision: it owns the four collaborators that decide a
 * playback — `PlaybackResolver` (which row, and the mode), `LibraryPlayback` (an episode already on
 * disk), `SubtitleDecision` (three outcomes) and `PlayerProbes` (probe + remembered verdict) — plus
 * the `POST …/watch` preparation and the delete-side session bookkeeping (`PlayerSessions`).
 *
 * The subtitle decision has exactly three outcomes, in this order: the player's probe says the file
 * carries a pt-BR track → `embedded`; no embedded track but `queue_item_translations` holds a
 * successful delivery → `translated`; neither → `live`, where the api turns live translation on for
 * that (hash, index) and asks the permanent path to translate the library file. Neither half can
 * fail the playback; both report through `reason`.
 *
 * `file` has two flavours, told apart by `hash`: a complete torrent keeps its infohash and file
 * index, while a *library file* answers `hash:null`, `file_index:null` and a
 * `/hls/local/<ref>/master.m3u8` URL plus a `?local=<ref>` deep link (`reason:"library_file"`). When
 * the recorded file is gone the answer is `none` + `reason:"file_missing"`: an absent file is never
 * dressed up as `live`.
 *
 * Errors are the three the contract names and nothing else: `503 player_disabled` (checked before
 * any read), `404 not_found` and `502 player_unreachable`.
 */
@Injectable()
export class PlayerService implements PlayerFileVerdictPort, PlayerSessionPort {
  private readonly logger = new Logger(PlayerService.name);
  private readonly urls: PlayerUrls;
  private readonly probes: PlayerProbes;
  private readonly answers: PlaybackAnswers;
  private readonly library: LibraryPlayback;
  private readonly sessions: PlayerSessions;
  private readonly subtitles: SubtitleDecision;
  private readonly playback: PlaybackResolver;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PLAYER_PORT) private readonly player: PlayerPort,
    @Inject(PLAYBACK_TRANSLATION_PORT) translation: TranslationDispatcherPort,
    @Inject(EPISODE_REPOSITORY) episodes: EpisodeRepository,
    @Inject(QUEUE_REPOSITORY) queue: QueueRepository,
    @Inject(PLAYER_PENDING_SESSIONS_REPOSITORY)
    @Optional()
    pendingPlayerSessions?: PendingPlayerSessionsRepository,
    @Inject(RELEASE_REPOSITORY)
    @Optional()
    releases?: ReleaseRepository,
  ) {
    this.urls = new PlayerUrls(config);
    this.probes = new PlayerProbes({ config, player, logger: this.logger, episodes });
    this.answers = new PlaybackAnswers(this.urls, config.playerToken);
    this.library = new LibraryPlayback({
      config,
      probes: this.probes,
      answers: this.answers,
      urls: this.urls,
    });
    this.sessions = new PlayerSessions({
      config,
      player,
      logger: this.logger,
      ...(pendingPlayerSessions === undefined ? {} : { pendingStore: pendingPlayerSessions }),
    });
    this.subtitles = new SubtitleDecision({ player, translation, logger: this.logger });
    this.playback = new PlaybackResolver({
      config,
      player,
      episodes,
      queue,
      ...(releases === undefined ? {} : { releases }),
      library: this.library,
      answers: this.answers,
      urls: this.urls,
      subtitles: this.subtitles,
      sessions: this.sessions,
      probes: this.probes,
      logger: this.logger,
    });
  }

  /** `GET /api/v1/episodes/:id/playback`. */
  forEpisode(rawId: string, origin?: string): Promise<PlaybackDto> {
    return this.playback.episode(rawId, origin);
  }

  /** `GET /api/v1/queue/:id/playback`. */
  forQueue(rawId: string, origin?: string): Promise<PlaybackDto> {
    return this.playback.queue(rawId, origin);
  }

  /**
   * The player half of "assistir enquanto baixa" (T37 F6 S3).
   *
   * The route is the one the TV calls on an episode with nothing to play, and its promise is that
   * the *player* will be able to play it: so before answering, the torrent has to be in the player's
   * own client. The sequence: a torrent the player already carries is never added twice; a missing
   * one is handed over with the magnet (bounded by the adapter's short timeout); a fresh list is the
   * only honest verdict on whether the add landed; then the ordinary playback; and only when the
   * player has the torrent but no file list yet — metadata still on its way — `mode:"live"` at index
   * `0`, the player's own "Aguardando dados".
   *
   * `player_disabled` is still a 503: an answer that is nothing but a player URL is meaningless on a
   * stack without a player, and that is checked before any read.
   */
  async preparePlayback(input: PreparePlaybackInput): Promise<PreparedPlayback> {
    this.requireEnabled();

    const hash = normaliseInfoHashOrNull(input.hash);
    if (hash === null) return this.magnetUnavailable(input.title, input.origin);

    const prepared = await this.ensureTorrent(hash, input);
    if (!prepared.ready) return prepared.answer;

    const playback = await this.playbackAfterAdd(hash, input);
    if (playback.kind === 'failed') {
      return this.notPrepared(hash, input.title, 'player_unavailable', input.origin, 'playback');
    }

    const waiting = !filesKnown(prepared.torrents, hash);
    return {
      status: prepared.added ? 'added' : 'present',
      playback:
        playback.answer.mode === 'none' && waiting
          ? this.answers.awaitingData(hash, 0, input.title, input.origin)
          : playback.answer,
    };
  }

  /**
   * Puts the torrent where `POST …/watch` promises it will be: the player's own client.
   *
   * A torrent the player already carries is never added twice, so the second watch writes nothing on
   * either side. The magnet is only handed over when it is missing, and a fresh list is the only
   * honest verdict on whether the add landed — the POST may have been cut by the short timeout while
   * the player kept it.
   */
  private async ensureTorrent(
    hash: string,
    input: PreparePlaybackInput,
  ): Promise<TorrentReady | TorrentFailed> {
    const found = await this.listOrNull();
    if (found === null) {
      return this.failed(hash, input, 'player_unavailable', 'listTorrents');
    }
    if (found.some((torrent) => torrent.hash === hash)) {
      return { ready: true, torrents: found, added: false };
    }
    if (input.magnet === null) {
      return { ready: false, answer: this.magnetUnavailable(input.title, input.origin) };
    }

    const accepted = await this.player.addTorrent(input.magnet);
    const torrents = (await this.listOrNull()) ?? found;
    if (!accepted && !torrents.some((torrent) => torrent.hash === hash)) {
      return this.failed(hash, input, 'player_unavailable', 'addTorrent');
    }
    return { ready: true, torrents, added: true };
  }

  /** The ordinary playback after the add; a 502 from it becomes a `player_unavailable` verdict. */
  private async playbackAfterAdd(
    hash: string,
    input: PreparePlaybackInput,
  ): Promise<PlaybackAnswer> {
    try {
      return { kind: 'ok', answer: await this.playbackFor(input) };
    } catch (error) {
      if (!(error instanceof BadGatewayException)) throw error;
      this.logger.warn(
        `watch: playback of ${hash} failed after the player took the torrent: ${describe(error)}`,
      );
      return { kind: 'failed' };
    }
  }

  private failed(
    hash: string,
    input: PreparePlaybackInput,
    reason: string,
    what: string,
  ): TorrentFailed {
    return {
      ready: false,
      answer: this.notPrepared(hash, input.title, reason, input.origin, what),
    };
  }

  /** `GET /api/torrents` as a value: `null` when the player cannot answer (never throws). */
  private async listOrNull(): Promise<PlayerTorrent[] | null> {
    try {
      return await this.player.listTorrents();
    } catch (error) {
      this.logger.warn(`player listTorrents failed: ${describe(error)}`);
      return null;
    }
  }

  /** The playback of the identity the watch call carries: the episode, else its queue row. */
  private playbackFor(input: PreparePlaybackInput): Promise<PlaybackDto> {
    if (input.episodeId !== null) return this.playback.episode(input.episodeId, input.origin);
    if (input.queueItemId !== null) return this.playback.queue(input.queueItemId, input.origin);
    throw new NotFoundException({ error: 'not_found' });
  }

  /** The T47 probe: "can the player open this file, right now?" (owned by `PlayerProbes`). */
  verifyLibraryFile(path: string): Promise<PlayerFileVerdict | null> {
    return this.probes.verifyLibraryFile(path);
  }

  /** The remembered verdict of one library file, or `null` when it was never probed. */
  verdictFor(path: string): PlayerFileVerdict | null {
    return this.probes.verdictFor(path);
  }

  /** Drops the verdict and the cached probe of paths a delete removed (T47). */
  forgetFiles(paths: readonly (string | null | undefined)[]): Promise<void> {
    return this.probes.forgetFiles(paths);
  }

  /** The player half of a delete (T52): stop the removed files' sessions, best effort. */
  releaseSessions(paths: readonly (string | null | undefined)[]): Promise<PlayerSessionRelease> {
    return this.sessions.release(paths);
  }

  /** Purges the thumbnails of one deleted torrent file (spec 49); pending on refusal. */
  purgeTorrentIndex(infoHash: string, index: number): Promise<boolean> {
    return this.sessions.purgeTorrentIndex(infoHash, index);
  }

  /** Retries the stops an unreachable player refused (T52); answers how many are still pending. */
  retryPendingSessions(): Promise<number> {
    return this.sessions.retry();
  }

  private magnetUnavailable(title: string, origin?: string): PreparedPlayback {
    return {
      status: 'magnet_unavailable',
      playback: this.answers.unplayable('magnet_unavailable', title, origin),
    };
  }

  /** `mode:"none"` + the honest reason, after one log line naming what failed. */
  private notPrepared(
    hash: string | null,
    title: string,
    reason: string,
    origin: string | undefined,
    what: string,
  ): PreparedPlayback {
    this.logger.warn(`watch: ${what} could not prepare ${hash ?? 'the episode'} (${reason})`);
    return {
      status: 'unavailable',
      playback: this.answers.unplayable(reason, title, origin, hash),
    };
  }

  private requireEnabled(): void {
    ensurePlayerEnabled(this.config.playerEnabled);
  }
}
