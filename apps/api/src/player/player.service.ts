import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, QueueRepository } from '../db/ports.js';
import type { Episode, QueueItem, QueueItemWithContext } from '../db/types.js';
import type { PlaybackDto, PlaybackSubtitleDto } from './dto/playback.dto.js';
import { PlayerUnknownTorrentError } from './player.port.js';
import type { PlayerPort, PlayerTorrent, TranslationDispatcherPort } from './player.port.js';
import { PLAYBACK_TRANSLATION_PORT, PLAYER_PORT } from './player.port.js';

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
 * and file index, while a *library file* — the episode already on disk, with no torrent in the queue
 * or in the player — answers `hash:null`, `file_index:null` and a `/hls/local/<ref>/master.m3u8` URL
 * plus a `?local=<ref>` deep link (`reason:"library_file"`). When the recorded file is gone the
 * answer is `none` + `reason:"file_missing"`: an absent file is never dressed up as `live`.
 *
 * Errors are the three the contract names and nothing else: `503 player_disabled` (feature off,
 * checked before any read), `404 not_found` (episode/queue row does not exist) and
 * `502 player_unreachable` (the player did not answer). A raw 500 is never a documented outcome.
 */
@Injectable()
export class PlayerService {
  private readonly logger = new Logger(PlayerService.name);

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
    const id = requireEpisodeId(rawId);

    const episode = await this.episodes.findById(id);
    if (episode === null) throw new NotFoundException({ error: 'not_found' });

    const row = await this.producingRow(episode);
    if (row === null) {
      // No torrent ever produced this episode: it may still be sitting in the library (imported by
      // an earlier flow or registered by the library scan), which the player serves as a file.
      return (
        this.libraryPlayback(episode, episode.title, origin) ??
        this.unplayable('no_download', episode.title, origin)
      );
    }

    const translation = await this.translationOf(row.id);
    return this.playbackOf(
      {
        row,
        episode,
        translation,
        libraryPath: episode.file?.path ?? null,
        torrentPath: episode.file?.sourcePath ?? null,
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
        // of the torrent is the index the row plays (the same fallback `pickIndex` applies).
        torrentPath: null,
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

    if (hash === null) {
      return this.libraryFallback(target, title, origin) ?? this.unplayable('no_info_hash', title);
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
        this.libraryFallback(target, title, origin) ?? {
          ...this.base('none', hash, null, title, origin),
          reason: 'torrent_not_in_player',
        }
      );
    }

    const fileIndex = pickIndex(torrent, target.torrentPath);
    if (fileIndex === null) {
      return (
        this.libraryFallback(target, torrent.name, origin) ?? {
          ...this.base('none', hash, null, torrent.name, origin),
          reason: 'file_unknown',
        }
      );
    }

    const mode = isLive(target.row, torrent) ? 'live' : 'file';
    const hls = this.hlsUrl(hash, fileIndex, origin);
    if (hls === null) notes.push('player_url_unset');

    const subtitle = await this.decideSubtitle(hash, fileIndex, target, notes);

    return {
      enabled: true,
      mode,
      hash,
      file_index: fileIndex,
      title: torrent.name !== '' ? torrent.name : title,
      hls_url: hls,
      subtitle,
      playerUrl: this.publicPlayerUrl(origin),
      ...(notes.length === 0 ? {} : { reason: notes.join(',') }),
    };
  }

