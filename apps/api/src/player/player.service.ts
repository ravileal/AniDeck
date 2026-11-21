import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode, QueueItem, QueueItemWithContext, QueueState } from '../db/types.js';
import type {
  PlaybackDto,
  PlaybackSubtitleDto,
  PlaybackSubtitleTrackDto,
} from './dto/playback.dto.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import {
  PlayerNotReadyError,
  PlayerUnknownTorrentError,
  playerFileOk,
  playerFileVerdict,
} from './player.port.js';
import type {
  PlayerFileVerdict,
  PlayerFileVerdictPort,
  PlayerPort,
  PlayerSessionPort,
  PlayerSessionRelease,
  PlayerSubtitleInfo,
  PlayerSubtitleTrack,
  PlayerTorrent,
  TranslationDispatcherPort,
} from './player.port.js';
import { resolvePlayerBase } from './player-base.js';
import { PLAYBACK_TRANSLATION_PORT, PLAYER_PORT } from './player.port.js';
import { pickVideoIndex } from './thumb.js';

/**
 * `GET /api/v1/episodes/:id/playback` and `GET /api/v1/queue/:id/playback` (task T36 frente B).
 *
 * One rule set for both routes: an *episode* is resolved to the queue row that produced it (the same
 * "newest row covering this episode" rule the download and subtitle-status routes use), a *queue
 * row* is used as is. Everything after that — the torrent in the player, the video index, the mode
 * and the subtitle verdict — is decided once, in `playbackOf`, so the two routes cannot drift.
 *
 * The subtitle decision has exactly three outcomes, in this order:
 *
 * 1. the player's own probe says the file carries a pt-BR track → `{state:'ptbr',source:'embedded'}`;
 * 2. no embedded track, but `queue_item_translations` already holds a successful delivery for the
 *    row → `{state:'ptbr',source:'translated'}` and the player is not asked again;
 * 3. neither → `{state:'live'}`: the api switches live translation on for that (hash, index) and, in
 *    parallel, asks the permanent path (the translator, through `media.imported`) to translate the
 *    library file so the next play already has a track. Neither half can fail the playback; both
 *    halves report through `reason`.
 *
 * Modes: `live` while the torrent is not finished (`percentDone < 1`, the player's own number, or a
 * row still `downloading`), `file` when it is complete, `none` when there is no infohash or no
 * playable file — and in that last case `hls_url` is `null`.
 *
 * `file` has two flavours, and they are told apart by `hash`: a complete torrent keeps its infohash
 * and file index, while a *library file* answers `hash:null`, `file_index:null` and a
 * `/hls/local/<ref>/master.m3u8` URL plus a `?local=<ref>` deep link (`reason:"library_file"`). When
 * the recorded file is gone the answer is `none` + `reason:"file_missing"`: an absent file is never
 * dressed up as `live`.
 *
 * T73: an episode that has a file **always** gets the library-file flavour, even while the player
 * still carries the finished torrent of the row that imported it, and both routes obey it. That
 * torrent is the player's own remux of the download: it serves only the part already segmented (a
 * duration that grows in jumps) and its subtitle probe never sees the file's embedded tracks, which
 * is the regression the user hit — `mode:"file"` with a `/hls/<hash>/…` URL and no subtitle at all.
 * The torrent stream keeps exactly one legitimate case: a row still `downloading`, where the file on
 * disk is not the complete copy yet and `assistir enquanto baixa` plays the stream being produced.
 *
 * Errors are the three the contract names and nothing else: `503 player_disabled` (feature off,
 * checked before any read), `404 not_found` (episode/queue row does not exist) and
 * `502 player_unreachable` (the player did not answer). A raw 500 is never a documented outcome.
 *
 * T47 adds the file × player distinction on top of the modes: `enabled` is `true` only when the
 * answer carries a usable `hls_url`, so an unplayable episode never opens a black player; an episode
 * whose library file was deleted answers `mode:"none"`, `enabled:false`, `reason:"no_file"` even
 * while the player still carries the finished torrent; and every library-file probe leaves a
 * remembered verdict (`PlayerFileVerdictPort`) that the episode list reads.
 *
 * T52 closes the last two holes that made a delete look like it did nothing: a library file is only
 * `enabled` when the player's own probe accepted it (never on a URL the config can build), and the
 * delete flow stops the player's session of the removed file through `PlayerSessionPort`, retrying a
 * stop the player could not confirm without ever claiming the removal is complete.
 */
/**
 * How long a library-file probe is trusted (T41).
 *
 * The verdict is a fact about a file on disk, and the file can be replaced while the screen is
 * open, so the cache is short and keyed by the file's own `mtime`: a new mtime is a new key and the
 * player is asked again. This keeps a screen with several cards from probing the same file on every
 * poll without ever serving a stale track list for a changed file.
 */
export const LOCAL_SUBTITLE_CACHE_MS = 30_000;

/** Upper bound of cached probes, so a huge library cannot grow the map without limit. */
const LOCAL_SUBTITLE_CACHE_MAX = 128;

/** Upper bound of remembered file verdicts, for the same reason as the probes above (T47). */
const FILE_VERDICT_MAX = 128;

/**
 * Upper bound of stops still waiting for the player (T52).
 *
 * A player that stays down for hours must not grow this map with every delete of the session. Past
 * the cap the oldest ref is dropped with a log line: the player will rebuild its cache from the file
 * anyway, and the api's own state (`has_file=0`) already refuses the episode.
 */
const PENDING_SESSIONS_MAX = 64;

