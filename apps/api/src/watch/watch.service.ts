import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { ACTIVE_QUEUE_STATES } from '../db/types.js';
import type { QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import { PlayerService } from '../player/player.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { SeriesService } from '../series/series.service.js';
import { isPackRelease, selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { WatchEpisodeDto } from './watch.dto.js';
import { magnetForRelease, torrentUrlOf } from './watch.magnet.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` — "assistir enquanto baixa"
 * (T37 F5, `/tmp/t37-f5-contract.md` §Assistir enquanto baixa; player half in T37 F6 S3).
 *
 * The TV screen calls this on an episode that has nothing to play yet: the endpoint guarantees a
 * queue item for that episode **and** the torrent in the player's own client, then answers with the
 * playback the screen opens while the torrent is still finding peers ("Aguardando dados" is the
 * player's screen, not a spinner on the api side).
 *
 * The second half is the part that used to be missing: `download.queued` goes to the stack's
 * Transmission through the hub, and the player — a different process with its own torrent client
 * — never heard of that torrent, so `playback` stayed `mode:"none"` forever. Every answer below
 * therefore goes through `PlayerService.preparePlayback`, which hands the magnet over when the
 * player does not carry it yet (idempotent: `GET /api/torrents` first) and never lets a player
 * outage become a 5xx.
 *
 * Three outcomes, and no fourth:
 *
 * 1. **200** — the episode is already playable, or a download for it is in flight (`queued`,
 *    `published`, `downloading`, paused or not). Nothing is written: a second call must never put a
 *    second row in the queue for the same episode, and the player already carries the torrent.
 * 2. **202** — a release was grabbed now (the same selection rule and the same grab path the
 *    desktop bulk download uses, narrowed to this episode so the client only fetches the file it
 *    needs) and the answer names the new queue item. The playback already carries `hash` and the
 *    HLS/deep-link URLs when the player took the magnet. A **settled** row of the episode
 *    (`imported`/`importing`/`failed`/`cancelled`/`swapped`) does not answer 200: an episode with no
 *    file is grabbed again, which is what makes "baixar de novo" work after a file was deleted
 *    (T53).
 * 3. **404** — the episode is not in this series' list (`not_found`), or no accepted release covers
 *    it (`no_release`). `409 release_blocked` comes from the grab itself, when the release is
 *    blocked by an earlier import failure; `409 already_active` when another row is genuinely
 *    downloading the same episode.
 *
 * An episode the user unmonitored is **not** refused (T53): an explicit download is the user's
 * decision, so the episode is monitored again and the grab goes ahead — the same rule the library
 * card's `Baixar` follows, because both verbs must answer the same way.
 *
 * A player that cannot be reached (offline, 401, short timeout) is **not** an error here: the
 * answer is the same 202/200 with `playback.mode:"none"` and a `reason` (`player_unavailable`),
 * because the download is real and the screen still has to learn what happened. `magnet_unavailable`
 * is the other honest refusal: nothing in the release (neither magnet nor infohash) can be given to
 * the player, and the log line names the `.torrent` URL it did have.
 *
 * The playback in the answer is the `GET /api/v1/episodes/:id/playback` body, produced by the same
 * service, so the two routes cannot disagree about mode, hash, file index or the HLS URL. That also
 * means the route inherits that contract's `503 player_disabled` — an endpoint whose whole answer is
 * a player URL is meaningless on a stack without a player.
 */
@Injectable()
export class WatchService {
  private readonly logger = new Logger(WatchService.name);

  constructor(
    @Inject(SeriesService) private readonly series: SeriesService,
    @Inject(PlayerService) private readonly player: PlayerService,
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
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
    if (episode.hasFile) {
      // A library file needs no torrent: the player serves it from the path, and the answer is the
      // one the playback route gives (`mode:"file"`, no hash). A file that already exists is never
      // gated by the stopwatch — playing it downloads nothing.
      return {
        status: 200,
        body: { queueItemId, playback: await this.playbackOf(episode, queueItemId, origin) },
      };
    }

    // T53: an explicit download is the user's decision, so the stopwatch follows it instead of
    // refusing the action. The episode is monitored again **once the grab is real** — below, after
    // the release was found — and the flag exists to say "the tracker follows this on its own",
    // not "the user may not ask for it". A synthetic row has no id to write (T45), so nothing is
    // persisted for it: the series flag is what governs a row the api never materialised.

    let status: 200 | 202 = 200;
    let itemId = queueItemId;
    let hash = episode.download?.infoHash ?? null;
    let title = episode.title ?? '';
    let guid: string | null = null;

    if (!isLiveQueueRow(episode.download?.state)) {
      const candidates = await this.releases.list(seriesId, {
        refresh: true,
        season,
        episode: number,
      });
      const best = selectBestReleaseForEpisode(candidates, number);
      // The rule ranks by `SelectableRelease`'s four fields; the row that carries the infohash,
      // the title and the feed handle is the DTO of the same id in the list it was chosen from.
      const release = best === null ? undefined : candidates.find((row) => row.id === best.id);
      if (release === undefined) throw new NotFoundException({ error: 'no_release' });

      hash = release.infoHash;
      title = release.title;
      guid = release.guid;

      // The claim names the episode, so a pack release only fetches the file being watched
      // (`narrow_to_episodes`); the queue row records the full list the release itself carries.
      const grabbed = await this.grabs.grab(
        isPackRelease(release)
          ? { releaseId: release.id, episodes: [number] }
          : { releaseId: release.id },
      );
      // T53: the download is real now, so an explicit ask re-arms the episode's stopwatch too —
      // the one write the old `409 not_monitored` refusal used to forbid.
      if (!episode.monitored) {
        await this.reenableMonitoring(episode, seriesId, season, number);
      }
      this.logger.log(
        `watch queued ${grabbed.item.id} for series ${seriesId} S${season}E${number} (release ${release.id})`,
      );
      itemId = grabbed.item.id;
      status = 202;
    }

    // The row's own magnet is the release's, as the grab stored it (rule 1 of `watch.magnet.ts`):
    // the player gets the torrent the tracker actually published, not a second guess at it.
    const row = itemId === null ? null : await this.queue.findById(itemId);
    const built = magnetForRelease({ magnet: row?.magnet ?? null, infoHash: hash, title, guid });
    if (built === null) {
      this.logger.warn(
        `watch: series ${seriesId} S${season}E${number} has no magnet for the player ` +
          `(torrent_url=${torrentUrlOf(guid) ?? 'none'})`,
      );
    }

    const prepared = await this.player.preparePlayback({
      hash,
      magnet: built?.magnet ?? null,
      episodeId: episode.id === null ? null : String(episode.id),
      queueItemId: itemId,
      title,
      origin,
    });
    this.logger.log(
      `watch ${prepared.status} torrent ${hash ?? 'none'} for series ${seriesId} S${season}E${number}`,
    );

    return { status, body: { queueItemId: itemId, playback: prepared.playback } };
  }

  /**
   * Re-arms the row's stopwatch after an explicit download of an episode the user had unmonitored
   * (T53). The write is the `PATCH …/episodes` one, so the derived status and the screen agree
   * with the api instead of the flag silently staying off.
   */
  private async reenableMonitoring(
    episode: EpisodeDto,
    seriesId: number,
    season: number,
    number: number,
  ): Promise<void> {
    if (episode.id === null) return;
    await this.series.updateEpisode(seriesId, season, number, { monitored: true });
    this.logger.log(
      `watch re-enabled monitoring for series ${seriesId} S${season}E${number} (explicit download)`,
    );
  }

  /**
   * The playback of the episode being watched when it already has a file.
   *
   * An episode with a persisted row is asked for by id (that route also understands the library
   * file). A synthetic row has no id, so the queue row is asked instead — the same shape, resolved
   * from the other side.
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
 * `queued`, `published` and `downloading` are the api's own `ACTIVE_QUEUE_STATES`: a row the grab
 * would refuse to duplicate, and the row whose playback the player can carry while it downloads.
 * A paused row is one of them with `pausedAt` set — it is still a download the user has not given
 * up on, and the wait is exactly what "assistir enquanto baixa" has to honour.
 *
 * **T53 removed `importing` and `imported` from this list.** They are settled rows: the row that
 * imported an episode stays behind after the user deletes the file, and treating it as "already
 * queued" made the re-download impossible — the screen answered 200 with a row that would never
 * produce a file again, and the episode could never be downloaded a second time. An episode with
 * no file is grabbed again; the settled row keeps its history and the new one carries the download.
 */
const LIVE_QUEUE_STATES: readonly QueueState[] = ACTIVE_QUEUE_STATES;

const isLiveQueueRow = (state: QueueState | undefined): boolean =>
  state !== undefined && LIVE_QUEUE_STATES.includes(state);