  /** The three-way subtitle decision; never throws for a refused live translation. */
  private async decideSubtitle(
    hash: string,
    fileIndex: number,
    target: PlaybackTarget,
    notes: string[],
  ): Promise<PlaybackSubtitleDto> {
    let embedded: boolean;
    try {
      embedded = (await this.player.subtitleInfo(hash, fileIndex)).ptbr;
    } catch (error) {
      if (error instanceof PlayerUnknownTorrentError) {
        // The pair vanished between the list and the probe: no subtitle is knowable, playback stands.
        notes.push('file_unknown');
        return { state: 'none', source: 'none' };
      }
      throw this.unreachable('subtitle-info', error);
    }

    if (embedded) return { state: 'ptbr', source: 'embedded' };

    if (isTranslationDone(target.translation)) return { state: 'ptbr', source: 'translated' };

    const live = await this.player.enableLiveTranslation(hash, fileIndex);
    if (live === null) notes.push('live_translation_unavailable');

    const note = await this.requestPermanentTranslation(target);
    if (note !== null) notes.push(note);

    return live === null ? { state: 'none', source: 'none' } : { state: 'live', source: 'none' };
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
   */
  private async producingRow(episode: Episode): Promise<QueueItemWithContext | null> {
    const rows = await this.queue.listBySeriesWithContext(episode.seriesId);
    const covering = rows.filter(
      (row) => row.season === episode.season && row.episodes.includes(episode.number),
    );
    if (covering.length === 0) return null;

    return (
      [...covering].sort((left, right) => {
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
   * Fallback of `playbackOf` for the routes that reach it with a queue row: a row still downloading
   * is left to the torrent branch (a half-copied file must never be served as "complete"), every
   * other verdict asks the library.
   */
  private libraryFallback(
    target: PlaybackTarget,
    title: string,
    origin?: string,
  ): PlaybackDto | null {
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
   * `null` means "this episode has no library file to speak of" (the caller keeps its own verdict);
   * a file that was recorded but is gone answers `mode:"none"` with `reason:"file_missing"` — never
   * `live`: there is nothing downloading.
   */
  private libraryPlayback(
    episode: Episode | null,
    title: string | null,
    origin?: string,
  ): PlaybackDto | null {
    if (episode === null) return null;
    const candidates = [episode.file?.path, episode.file?.sourcePath].filter(
      (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '',
    );
    if (candidates.length === 0) return null;

    for (const candidate of candidates) {
      const file = this.libraryFile(candidate);
      if (file !== null) return this.filePlayback(file, title ?? '', origin);
    }
    return { ...this.base('none', null, null, title, origin), reason: 'file_missing' };
  }

  /** Absolute real path of a library file inside `LIBRARY_PATH`, or `null` when unusable. */
  private libraryFile(path: string): string | null {
    try {
      const root = realpathSync(resolve(this.config.libraryPath));
      const target = realpathSync(resolve(path));
      const inside = target === root || target.startsWith(root + sep);
      if (!inside) return null;
      return statSync(target).isFile() ? target : null;
    } catch {
      // Missing file, dangling symlink, unreadable directory: nothing to play.
      return null;
    }
  }

  /**
   * `mode:"file"` answer for a library file, with the local deep link.
   *
   * The ref is the absolute path in base64url — the player decodes it and validates it against its
   * own `LIBRARY_ROOT`, so both containers must mount the library at the same path (the stack mounts
   * `/animes` on the api and the player for exactly this reason).
   */
  private filePlayback(path: string, title: string, origin?: string): PlaybackDto {
    const ref = Buffer.from(path, 'utf8').toString('base64url');
    const notes = ['library_file'];
    const hls = this.localHlsUrl(ref, origin);
    if (hls === null) notes.push('player_url_unset');

    return {
      enabled: true,
      mode: 'file',
      hash: null,
      file_index: null,
      title,
      hls_url: hls,
      // The player probes and serves the file's own tracks from the same path; the api holds no
      // verdict about them until it asks, so it promises nothing.
      subtitle: { state: 'none', source: 'none' },
      playerUrl: this.localPlayerUrl(ref, origin),
      reason: notes.join(','),
    };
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

  /** Host part of the request's `Host` header; loopback and empty mean "não sei" -> `''`. */
  private static hostOf(origin?: string): string {
    if (origin === undefined || origin === '') return '';
    const first = origin.split(',')[0]?.trim() ?? '';
    const host = first.split(':')[0] ?? '';
    if (host === '' || host === '127.0.0.1' || host === 'localhost' || host === '::1') return '';
    return host;
  }

  /**
   * `PLAYER_URL` configured with `127.0.0.1` only works for a browser running on the same host: any
   * other machine resolves 127.0.0.1 to itself and the iframe answers "refused to connect". When the
   * base is loopback the request's own host replaces it (same scheme, same port), so the LAN address
   * the operator is already using for the api is the one the player gets. A non-loopback base is
   * respected verbatim — that is the deploy with a domain/ingress.
   */
  private playerBase(origin?: string): string {
    const base = this.config.playerUrl;
    if (base === '') return '';
    const host = PlayerService.hostOf(origin);
    if (host === '') return base;
    try {
      const url = new URL(base);
      const loopback =
        url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
      if (!loopback) return base;
      url.hostname = host;
      return url.toString().replace(/\/+$/, '');
    } catch {
      return base;
    }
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

  private base(
    mode: 'none',
    hash: string | null,
    fileIndex: number | null,
    title: string | null,
    origin?: string,
  ): PlaybackDto {
    return {
      enabled: true,
      mode,
      hash,
      file_index: fileIndex,
      title: title ?? '',
      hls_url: null,
      subtitle: { state: 'none', source: 'none' },
      playerUrl: this.publicPlayerUrl(origin),
    };
  }

  /** `mode:"none"` answer: nothing playable, one reason, no subtitle claim. */
  private unplayable(reason: string, title: string | null, origin?: string): PlaybackDto {
    return { ...this.base('none', null, null, title, origin), reason };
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

/** The translator's success value is `ok`; `done` is accepted for the contract's own wording. */
const isTranslationDone = (translation: { status: string } | null): boolean => {
  const status = translation?.status.trim().toLowerCase() ?? '';
  return status === 'ok' || status === 'done';
};

const VIDEO_EXTENSIONS = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts)$/i;

/** The only files a player can stream: the biggest video of the torrent unless a name is known. */
const pickIndex = (torrent: PlayerTorrent, torrentPath: string | null): number | null => {
  const videos = torrent.files.filter((file) => VIDEO_EXTENSIONS.test(file.name));
  if (videos.length === 0) return null;

  if (torrentPath !== null && torrentPath !== '') {
    const wanted = basename(torrentPath);
    const match = videos.find((file) => basename(file.name) === wanted);
    if (match !== undefined) return match.index;
  }

  return videos.reduce((best, file) => (file.length > best.length ? file : best)).index;
};

const basename = (path: string): string => path.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';