@Injectable()
export class PlayerService implements PlayerFileVerdictPort, PlayerSessionPort {
  private readonly logger = new Logger(PlayerService.name);
  /** `path\0mtime → probe`, valid for `LOCAL_SUBTITLE_CACHE_MS` (T41). */
  private readonly localProbes = new Map<string, { at: number; info: PlayerSubtitleInfo }>();
  /** `realpath → verdict` of the last probe of that exact file (T47). */
  private readonly fileVerdicts = new Map<string, { mtime: number; verdict: PlayerFileVerdict }>();
  /** `ref → attempts` of the player stops an unreachable player refused (T52). */
  private readonly pendingSessions = new Map<string, number>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PLAYER_PORT) private readonly player: PlayerPort,
    @Inject(PLAYBACK_TRANSLATION_PORT) private readonly translation: TranslationDispatcherPort,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
  ) {}

  /** `GET /api/v1/episodes/:id/playback`. */
  async forEpisode(rawId: string, origin?: string): Promise<PlaybackDto> {
    this.requireEnabled();
    // T52: a playback read is also the retry of a stop the player refused after a delete. It is not
    // awaited — the answer already refuses an episode with no file, whatever the player caches.
    void this.retryPendingSessions();
    const id = requireEpisodeId(rawId);

    const episode = await this.episodes.findById(id);
    if (episode === null) throw new NotFoundException({ error: 'not_found' });

    // T47: this route *is* the retry of a preparation failure. A file whose last probe failed is
    // probed again before answering, so a player that is back clears the verdict the episode list
    // shows — and one that is still down leaves it, which is what keeps the row out of "pronto".
    await this.reverifyFailedFile(episode);

    const row = await this.producingRow(episode);
    if (row === null) {
      // No torrent ever produced this episode: it may still be sitting in the library (imported by
      // an earlier flow or registered by the library scan), which the player serves as a file.
      return (
        (await this.libraryPlayback(episode, episode.title, origin)) ??
        this.unplayable('no_download', episode.title, origin)
      );
    }

    // T45: the server's `has_file` is the only authority on whether there is a library file to
    // play. A queue row that imported the episode stays in the history after the file is deleted,
    // and the player may still list its torrent; neither makes the episode playable again. A
    // download still in flight keeps `assistir enquanto baixa` exactly as before.
    //
    // T47: the delete is also stamped on the row (`removedEpisodes`), so the player's *finished*
    // torrent of that episode is never served as "the file" — that completed copy is exactly what
    // made the old file open "instantly" after a delete. A live download is a new copy and still
    // plays; that half of the rule lives in `playbackOf`, where the torrent's state is known.
    const fileRemoved = deletedFromLibrary(row, episode.number);
    if (!episode.hasFile && !isDownloadInFlight(row.state)) {
      if (fileRemoved) this.logRemovedFile(row, `episode ${episode.id}`);
      return this.unplayable('no_file', episode.title, origin);
    }

    const translation = await this.translationOf(row.id);
    return this.playbackOf(
      {
        row,
        episode,
        translation,
        libraryPath: episode.file?.path ?? null,
        torrentPath: episode.file?.sourcePath ?? null,
        fileRemoved,
      },
      origin,
    );
  }

  /** `GET /api/v1/queue/:id/playback`. */
  async forQueue(rawId: string, origin?: string): Promise<PlaybackDto> {
    this.requireEnabled();
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (id === '') throw new NotFoundException({ error: 'not_found' });

    const row = await this.queue.findById(id);
    if (row === null) throw new NotFoundException({ error: 'not_found' });

    const [translation, files] = await Promise.all([
      this.translationOf(row.id),
      this.importedFiles(row),
    ]);
    const file = files.at(0) ?? null;

    return this.playbackOf(
      {
        row,
        episode: null,
        translation,
        libraryPath: file?.path ?? null,
        // A pack's imported files are keyed by episode, not by torrent path, so the largest video file
        // of the torrent is the index the row plays (the same fallback `pickVideoIndex` applies).
        torrentPath: null,
        // T47: the row imported files and now has none, with the removal recorded — the payload was
        // deleted from the library, so its finished torrent is not played as a file.
        fileRemoved: file === null && (row.removedEpisodes?.length ?? 0) > 0,
      },
      origin,
    );
  }

  /**
   * The whole decision, in one place. `row` is the queue row the playback belongs to; `episode`
   * contributes the title fallback, the library file and the permanent-translation identity.
   */
  private async playbackOf(target: PlaybackTarget, origin?: string): Promise<PlaybackDto> {
    const notes: string[] = [];
    const hash = normalizeHash(target.row.infoHash);
    const title = target.episode?.title ?? '';

    // T73: the library file answers first, before the torrent is even looked at. An imported episode
    // used to fall through to its row's torrent — `mode:"file"` with a `/hls/<hash>/…` URL — and the
    // player's stream of that torrent carries neither the file's tracks nor its duration: the user
    // saw an episode with no subtitle at all whose length grew with the segmentation. The one case
    // that keeps the torrent is a row still *downloading*, where the bytes on disk are not the
    // complete copy yet (`assistir enquanto baixa` plays the stream being produced).
    if (target.row.state !== 'downloading') {
      const library = await this.libraryOf(target, title, origin);
      if (library !== null) return library;
    }

    if (hash === null) {
      return (
        (await this.libraryFallback(target, title, origin)) ??
        this.unplayable('no_info_hash', title)
      );
    }

    let torrents: PlayerTorrent[];
    try {
      torrents = await this.player.listTorrents();
    } catch (error) {
      throw this.unreachable('listTorrents', error);
    }

    const torrent = torrents.find((candidate) => candidate.hash === hash);
    if (torrent === undefined) {
      // The torrent finished, was removed, or never reached the player. That is a verdict about
      // this episode, not an outage, so it is a `none` answer and not a 502 — unless the library
      // file is on disk, which is exactly what a finished-and-removed download leaves behind.
      return (
        (await this.libraryFallback(target, title, origin)) ?? {
          ...this.base('none', hash, null, title, origin),
          reason: 'torrent_not_in_player',
        }
      );
    }

    const fileIndex = pickVideoIndex(torrent, target.torrentPath);
    if (fileIndex === null) {
      return (
        (await this.libraryFallback(target, torrent.name, origin)) ?? {
          ...this.base('none', hash, null, torrent.name, origin),
          reason: 'file_unknown',
        }
      );
    }

    const mode = isLive(target.row, torrent) ? 'live' : 'file';
    // T47 + T45 union: a removed library file is not played from the player's completed torrent,
    // and the refusal keeps the `no_file` answer the episode route already gives. A torrent still
    // downloading is a *new* download of the episode, so it keeps the live path.
    if (mode === 'file' && target.fileRemoved) {
      this.logRemovedFile(
        target.row,
        target.episode === null ? `queue row ${target.row.id}` : `episode ${target.episode.id}`,
      );
      return this.unplayable('no_file', title, origin, hash);
    }
    // T47: `enabled` is not "the route answered", it is "there is something to open". Without a
    // verified HLS url the screen would open a black player (the measured defect), so it goes out
    // `false` together with the note that says why.
    const hls = this.hlsUrl(hash, fileIndex, origin);
    if (hls === null) notes.push('player_url_unset');

    const subtitle = await this.decideSubtitle(hash, fileIndex, target, notes);

    return {
      enabled: hls !== null,
      mode,
      hash,
      file_index: fileIndex,
      title: torrent.name !== '' ? torrent.name : title,
      hls_url: hls,
      subtitle,
      playerUrl: this.publicPlayerUrl(origin),
      playerBaseUrl: this.publicPlayerBase(origin),
      playerToken: this.config.playerToken,
      ...(notes.length === 0 ? {} : { reason: notes.join(',') }),
    };
  }

  /**
   * The player half of "assistir enquanto baixa" (T37 F6 S3).
   *
   * The route is the one the TV calls on an episode with nothing to play, and its promise is that
   * the *player* will be able to play it: so before answering, the torrent has to be in the
   * player's own client. Two calls reach it — the queue's `download.queued` goes to the stack's
   * Transmission through the hub and never touches the player, which is the defect this method
   * exists for.
   *
   * The sequence, in this order:
   *
   * 1. `GET /api/torrents` — a torrent the player already carries is never added twice, so the
   *    second `POST …/watch` writes nothing on either side (the queue row is the other half of the
   *    idempotency, and `GrabService` already answers it);
   * 2. `POST /api/torrents` with the magnet when it is missing — bounded by the adapter's short
   *    timeout, because the player blocks on metadata for up to a minute;
   * 3. `GET /api/torrents` again — the add counts as done when the POST said 2xx **or** the
   *    torrent is now listed, which is the common case for a swarm that answers slowly. Anything
   *    else is `player_unavailable`: a 202 with `mode:"none"` and a reason, never a 5xx;
   * 4. the ordinary playback (`forEpisode`/`forQueue`), so the answer cannot disagree with
   *    `GET …/playback` about mode, hash, file index, subtitles or the HLS URL;
   * 5. only when the player has the torrent but no file list yet — metadata still on its way —
   *    `mode:"live"` at index `0`: the player's own "Aguardando dados", with the hash and the
   *    ready HLS URL the screen needs to open on it.
   *
   * `player_disabled` is still a 503: an answer that is nothing but a player URL is meaningless
   * on a stack without a player, and that is checked before any read.
   */
  async preparePlayback(input: PreparePlaybackInput): Promise<PreparedPlayback> {
    this.requireEnabled();

    const hash = normalizeHash(input.hash);
    const title = input.title;
    if (hash === null) {
      return {
        status: 'magnet_unavailable',
        playback: this.unplayable('magnet_unavailable', title, input.origin),
      };
    }

    let torrents = await this.listOrNull();
    if (torrents === null) {
      return this.notPrepared(hash, title, 'player_unavailable', input.origin, 'listTorrents');
    }

    const alreadyThere = (list: PlayerTorrent[]): boolean => list.some((t) => t.hash === hash);
    let added = false;

    if (!alreadyThere(torrents)) {
      if (input.magnet === null) {
        return {
          status: 'magnet_unavailable',
          playback: this.unplayable('magnet_unavailable', title, input.origin),
        };
      }
      const accepted = await this.player.addTorrent(input.magnet);
      // The POST may have been cut by the short timeout while the player kept the add: a fresh
      // list is the only honest verdict on whether the torrent is there now.
      torrents = (await this.listOrNull()) ?? torrents;
      const landed = accepted || alreadyThere(torrents);
      if (!landed) {
        return this.notPrepared(hash, title, 'player_unavailable', input.origin, 'addTorrent');
      }
      added = true;
    }

    let playback: PlaybackDto;
    try {
      playback = await this.playbackFor(input);
    } catch (error) {
      if (!(error instanceof BadGatewayException)) throw error;
      this.logger.warn(
        `watch: playback of ${hash} failed after the player took the torrent: ${describe(error)}`,
      );
      return this.notPrepared(hash, title, 'player_unavailable', input.origin, 'playback');
    }

    const waitingForMetadata = !(torrents.find((t) => t.hash === hash)?.files.length ?? 0);
    return {
      status: added ? 'added' : 'present',
      playback:
        playback.mode === 'none' && waitingForMetadata
          ? this.awaitingData(hash, 0, title, input.origin)
          : playback,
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
  private async playbackFor(input: PreparePlaybackInput): Promise<PlaybackDto> {
    if (input.episodeId !== null) return this.forEpisode(input.episodeId, input.origin);
    if (input.queueItemId !== null) return this.forQueue(input.queueItemId, input.origin);
    throw new NotFoundException({ error: 'not_found' });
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
    return { status: 'unavailable', playback: this.unplayable(reason, title, origin, hash) };
  }

  /**
   * `mode:"live"` for a torrent the player has accepted but cannot name a file of yet.
   *
   * The deep link and the HLS URL are the two things the screen needs to open on "Aguardando
   * dados": index `0` is the contract's own first file (the proof route is
   * `/hls/<hash>/0/index.m3u8`), and it is the index the player serves as soon as metadata lands.
   * No subtitle claim is made — there is nothing to probe until the file exists.
   */
  private awaitingData(
    hash: string,
    fileIndex: number,
    title: string,
    origin?: string,
  ): PlaybackDto {
    const hls = this.hlsUrl(hash, fileIndex, origin);
    return {
      enabled: hls !== null,
      mode: 'live',
      hash,
      file_index: fileIndex,
      title,
      hls_url: hls,
      subtitle: noSubtitle(),
      playerUrl: this.publicPlayerUrl(origin),
      playerBaseUrl: this.publicPlayerBase(origin),
      playerToken: this.config.playerToken,
      reason: 'awaiting_data',
    };
  }

  /**
   * The three-way subtitle decision; never throws for a refused live translation.
   *
   * T41: the answer carries the chosen track, not just a boolean. With a PT-BR track in the file the
   * verdict is final — `translated:false`, the track named by ordinal/lang and **no** translation
   * request of either kind. This is the tracker's own negative rule: it no longer depends on the
   * player or the translator to notice that translating on top of a Portuguese track is wrong.
   */
  private async decideSubtitle(
    hash: string,
    fileIndex: number,
    target: PlaybackTarget,
    notes: string[],
  ): Promise<PlaybackSubtitleDto> {
    let info: PlayerSubtitleInfo;
    try {
      info = await this.player.subtitleInfo(hash, fileIndex);
    } catch (error) {
      if (error instanceof PlayerNotReadyError) {
        // The file is still being fetched: no track is knowable yet, and none is promised.
        notes.push('subtitle_pending');
        return noSubtitle();
      }
      if (error instanceof PlayerUnknownTorrentError) {
        // The pair vanished between the list and the probe: no subtitle is knowable, playback stands.
        notes.push('file_unknown');
        return noSubtitle();
      }
      throw this.unreachable('subtitle-info', error);
    }

    if (info.ptbr) {
      return {
        state: 'ptbr',
        source: 'embedded',
        translated: false,
        track: chosenTrack(info, 'embedded'),
      };
    }

    if (isTranslationDone(target.translation)) {
      return {
        state: 'ptbr',
        source: 'translated',
        translated: true,
        track: translatedTrack(),
      };
    }

    const live = await this.player.enableLiveTranslation(hash, fileIndex);
    if (live === null) notes.push('live_translation_unavailable');

    const note = await this.requestPermanentTranslation(target);
    if (note !== null) notes.push(note);

    return {
      state: live === null ? 'none' : 'live',
      source: 'none',
      // A refused live pair leaves nothing translated now; the permanent request may still land
      // later, but this answer does not promise a track it cannot serve.
      translated: live !== null,
      track: null,
    };
  }

  /**
   * The background half: ask the translator, through the hub, to translate the library file so the
   * next play has a stored track. A still-downloading episode has no library file to name yet, which
   * is a note (`translation_pending_import`), not a failure.
   */
  private async requestPermanentTranslation(target: PlaybackTarget): Promise<string | null> {
    if (target.libraryPath === null || target.libraryPath === '') {
      return 'translation_pending_import';
    }

    const episode = target.episode?.number ?? target.row.episodes.at(0);
    if (episode === undefined) return 'translation_pending_import';

    const accepted = await this.translation.request({
      downloadId: target.row.id,
      seriesId: target.row.seriesId,
      season: target.episode?.season ?? target.row.season,
      episode,
      path: target.libraryPath,
      title: target.episode?.title ?? '',
    });
    if (accepted) return null;

    this.logger.warn(`permanent translation could not be requested for ${target.libraryPath}`);
    return 'translation_request_failed';
  }

  /**
   * The queue row that produced an episode: the same rule `GET …/download` and the subtitle
   * subscriber use — the newest row covering `(series, season, episode)`, with an `imported` row
   * winning over a later re-grab because it is the one whose file is on disk.
   *
   * T71 narrows that: **the imported row only wins while the episode still has a file.** Once the
   * file is deleted and the episode is downloaded again (the "baixar de novo" path), the settled
   * imported row is history — its file is gone and it can only answer `no_file` — while the row
   * the submission just grabbed is the one the player is preparing. Preferring the dead row here
   * made a re-download answer `no_file` after the player had already accepted the torrent, which is
   * exactly the wait the TV then kept spinning on.
   */
  private async producingRow(episode: Episode): Promise<QueueItemWithContext | null> {
    const rows = await this.queue.listBySeriesWithContext(episode.seriesId);
    const covering = rows.filter(
      (row) => row.season === episode.season && row.episodes.includes(episode.number),
    );
    if (covering.length === 0) return null;

    const preferred = episode.hasFile
      ? covering
      : covering.filter((row) => row.state !== 'imported');
    const candidates = preferred.length > 0 ? preferred : covering;

    return (
      [...candidates].sort((left, right) => {
        const rank = Number(right.state === 'imported') - Number(left.state === 'imported');
        if (rank !== 0) return rank;
        return right.createdAt.localeCompare(left.createdAt);
      })[0] ?? null
    );
  }

  /** The newest translation delivery of one row, or `null` when the translator never answered. */
  private async translationOf(downloadId: string): Promise<{ status: string } | null> {
    const translations = await this.queue.findTranslations([downloadId]);
    return translations.get(downloadId) ?? null;
  }

  /** Library files of a queue row (one query); `[]` for a row that imported nothing yet. */
  private async importedFiles(row: QueueItem): Promise<{ episode: number; path: string }[]> {
    const files = await this.queue.listImportedFiles([row]);
    return files.get(row.id) ?? [];
  }

  /**
   * The library file behind a playback target, or `null` when the target has no file on disk (T73).
   *
   * Two shapes reach here: an episode route, which carries the episode (and its `has_file`), and a
   * queue route, which carries the row and the files that row imported — a row that imported a file
   * and still lists a torrent is exactly the case that used to stream the torrent.
   */
  private async libraryOf(
    target: PlaybackTarget,
    title: string,
    origin?: string,
  ): Promise<PlaybackDto | null> {
    if (target.episode !== null) return this.libraryFilePlayback(target.episode, title, origin);
    const path = target.libraryPath;
    if (path === null || path.trim() === '') return null;
    const file = this.libraryFile(path);
    if (file === null) return null;
    return this.filePlayback(file, title, origin);
  }

  /**
   * Fallback of `playbackOf` for the routes that reach it with a queue row: a row still downloading
   * is left to the torrent branch (a half-copied file must never be served as "complete"), every
   * other verdict asks the library.
   */
  private async libraryFallback(
    target: PlaybackTarget,
    title: string,
    origin?: string,
  ): Promise<PlaybackDto | null> {
    if (target.episode === null || target.row.state === 'downloading') return null;
    return this.libraryPlayback(target.episode, title, origin);
  }

  /**
   * The episode as the file it already is: no torrent, no infohash, no file index.
   *
   * `episode_files.path` is where the importer put the file, `source_path` the name the torrent gave
   * it; both are tried, because an in-place download records the same absolute path in each while a
   * scan may fill only one. A path is only usable when `realpath` lands inside `LIBRARY_PATH` and it
   * is a regular file — the player repeats that check against its own `LIBRARY_ROOT`, so a stale row
   * cannot talk either side into reading outside the library.
   *
   * T73: this is the answer every episode that has a file gets, whether or not a queue row still
   * names a torrent for it (see `libraryOf`). `null` means only one thing — there is no file to
   * serve — and the caller keeps its own verdict; a path that was recorded and has since vanished
   * answers `mode:"none"` with `reason:"file_missing"` instead, never `live`: there is nothing
   * downloading.
   */
  private async libraryPlayback(
    episode: Episode | null,
    title: string | null,
    origin?: string,
  ): Promise<PlaybackDto | null> {
    if (episode === null) return null;
    const playable = await this.libraryFilePlayback(episode, title, origin);
    if (playable !== null) return playable;
    if (!episode.hasFile) return null;
    if (libraryCandidates(episode).length === 0) return null;
    return { ...this.base('none', null, null, title, origin), reason: 'file_missing' };
  }

  /**
   * The library file of an episode as a playback, or `null` when there is no usable file on disk.
   *
   * T73: this is the answer that wins over the torrent. A queue row is a *download* record — the
   * torrent it names, which the player may still carry, is the remuxed stream of whatever that
   * download produced: its duration is only the part already segmented, and its subtitle probe sees
   * the segmenter's tracks instead of the file's. The imported file is the complete copy, with the
   * full duration and every embedded track, so an episode that has one never plays the torrent.
   */
  private async libraryFilePlayback(
    episode: Episode | null,
    title: string | null,
    origin?: string,
  ): Promise<PlaybackDto | null> {
    if (episode === null) return null;
    const candidates = libraryCandidates(episode);
    // T47: `has_file` is the server's own statement that this episode has a file. A row that says
    // otherwise never plays from a path left on disk, and the verdict/probe of that path is dropped
    // so a later import cannot inherit it.
    if (!episode.hasFile) {
      this.forgetFiles(candidates);
      return null;
    }

    for (const candidate of candidates) {
      const file = this.libraryFile(candidate);
      if (file !== null) return this.filePlayback(file, title ?? '', origin);
    }
    // The recorded file is gone: its cached probe (and any failure verdict) is a fact about a file
    // that no longer exists, so it goes away with it.
    this.forgetFiles(candidates);
    return null;
  }

  /** Absolute real path of a library file inside `LIBRARY_PATH`, or `null` when unusable. */
  private libraryFile(path: string): string | null {
    return resolveLibraryFile(this.config.libraryPath, path);
  }

  /**
   * `mode:"file"` answer for a library file, with the local deep link.
   *
   * The ref is the absolute path in base64url — the player decodes it and validates it against its
   * own `LIBRARY_ROOT`, so both containers must mount the library at the same path (the stack mounts
   * `/animes` on the api and the player for exactly this reason).
   *
   * T52: `enabled` is the player's verdict about this exact file, not a URL the config could build.
   * The probe below answers "can the player open it"; a refusal (a 404 for the ref, a path that is
   * not a regular file inside the library) leaves `enabled:false` with the reason, so the screen
   * never opens a player over a file the player just said it cannot serve.
   */
  private async filePlayback(path: string, title: string, origin?: string): Promise<PlaybackDto> {
    const ref = libraryRef(path);
    const notes = ['library_file'];
    const hls = this.localHlsUrl(ref, origin);
    if (hls === null) notes.push('player_url_unset');

    // T41: the library file gets the same probe the torrent pair gets. The answer used to be a
    // blind `{state:"none"}`, so the screen painted "sem legenda" over a file carrying PT-BR.
    const subtitle = await this.probeLibrarySubtitle(path, ref, notes);

    // The verdict of that probe (or of the remembered one for a cached probe): `ok` only when the
    // player answered about this file. A file the player refused is never "enabled", whatever URL
    // the config could build for it — that URL is exactly what opened the black player.
    const verdict = this.verdictFor(path);
    if (verdict === null) notes.push('player_unverified');
    else if (!verdict.ok && verdict.reason !== null) notes.push(verdict.reason);

    return {
      // T47/T52: a file the player could not confirm it can serve is not "enabled".
      enabled: hls !== null && verdict?.ok === true,
      mode: 'file',
      hash: null,
      file_index: null,
      title,
      hls_url: hls,
      subtitle,
      playerUrl: this.localPlayerUrl(ref, origin),
      playerBaseUrl: this.publicPlayerBase(origin),
      playerToken: this.config.playerToken,
      reason: notes.join(','),
    };
  }

  /**
   * `GET /api/local/subtitle-info?ref=…`, cached for `LOCAL_SUBTITLE_CACHE_MS` per file **and
   * mtime**.
   *
   * A library file that cannot be probed is still a playable file: a 503 (not segmented yet) or a
   * 404 (the file vanished between the stat and the call) is a note, never a failed playback. Only
   * a player that does not answer at all is the documented 502 — the same split the torrent branch
   * uses.
   */
  private async probeLibrarySubtitle(
    path: string,
    ref: string,
    notes: string[],
  ): Promise<PlaybackSubtitleDto> {
    const key = `${path}\u0000${fileMtime(path)}`;
    const cached = this.localProbes.get(key);
    if (cached !== undefined && Date.now() - cached.at < LOCAL_SUBTITLE_CACHE_MS) {
      return subtitleFromInfo(cached.info);
    }

    let info: PlayerSubtitleInfo;
    try {
      info = await this.player.localSubtitleInfo(ref);
    } catch (error) {
      // T47: every outcome is also a verdict about the file, remembered for the episode list.
      this.recordVerdict(path, playerFileVerdict(error));
      if (error instanceof PlayerNotReadyError) {
        notes.push('subtitle_pending');
        return noSubtitle();
      }
      if (error instanceof PlayerUnknownTorrentError) {
        notes.push('library_file_unknown');
        return noSubtitle();
      }
      throw this.unreachable('local subtitle-info', error);
    }

    this.recordVerdict(path, playerFileOk());
    this.rememberProbe(key, info);
    return subtitleFromInfo(info);
  }

  /**
   * The T47 probe: "can the player open this file, right now?" — the second fact beside "the bytes
   * are in place".
   *
   * Called by the importer once the files are placed and by the series screen's retry, so the same
   * path answers the same verdict on both. It never throws: a player that does not answer is a
   * verdict (`player_unreachable`), not a failed import — the file is on disk either way, and the
   * episode row is where the failure belongs. A stack without a player has nothing to verify
   * against, so the file is never judged by the player's absence.
   */
  async verifyLibraryFile(path: string): Promise<PlayerFileVerdict> {
    const target = resolveLibraryFile(this.config.libraryPath, path);
    if (target === null) {
      const verdict: PlayerFileVerdict = { ok: false, reason: 'file_missing' };
      this.recordVerdict(path, verdict);
      return verdict;
    }
    if (!this.config.playerEnabled) return playerFileOk();

    try {
      await this.probeLibrarySubtitle(target, libraryRef(target), []);
    } catch {
      // `probeLibrarySubtitle` already recorded the verdict; the 502 it threw belongs to the
      // playback route, not to the import.
    }
    return this.verdictFor(target) ?? playerFileOk();
  }

  /** The remembered verdict of one library file, or `null` when it was never probed (or the file
   * changed since). Cheap and offline: the episode list calls it once per row.
   */
  verdictFor(path: string): PlayerFileVerdict | null {
    const key = resolveLibraryFile(this.config.libraryPath, path);
    if (key === null) return null;
    const entry = this.fileVerdicts.get(key);
    if (entry === undefined) return null;
    // A new mtime is a new file: yesterday's verdict cannot speak for it (T41's rule, T47's use).
    if (entry.mtime !== fileMtime(key)) {
      this.fileVerdicts.delete(key);
      return null;
    }
    return entry.verdict;
  }

  /**
   * Probes a file again only when its last verdict was a failure (T47).
   *
   * The playback route is the retry the screen offers for a preparation failure ("Tentar
   * novamente"), so a file that was judged broken is judged again on every playback read — never a
   * file that already passed, which would cost a probe per click for no answer.
   */
  private async reverifyFailedFile(episode: Episode): Promise<void> {
    const path = episode.file?.path;
    if (!episode.hasFile || path === undefined || path === null) return;
    if (this.verdictFor(path)?.ok !== false) return;
    await this.verifyLibraryFile(path);
  }

  /** Drops the verdict and the cached probe of paths a delete removed (T47). */
  forgetFiles(paths: readonly (string | null | undefined)[]): void {
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      const key = resolveLibraryFile(this.config.libraryPath, candidate) ?? resolve(candidate);
      this.fileVerdicts.delete(key);
      const prefix = `${key}\u0000`;
      for (const probeKey of [...this.localProbes.keys()]) {
        if (probeKey.startsWith(prefix)) this.localProbes.delete(probeKey);
      }
    }
  }

  /**
   * The player half of a delete (T52): stop the player's session of the files that just left the
   * library and drop their cached HLS segments.
   *
   * Two things make this safe to call from the delete flow:
   *
   * - it never throws and never fails the delete — a player that is down is a *pending* stop, not an
   *   error, and the user's file is gone either way;
   * - what the api answers about the episode does not depend on it: the row has no file, so
   *   `…/playback` refuses it whatever the player still caches. The pending stop is retried by
   *   `retryPendingSessions` on the next cycle, and the log line is what makes a stuck player
   *   diagnosable.
   *
   * Both the recorded path and its canonical form are tried: playtime built the player's ref from
   * the `realpath` (`resolveLibraryFile`), while a delete may already have unlinked the file — the
   * ref the player keyed the session by is either of the two, so both are offered and the player
   * answers 404 for the one it does not know.
   */
  async releaseSessions(
    paths: readonly (string | null | undefined)[],
  ): Promise<PlayerSessionRelease> {
    let refused = 0;
    let stopped = 0;
    for (const ref of this.sessionRefs(paths)) {
      let accepted = false;
      try {
        accepted = await this.player.stopLibrarySession(ref);
      } catch (error) {
        this.logger.warn(`player stop of ${ref} failed: ${describe(error)}`);
      }
      if (accepted) {
        stopped += 1;
        this.pendingSessions.delete(ref);
        continue;
      }
      refused += 1;
      this.rememberPendingSession(ref);
    }

    if (refused > 0) {
      this.logger.warn(
        `player did not confirm the stop of ${refused} deleted file session(s); ${this.pendingSessions.size} pending for the next cycle`,
      );
    }
    return {
      stopped,
      pending: this.pendingSessions.size,
      incomplete: this.pendingSessions.size > 0,
    };
  }

  /**
   * Retries the stops an unreachable player refused (T52) and answers how many are still pending.
   *
   * Called by the delete flow (awaited) and by every playback read (not awaited): a stack with no
   * poller still retries, and a playback click never waits on a player that is already known to be
   * slow. Never throws — a stop is bookkeeping, not a request outcome.
   */
  async retryPendingSessions(): Promise<number> {
    if (this.pendingSessions.size === 0) return 0;

    for (const [ref, attempts] of [...this.pendingSessions]) {
      let stopped = false;
      try {
        stopped = await this.player.stopLibrarySession(ref);
      } catch (error) {
        this.logger.warn(`player stop retry of ${ref} failed: ${describe(error)}`);
      }
      if (stopped) {
        this.pendingSessions.delete(ref);
        this.logger.log(
          `player dropped the session of a deleted file after ${attempts} retry(ies)`,
        );
        continue;
      }
      this.pendingSessions.set(ref, attempts + 1);
    }
    return this.pendingSessions.size;
  }

  /** Refs a delete's paths can carry: the recorded one and the canonical one, deduped. */
  private sessionRefs(paths: readonly (string | null | undefined)[]): string[] {
    const refs = new Set<string>();
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      refs.add(libraryRef(resolve(candidate)));
      const canonical = resolveLibraryFile(this.config.libraryPath, candidate);
      if (canonical !== null) refs.add(libraryRef(canonical));
    }
    return [...refs];
  }

  /** Records one refused stop, evicting the oldest ref when the bounded map is full. */
  private rememberPendingSession(ref: string): void {
    if (!this.pendingSessions.has(ref) && this.pendingSessions.size >= PENDING_SESSIONS_MAX) {
      const oldest = this.pendingSessions.keys().next().value;
      if (oldest !== undefined) {
        this.pendingSessions.delete(oldest);
        this.logger.warn(
          `forgetting the oldest pending player stop (${oldest}): the queue is full`,
        );
      }
    }
    this.pendingSessions.set(ref, this.pendingSessions.get(ref) ?? 0);
  }

  /** Stores one verdict against the canonical file, keyed by its `mtime` at probe time. */
  private recordVerdict(path: string, verdict: PlayerFileVerdict): void {
    const key = resolveLibraryFile(this.config.libraryPath, path);
    if (key === null) return;
    const mtime = fileMtime(key);
    if (mtime === 0) return;
    if (!this.fileVerdicts.has(key) && this.fileVerdicts.size >= FILE_VERDICT_MAX) {
      const oldest = this.fileVerdicts.keys().next().value;
      if (oldest !== undefined) this.fileVerdicts.delete(oldest);
    }
    this.fileVerdicts.set(key, { mtime, verdict });
  }

  /** Stores one probe, evicting the oldest entry when the bounded map is full. */
  private rememberProbe(key: string, info: PlayerSubtitleInfo): void {
    if (this.localProbes.size >= LOCAL_SUBTITLE_CACHE_MAX) {
      const oldest = this.localProbes.keys().next().value;
      if (oldest !== undefined) this.localProbes.delete(oldest);
    }
    this.localProbes.set(key, { at: Date.now(), info });
  }

  /** `{PLAYER_URL}/hls/local/{ref}/master.m3u8`, token included when the player needs one. */
  private localHlsUrl(ref: string, origin?: string): string | null {
    const base = this.playerBase(origin).replace(/\/+$/, '');
    if (base === '') return null;
    const query =
      this.config.playerToken === '' ? '' : `?token=${encodeURIComponent(this.config.playerToken)}`;
    return `${base}/hls/local/${ref}/master.m3u8${query}`;
  }

  /** Public player base plus `local=<ref>&autoplay=1`: the iframe opens straight on the file. */
  private localPlayerUrl(ref: string, origin?: string): string {
    const base = this.publicPlayerUrl(origin);
    if (base === '') return '';
    const join = base.endsWith('?') || base.endsWith('&') ? '' : base.includes('?') ? '&' : '?';
    return `${base}${join}local=${ref}&autoplay=1`;
  }

  /** `{PLAYER_URL}/hls/{hash}/{index}/master.m3u8`, token included when the player needs one. */
  private hlsUrl(hash: string, fileIndex: number, origin?: string): string | null {
    const base = this.playerBase(origin).replace(/\/+$/, '');
    if (base === '') return null;
    const query =
      this.config.playerToken === '' ? '' : `?token=${encodeURIComponent(this.config.playerToken)}`;
    return `${base}/hls/${encodeURIComponent(hash)}/${fileIndex}/master.m3u8${query}`;
  }

  /** `PLAYER_URL`, with a loopback base rewritten to the host the client actually used. */
  private playerBase(origin?: string): string {
    return resolvePlayerBase(this.config.playerUrl, origin);
  }

  /**
   * `PLAYER_URL` with the token already in the query string, which is what the web receives.
   *
   * The token used to travel in the bundle (`VITE_PLAYER_TOKEN`): a build-time secret and a rebuild
   * on every rotation. The api holds the same value (`PLAYER_TOKEN`, sent as `X-Player-Token`), so it
   * hands the web a ready base instead — `?token=<url-encoded>`, `&` when the configured URL already
   * carries a query, and nothing at all when the player runs without a token. The web appends
   * `hash`/`index`/`autoplay` to this base, so the credential never has to exist in the bundle.
   */
  private publicPlayerUrl(origin?: string): string {
    const base = this.playerBase(origin);
    if (base === '') return '';
    if (this.config.playerToken === '') return base;

    const token = `token=${encodeURIComponent(this.config.playerToken)}`;
    if (base.endsWith('?') || base.endsWith('&')) return `${base}${token}`;
    return `${base}${base.includes('?') ? '&' : '?'}${token}`;
  }

  /**
   * The same public origin, **without** the credential (T38).
   *
   * `playerUrl` was built for an iframe or a `location.href`, where the token has to travel in the
   * query string. The player UI library takes the two apart — `mount(el, {baseUrl, token})` — and
   * appends `?token=` itself where the player wants it, so handing it a base that already carries
   * one would produce `?token=a&token=b`. Same host rewrite as `playerUrl` (a loopback
   * `PLAYER_URL` becomes the request's own host), no query rewriting at all.
   */
  private publicPlayerBase(origin?: string): string {
    return this.playerBase(origin);
  }

  private base(
    mode: 'none',
    hash: string | null,
    fileIndex: number | null,
    title: string | null,
    origin?: string,
  ): PlaybackDto {
    return {
      // T47: an unplayable answer is `enabled:false`. The flag means "there is a verified HLS url
      // to open", and the web hides the player on it — which is what removes the black player with
      // a "download parado" caption from the screen.
      enabled: false,
      mode,
      hash,
      file_index: fileIndex,
      title: title ?? '',
      hls_url: null,
      subtitle: noSubtitle(),
      playerUrl: this.publicPlayerUrl(origin),
      playerBaseUrl: this.publicPlayerBase(origin),
      playerToken: this.config.playerToken,
    };
  }

  /**
   * `mode:"none"` answer: nothing playable, one reason, no subtitle claim.
   *
   * `hash` is named when the torrent is known but unusable right now (a player that cannot be
   * reached still has a torrent identity in the answer, so the screen can retry on the same one).
   */
  private unplayable(
    reason: string,
    title: string | null,
    origin?: string,
    hash: string | null = null,
  ): PlaybackDto {
    return { ...this.base('none', hash, null, title, origin), reason };
  }

  /**
   * T47's log line: the player may still carry the finished torrent, but it is not the library copy
   * of this episode any more. One line per refusal, so an operator reading the log sees why a row
   * that looks "Baixado" in the queue answers `no_file`.
   */
  private logRemovedFile(row: QueueItem, subject: string): void {
    this.logger.log(
      `playback: ${subject} has no library file (removed from ${row.id}); the player's torrent is not played as a file`,
    );
  }

  private requireEnabled(): void {
    if (!this.config.playerEnabled)
      throw new ServiceUnavailableException({ error: 'player_disabled' });
  }

  private unreachable(what: string, error: unknown): BadGatewayException {
    this.logger.warn(
      `player ${what} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new BadGatewayException({ error: 'player_unreachable' });
  }
}

/**
 * What `POST …/watch` hands the player (T37 F6 S3).
 *
 * `hash`/`magnet` are the torrent itself, `episodeId`/`queueItemId` the identity whose playback
 * is answered (the same pair `playbackOf` already knows how to resolve), `title` the name an
 * answer has to carry while no torrent names the file yet.
 */
export interface PreparePlaybackInput {
  /** Lower-case infohash of the torrent the episode needs, or `null` when the release has none. */
  hash: string | null;
  /** Magnet to hand the player when it does not carry the torrent yet; `null` when unbuildable. */
  magnet: string | null;
  /** Persisted episode id, or `null` for a synthetic row (then the queue route answers). */
  episodeId: string | null;
  /** Queue row the episode belongs to (`null` only for a library file, which never gets here). */
  queueItemId: string | null;
  title: string;
  /** The request's `Host`, for the loopback rewrite of the player URLs. */
  origin?: string;
}

/**
 * `present` — the player already had the torrent (nothing written anywhere);
 * `added` — this call handed it over; `unavailable`/`magnet_unavailable` — the playback is a
 * `mode:"none"` answer carrying the reason.
 */
export type PreparedPlaybackStatus = 'present' | 'added' | 'unavailable' | 'magnet_unavailable';

export interface PreparedPlayback {
  playback: PlaybackDto;
  status: PreparedPlaybackStatus;
}

/** Everything the decision needs about the row being played. */
interface PlaybackTarget {
  row: QueueItem;
  /** The episode behind the request, or `null` for the queue route (a row may cover a pack). */
  episode: Episode | null;
  /** Newest `queue_item_translations` delivery of the row, or `null`. */
  translation: { status: string } | null;
  /** Library file to ask the translator for, or `null` while the episode is still downloading. */
  libraryPath: string | null;
  /** The torrent's own name for that file (`episode_files.source_path`), the index hint. */
  torrentPath: string | null;
  /**
   * T47: the library file of this episode was deleted after the torrent imported it, so the
   * player's completed copy must not be served as "the file".
   */
  fileRemoved: boolean;
}

/** `/^[1-9]\d*$/` or 404: a malformed id names an episode that does not exist. */
const requireEpisodeId = (rawId: string): number => {
  const text = typeof rawId === 'string' ? rawId.trim() : '';
  if (!/^\d+$/.test(text)) throw new NotFoundException({ error: 'not_found' });
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) throw new NotFoundException({ error: 'not_found' });
  return id;
};

const normalizeHash = (infoHash: string | null): string | null => {
  const hash = (infoHash ?? '').trim().toLowerCase();
  return hash === '' ? null : hash;
};

/** A finished torrent is the only one that plays as a file; `downloading` is live by definition. */
const isLive = (row: QueueItem, torrent: PlayerTorrent): boolean =>
  row.state === 'downloading' || torrent.percentDone < 1;

/**
 * States that legitimately have no library file yet (T45): the download is still on its way, so
 * `assistir enquanto baixa` may play it. Anything else — `imported` above all — with no file is a
 * file that was deleted, and no cached torrent identity may bring it back.
 */
const DOWNLOAD_IN_FLIGHT_STATES: readonly QueueState[] = [
  'queued',
  'published',
  'downloading',
  'importing',
];

const isDownloadInFlight = (state: QueueState): boolean =>
  DOWNLOAD_IN_FLIGHT_STATES.includes(state);

/**
 * Paths an episode records for its library file, in the order they are tried (T73).
 *
 * `path` is where the importer put the file, `source_path` the name the torrent gave it — an
 * in-place download writes the same absolute path in both, a scan may fill only one. Empty strings
 * are dropped here so the loop that stats them has nothing to special-case.
 */
const libraryCandidates = (episode: Episode): string[] =>
  [episode.file?.path, episode.file?.sourcePath].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '',
  );

/**
 * Whether the library file of this episode was deleted after its torrent imported it (T47).
 *
 * The removal is written by `DELETE …/episodes/:s/:n/file` on the queue rows that imported the
 * episode, so it is the one signal that says "the file the player still carries is not ours any
 * more". An episode of a pack that was never imported carries no such mark and keeps playing from
 * the player's torrent.
 */
const deletedFromLibrary = (row: QueueItem, episodeNumber: number): boolean =>
  (row.removedEpisodes ?? []).includes(episodeNumber);

/** The translator's success value is `ok`; `done` is accepted for the contract's own wording. */
const isTranslationDone = (translation: { status: string } | null): boolean => {
  const status = translation?.status.trim().toLowerCase() ?? '';
  return status === 'ok' || status === 'done';
};

/** Message of an unknown thrown value, for the log lines of the watch path. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** No subtitle to serve, with the T41 fields present instead of absent. */
const noSubtitle = (): PlaybackSubtitleDto => ({
  state: 'none',
  source: 'none',
  translated: false,
  track: null,
});

/** The synthetic track a stored `queue_item_translations` delivery stands for (T41). */
const translatedTrack = (): PlaybackSubtitleTrackDto => ({
  ordinal: 0,
  index: null,
  lang: 'pt-BR',
  title: 'Português',
  source: 'translated',
});

/**
 * The verdict of one player probe, with the chosen track (T41).
 *
 * `ptbr` is the engine's answer; the track itself is resolved here with the *same* predicate the
 * engine uses (`_is_portuguese`): language tag **and** stream title split into whole tokens. A file
 * whose Portuguese track is tagged `und` and titled "Português" is therefore found by the tracker
 * too — the tag alone used to send the player to the first (English) track.
 */
const subtitleFromInfo = (info: PlayerSubtitleInfo): PlaybackSubtitleDto => {
  if (!info.ptbr) return noSubtitle();
  return {
    state: 'ptbr',
    source: 'embedded',
    translated: false,
    track: chosenTrack(info, 'embedded'),
  };
};

/** The PT-BR track the verdict names, or the engine's default when no title/tag matched. */
const chosenTrack = (
  info: PlayerSubtitleInfo,
  source: 'embedded' | 'translated',
): PlaybackSubtitleTrackDto | null => {
  const tracks = info.tracks;
  const portuguese = tracks.filter(isPortugueseTrack);
  const fallback =
    info.defaultOrdinal !== undefined && info.defaultOrdinal !== null
      ? tracks[info.defaultOrdinal]
      : undefined;
  const chosen = portuguese.find((track) => track.default === true) ?? portuguese[0] ?? fallback;
  if (chosen === undefined) return null;

  const ordinal = tracks.indexOf(chosen);
  return {
    ordinal: ordinal < 0 ? 0 : ordinal,
    index: Number.isInteger(chosen.index) ? chosen.index : null,
    lang: chosen.lang,
    title: chosen.title,
    source,
  };
};

/**
 * The engine's Portuguese predicate, reproduced so both sides agree on the same track.
 *
 * Whole tokens only: `pt`, `ptbr`, `por`, `pob`, `pb`, `bra` as the language, or a title token
 * starting with `portug`/`brazil`/`brasil`. A bare prefix test on the tag is exactly the defect
 * that left a `por` track unrecognised by the bundle.
 */
const isPortugueseTrack = (track: PlayerSubtitleTrack): boolean => {
  const tokens = `${track.lang} ${track.title}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== '');
  if (tokens.some((token) => PT_LANG_PREFERENCE.has(token))) return true;
  return tokens.some((token) => PT_TITLE_WORDS.some((word) => token.includes(word)));
};

const PT_LANG_PREFERENCE = new Set(['pt', 'ptbr', 'por', 'pob', 'pb', 'bra']);
const PT_TITLE_WORDS = ['portug', 'brazil', 'brasil'] as const;

/** `mtime` of a file already proven to be a regular file; `0` when it vanished in the meantime. */
const fileMtime = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};
