import { Inject, Injectable, Logger } from '@nestjs/common';
import { normaliseInfoHashOrNull } from '../../../../packages/domain/src/hash.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { resolveWatchedRemainingRatio } from '../db/config.js';
import { EPISODE_PROGRESS_REPOSITORY, EPISODE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeProgressRepository, EpisodeRepository } from '../db/ports.js';
import type { EpisodeProgress } from '../db/types.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { libraryRef, resolveLibraryFile } from '../player/library-file.js';
import { PLAYER_PORT } from '../player/player.port.js';
import type { PlayerPort, PlayerTorrent } from '../player/player.port.js';
import { localThumbUrl, pickVideoIndex, thumbSeconds, torrentThumbUrl } from '../player/thumb.js';
import { progressOf } from './progress.dto.js';

/**
 * The two T37 F5 facts every episode of the list has to carry: `progress` and `thumbUrl`, added
 * once per request on top of the pure, cheap `buildEpisodeList` — progress from `episode_progress`
 * (one query and one ratio for the whole series) and `thumbUrl` from `THUMB_SOURCES`.
 *
 * Everything here degrades instead of failing — an unreachable player, an unset `PLAYER_URL`, a
 * `null` path escaping `LIBRARY_PATH` — each one costs a thumbnail, never the list. The player is
 * called at most once per request, never once per episode.
 */
@Injectable()
export class EpisodeListEnricher {
  private readonly logger = new Logger(EpisodeListEnricher.name);

  constructor(
    @Inject(EPISODE_PROGRESS_REPOSITORY) private readonly progress: EpisodeProgressRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(PLAYER_PORT) private readonly player: PlayerPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * The same list, each row carrying its progress and thumbnail; input order is preserved. `origin`
   * is the request's `Host` (see `requestHost`): it matters only for a loopback `PLAYER_URL`, where
   * the thumbnail has to name the address the client actually used.
   */
  async enrich(
    seriesId: number,
    episodes: readonly EpisodeDto[],
    origin?: string,
  ): Promise<EpisodeDto[]> {
    if (episodes.length === 0) return [];

    const ratio = resolveWatchedRemainingRatio();
    const [progressRows, rows] = await Promise.all([
      this.progress.listBySeries(seriesId),
      // `source_path` names the file inside the torrent; the DTO deliberately does not carry it
      // (the episode file shape is frozen), so the torrent index is resolved from the rows.
      this.episodes.listBySeries(seriesId),
    ]);
    const sourcePaths = new Map(rows.map((row) => [row.id, row.file?.sourcePath ?? null]));
    // Spec 49: the thumb cache-bust is the episode_files id — a reimport is a new row, hence a
    // new id, hence a new URL the TV cannot serve from its 24 h cache.
    const fileIds = new Map(rows.map((row) => [row.id, row.file?.id ?? null]));
    const torrents = await this.torrents(episodes);

    return episodes.map((episode) => {
      const stored = episode.id === null ? null : (progressRows.get(episode.id) ?? null);
      // The stored row is the progress of the *episode*, not of a file: playback while downloading
      // has no library file yet and still reports a position. Deleting the file through the api
      // drops this row (T45), so a deleted episode answers `null` here without this layer having to
      // guess from `hasFile` — a guess that would also erase the progress of a live download.
      const progress = progressOf(stored, ratio);
      return {
        ...episode,
        progress,
        // One answer for the row's icon: the user's own marker or the player's watched verdict.
        watched: episode.watched === true || progress?.watched === true,
        thumbUrl: this.thumbUrlOf({
          episode,
          progress: stored,
          sourcePath: sourcePaths.get(episode.id ?? -1) ?? null,
          fileId: episode.id === null ? null : (fileIds.get(episode.id) ?? null),
          torrents,
          origin,
        }),
      };
    });
  }

  /** The player's torrent list by infohash; `{}` when the feature is off, unset or unreachable. */
  private async torrents(episodes: readonly EpisodeDto[]): Promise<Map<string, PlayerTorrent>> {
    const wanted = episodes.some(
      (episode) => normaliseInfoHashOrNull(episode.download?.infoHash) !== null,
    );
    // No public player, no player feature, or no episode with a torrent: nothing to ask about.
    if (!wanted || !this.config.playerEnabled || this.config.playerUrl === '') return new Map();

    try {
      const torrents = await this.player.listTorrents();
      return new Map(torrents.map((torrent) => [torrent.hash.toLowerCase(), torrent]));
    } catch (error) {
      // A thumbnail is decoration: an unreachable player must not fail the episode list.
      this.logger.warn(`could not read the player torrents for the thumbnails: ${describe(error)}`);
      return new Map();
    }
  }

  /** The frame URL of one episode, or `null` when no source in `THUMB_SOURCES` can name one. */
  private thumbUrlOf(row: ThumbRequest): string | null {
    for (const source of THUMB_SOURCES) {
      const url = source(this.config, row);
      if (url !== null) return url;
    }
    return null;
  }
}

interface ThumbRequest {
  episode: EpisodeDto;
  progress: EpisodeProgress | null;
  sourcePath: string | null;
  /** `episode_files.id` of the row, or `null` when there is none (then no `v=`, compat). */
  fileId: number | null;
  torrents: ReadonlyMap<string, PlayerTorrent>;
  origin?: string;
}

/**
 * Where a frame comes from, in the order the sources win — the branch chain this class used to
 * spell out, as data: the torrent the player carries (what is playing, library file or not), then
 * the library file. A source that cannot name a frame answers `null` and hands over; both validate
 * first — the torrent against the player's own list, the file inside `LIBRARY_PATH`.
 */
const THUMB_SOURCES: readonly ((config: AppConfig, row: ThumbRequest) => string | null)[] = [
  (config, { episode, progress, sourcePath, fileId, torrents, origin }) => {
    const hash = normaliseInfoHashOrNull(episode.download?.infoHash);
    const torrent = hash === null ? undefined : torrents.get(hash);
    if (torrent === undefined || hash === null) return null;
    const index = pickVideoIndex(torrent, sourcePath, {
      episode: episode.number,
      season: episode.season,
    });
    if (index === null) return null;
    const seconds = thumbSeconds(progress?.durationSeconds ?? null);
    return torrentThumbUrl(config, hash, index, seconds, origin, fileId);
  },
  (config, { episode, progress, fileId, origin }) => {
    const path = episode.file?.path ?? null;
    if (path === null) return null;
    const file = resolveLibraryFile(config.libraryPath, path);
    if (file === null) return null;
    const seconds = thumbSeconds(progress?.durationSeconds ?? null);
    return localThumbUrl(config, libraryRef(file), seconds, origin, fileId);
  },
];

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
