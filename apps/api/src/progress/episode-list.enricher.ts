import { Inject, Injectable, Logger } from '@nestjs/common';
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
 * The two T37 F5 facts every episode of the list has to carry: `progress` and `thumbUrl`.
 *
 * The episode list is built by `buildEpisodeList` from rows and releases only — deliberately, it
 * stays pure and cheap — so this layer adds what the TV screens need on top of it, once per request:
 *
 * - `progress` comes from `episode_progress`, read for the whole series in **one** query and derived
 *   with a single ratio, so no two rows of one answer can be judged by different thresholds;
 * - `thumbUrl` is the player resource that renders a frame of that episode. A download in flight has
 *   no library file yet, so the torrent is the only source (`/thumb/<hash>/<index>`); an episode
 *   already in the library is served from the file itself (`/thumb/local/<ref>`). Nothing playable
 *   answers `null`, and the screen paints its neutral box.
 *
 * Everything here degrades instead of failing: the player being off or unreachable, `PLAYER_URL`
 * unset, a `null` path escaping `LIBRARY_PATH` — each one costs a thumbnail, never the list. That is
 * also why the player is called at most once per request (its torrent list, only when some episode
 * actually has an infohash) instead of once per episode.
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
   * The same list, each row carrying its progress and thumbnail; input order is preserved.
   *
   * `origin` is the request's `Host` (see `requestHost`): it only matters for a stack whose
   * `PLAYER_URL` is loopback, where the thumbnail has to name the address the client actually used.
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
        thumbUrl: this.thumbUrlOf(
          episode,
          stored,
          sourcePaths.get(episode.id ?? -1) ?? null,
          torrents,
          origin,
        ),
      };
    });
  }

  /** The player's torrent list by infohash; `{}` when the feature is off, unset or unreachable. */
  private async torrents(episodes: readonly EpisodeDto[]): Promise<Map<string, PlayerTorrent>> {
    const wanted = episodes.some((episode) => normaliseHash(episode.download?.infoHash) !== null);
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

  /**
   * The frame URL of one episode, or `null` when there is nothing the player could grab it from.
   *
   * A torrent the player actually carries wins (it is what is playing now, library file or not),
   * then the library file itself. Both paths validate before they are named: the torrent because it
   * is looked up in the player's own list, the file because `resolveLibraryFile` canonicalises it
   * inside `LIBRARY_PATH`.
   */
  private thumbUrlOf(
    episode: EpisodeDto,
    progress: EpisodeProgress | null,
    sourcePath: string | null,
    torrents: ReadonlyMap<string, PlayerTorrent>,
    origin?: string,
  ): string | null {
    const seconds = thumbSeconds(progress?.durationSeconds ?? null);

    const hash = normaliseHash(episode.download?.infoHash);
    const torrent = hash === null ? undefined : torrents.get(hash);
    if (hash !== null && torrent !== undefined) {
      const index = pickVideoIndex(torrent, sourcePath);
      if (index !== null) {
        const url = torrentThumbUrl(this.config, hash, index, seconds, origin);
        if (url !== null) return url;
      }
    }

    const file =
      episode.file === null ? null : resolveLibraryFile(this.config.libraryPath, episode.file.path);
    if (file === null) return null;
    return localThumbUrl(this.config, libraryRef(file), seconds, origin);
  }
}

/** `PLAYER` keys everything by the lower-case infohash; an empty one is "no torrent". */
const normaliseHash = (infoHash: string | null | undefined): string | null => {
  const hash = (infoHash ?? '').trim().toLowerCase();
  return hash === '' ? null : hash;
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
