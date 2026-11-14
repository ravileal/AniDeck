import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import { PlayerService } from '../player/player.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { SeriesService } from '../series/series.service.js';
import { isPackRelease, selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { WatchEpisodeDto } from './watch.dto.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` — "assistir enquanto baixa"
 * (T37 F5, `/tmp/t37-f5-contract.md` §Assistir enquanto baixa).
 *
 * The TV screen calls this on an episode that has nothing to play yet: the endpoint guarantees a
 * queue item for that episode and answers with the playback the player will serve, so the screen can
 * open the player while the torrent is still finding peers ("Aguardando dados" is the player's own
 * screen, not a spinner on the api side).
 *
 * Three outcomes, and no fourth:
 *
 * 1. **200** — the episode is already playable, or a queue item already exists for it. Nothing is
 *    written: a second call must never put a second row in the queue for the same episode.
 * 2. **202** — a release was grabbed now (the same selection rule and the same grab path the desktop
 *    bulk download uses, narrowed to this episode so the client only fetches the file it needs) and
 *    the answer names the new queue item.
 * 3. **404** — the episode is not in this series' list (`not_found`), or no accepted release covers
 *    it (`no_release`). `409 release_blocked` comes from the grab itself, when the release is
 *    blocked by an earlier import failure.
 *
 * The playback in the answer is the `GET /api/v1/episodes/:id/playback` body, produced by the same
 * service, so the two routes cannot disagree about mode, hash or the HLS URL. That also means the
 * route inherits that contract's `503 player_disabled` — an endpoint whose whole answer is a player
 * URL is meaningless on a stack without a player.
 */
@Injectable()
export class WatchService {
  private readonly logger = new Logger(WatchService.name);

  constructor(
    @Inject(SeriesService) private readonly series: SeriesService,
    @Inject(PlayerService) private readonly player: PlayerService,
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
  ) {}

  /** `origin` is the request's `Host`, passed through to the playback URL fixing. */
  async watch(
    seriesId: number,
    season: number,
    number: number,
    origin?: string,
  ): Promise<{ status: 200 | 202; body: WatchEpisodeDto }> {
    // The complete list the screen sees is the authority on "this episode exists": a number the
    // season does not have, or another season of the franchise, is a 404 before anything is grabbed.
    const episodes = await this.series.listEpisodes(seriesId, season);
    const episode = episodes.find((candidate) => candidate.number === number);
    if (episode === undefined) throw new NotFoundException({ error: 'not_found' });

    const queueItemId = episode.download?.queueItemId ?? null;
    if (episode.hasFile || isLiveQueueRow(episode.download?.state)) {
      // Already playable, or the download is already in flight: never a second queue item.
      return {
        status: 200,
        body: { queueItemId, playback: await this.playbackOf(episode, queueItemId, origin) },
      };
    }

    const release = selectBestReleaseForEpisode(
      await this.releases.list(seriesId, { refresh: true, season, episode: number }),
      number,
    );
    if (release === null) throw new NotFoundException({ error: 'no_release' });

    // The claim names the episode, so a pack release only fetches the file being watched
    // (`narrow_to_episodes`); the queue row records the full list the release itself carries.
    const grabbed = await this.grabs.grab(
      isPackRelease(release)
        ? { releaseId: release.id, episodes: [number] }
        : { releaseId: release.id },
    );
    this.logger.log(
      `watch queued ${grabbed.item.id} for series ${seriesId} S${season}E${number} (release ${release.id})`,
    );

    return {
      status: 202,
      body: {
        queueItemId: grabbed.item.id,
        playback: await this.playbackOf(episode, grabbed.item.id, origin),
      },
    };
  }

  /**
   * The playback of the episode being watched.
   *
   * An episode with a persisted row is asked for by id (that route also understands the library
   * file). A synthetic row has no id, so the queue row the call just created is asked instead —
   * the same shape, resolved from the other side. Neither exists only when nothing was playable and
   * nothing was grabbed, which the callers rule out before reaching here.
   */
  private async playbackOf(
    episode: EpisodeDto,
    queueItemId: string | null,
    origin?: string,
  ): Promise<PlaybackDto> {
    if (episode.id !== null) return this.player.forEpisode(String(episode.id), origin);
    if (queueItemId !== null) return this.player.forQueue(queueItemId, origin);
    throw new NotFoundException({ error: 'not_found' });
  }
}

/**
 * States that mean "the queue already has work for this episode".
 *
 * `cancelled`, `failed` and `swapped` are deliberately out: they are terminal rows the user (or the
 * watchdog) already gave up on, and an explicit "watch this" is exactly the request that justifies a
 * fresh grab. Everything else — including `imported`, which still owes the library file — answers
 * 200 instead of queueing the same torrent twice.
 */
const LIVE_QUEUE_STATES: readonly QueueState[] = [
  'queued',
  'published',
  'downloading',
  'importing',
  'imported',
];

const isLiveQueueRow = (state: QueueState | undefined): boolean =>
  state !== undefined && LIVE_QUEUE_STATES.includes(state);
