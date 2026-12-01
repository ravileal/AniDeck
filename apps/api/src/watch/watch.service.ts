import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { ACTIVE_QUEUE_STATES, queuePhaseOf } from '../db/types.js';
import type { QueuePhase, QueueState } from '../db/types.js';
import type { PlaybackDto } from '../player/dto/playback.dto.js';
import { PlayerService } from '../player/player.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { GrabService } from '../queue/grab.service.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { SeriesService } from '../series/series.service.js';
import { isPackRelease } from '../series/series.selection.js';
import type { WatchEpisodeDto } from './watch.dto.js';
import { magnetForRelease, torrentUrlOf } from './watch.magnet.js';
import { WatchPreparer } from './watch.preparer.js';
import { resumeFactsOf } from './watch.resume.js';
import { WatchReleaseSelector } from './watch.select.js';

/**
 * `POST /api/v1/series/:id/episodes/:season/:number/watch` — "assistir enquanto baixa"
 * (T37 F5, reworked by T71).
 *
 * The route guarantees a queue item for that episode and hands the torrent to the player's own
 * client, but it **never waits for the player**. That wait was the measured defect: the add alone
 * may take a minute for the player to answer, the sum of the player calls passed the web client's
 * 30 s budget, and the screen showed "Sem conexão com o tracker / signal is aborted without reason"
 * while the server finished the add and playback worked afterwards.
 *
 * So the answer is one of three, and none of them waits on the player:
 *
 * 1. **200 + playback** — the episode already has a library file. Nothing is queued and nothing is
 *    downloaded: the player serves the path, and the answer is the `/playback` one.
 * 2. **200 + phase, no playback** — a download for this episode is already in flight. The row is the
 *    answer; the player is (re)engaged in the background when the row was not prepared yet, and the
 *    screen keeps its loading while the phase is `preparing`.
 * 3. **202 + `state:'preparing'`** — a release was grabbed now (the same selection rule and the same
 *    grab path the bulk download uses, narrowed to this episode). The background preparation runs
 *    the player half and moves the row to `ready` (phase `downloading`) or `failed` with a reason.
 *
 * A **settled** row of the episode (`imported`/`importing`/`failed`/`cancelled`/`swapped`) never
 * answers 200: an episode with no file is grabbed again, which is what makes "baixar de novo" work
 * after a file was deleted (T53).
 *
 * Release selection reads the **stored** rows first (`watch.select.ts`): the indexer search behind
 * `refresh:true` measured ~20 s on this stack, which alone would break the sub-second submission.
 * Only a series whose stored rows do not cover the episode pays one refresh, and that path still
 * finishes well inside the client budget because the player is no longer part of it.
 *
 * A player that cannot be reached (offline, 401, slow) is no longer visible here at all: the phase
 * becomes `failed` with `player_unavailable` on the queue row, which is the one place the screen
 * reads a reason from.
 */
@Injectable()
export class WatchService {
  private readonly logger = new Logger(WatchService.name);
  private readonly selector: WatchReleaseSelector;

  constructor(
    @Inject(SeriesService) private readonly series: SeriesService,
    @Inject(PlayerService) private readonly player: PlayerService,
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
    @Inject(WatchPreparer) private readonly preparer: WatchPreparer,
  ) {
    this.selector = new WatchReleaseSelector(this.releases, this.logger);
  }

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
        body: {
          queueItemId,
          state: episode.download?.phase ?? 'imported',
          playback: await this.playbackOf(episode, queueItemId, origin),
        },
      };
    }

    // T53: an explicit download is the user's decision, so the stopwatch follows it instead of
    // refusing the action. The flag exists to say "the tracker follows this on its own", not "the
    // user may not ask for it"; a synthetic row has no id to write (T45).
    if (isLiveQueueRow(episode.download?.state) && queueItemId !== null) {
      return this.resume(episode, queueItemId, origin);
    }

    return this.grab(episode, seriesId, season, number, origin);
  }

  /**
   * A download for this episode is already in flight: the row is the answer, and the player is
   * engaged in the background.
   *
   * The preparation is claimed (phase `preparing`) only when the row was never prepared or its last
   * attempt failed — a row the player already carries keeps its `downloading` phase while the call
   * re-checks it, so a second click cannot make the screen fall back from progress to the holding
   * state.
   */
  private async resume(
    episode: EpisodeDto,
    queueItemId: string,
    origin?: string,
  ): Promise<{ status: 200; body: WatchEpisodeDto }> {
    const row = await this.queue.findById(queueItemId);
    const facts = resumeFactsOf(episode, row);
    if (facts.magnet === null) {
      this.logger.warn(
        `watch: queue row ${queueItemId} has no magnet for the player (episode ${episode.number})`,
      );
    }

    this.preparer.start(
      {
        queueItemId,
        hash: facts.infoHash,
        magnet: facts.magnet,
        episodeId: episode.id === null ? null : String(episode.id),
        title: episode.title ?? '',
        ...(origin === undefined ? {} : { origin }),
      },
      { claim: facts.claim },
    );
    this.logger.log(
      `watch: episode ${episode.number} is already ${episode.download?.state}: preparation of ${queueItemId} runs in the background`,
    );

    return {
      status: 200,
      body: {
        queueItemId,
        state: facts.phase,
        playback: null,
        reason: facts.reason,
      },
    };
  }

  /**
   * Nothing playable and nothing in flight: pick a release, queue it, answer — then prepare.
   *
   * The order matters for the promise this route makes. The row is written and marked `preparing`
   * **before** the answer, so the 202 names a row whose phase the screen can immediately read; the
   * player starts work only after the response is on its way.
   */
  private async grab(
    episode: EpisodeDto,
    seriesId: number,
    season: number,
    number: number,
    origin?: string,
  ): Promise<{ status: 202; body: WatchEpisodeDto }> {
    const selected = await this.selector.select(seriesId, season, number);
    const release = selected.release;

    // The claim names the episode, so a pack release only fetches the file being watched
    // (`narrow_to_episodes`); the queue row records the full list the release itself carries.
    const grabbed = await this.grabs.grab(
      isPackRelease(release)
        ? { releaseId: release.id, episodes: [number] }
        : { releaseId: release.id },
    );
    const queueItemId = grabbed.item.id;

    // T53: the download is real now, so an explicit ask re-arms the episode's stopwatch too — the
    // one write the old `409 not_monitored` refusal used to forbid.
    if (!episode.monitored) {
      await this.reenableMonitoring(episode, seriesId, season, number);
    }

    // The phase the 202 answers is durable before the response: a screen that reads the queue the
    // instant it gets the id sees `preparing`, never a row with no preparation leg.
    await this.queue.markPrepareState(queueItemId, 'preparing', null);
    this.logger.log(
      `watch queued ${queueItemId} for series ${seriesId} S${season}E${number} (release ${release.id}, stored=${selected.stored})`,
    );

    const built = await this.magnetOf(queueItemId, release);
    if (built === null) {
      this.logger.warn(
        `watch: series ${seriesId} S${season}E${number} has no magnet for the player ` +
          `(torrent_url=${torrentUrlOf(release.guid) ?? 'none'})`,
      );
    }

    this.preparer.start({
      queueItemId,
      hash: release.infoHash,
      magnet: built?.magnet ?? null,
      episodeId: episode.id === null ? null : String(episode.id),
      title: release.title,
      ...(origin === undefined ? {} : { origin }),
    });

    return {
      status: 202,
      body: { queueItemId, state: 'preparing', playback: null, reason: null },
    };
  }

  /**
   * The row's own magnet, as the grab stored it (rule 1 of `watch.magnet.ts`): the player gets the
   * torrent the tracker actually published, not a second guess at it.
   */
  private async magnetOf(
    queueItemId: string,
    release: Awaited<ReturnType<WatchReleaseSelector['select']>>['release'],
  ): Promise<ReturnType<typeof magnetForRelease>> {
    const row = await this.queue.findById(queueItemId);
    return magnetForRelease({
      magnet: row?.magnet ?? null,
      infoHash: release.infoHash,
      title: release.title,
      guid: release.guid,
    });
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

/** Phase of a row the caller already read; `queued` is the honest answer for a missing one. */
export const phaseOfState = (state: QueueState | undefined): QueuePhase =>
  queuePhaseOf(state ?? 'queued', null);

export type { SelectedRelease, ReleaseDtoOfWatch } from './watch.select.js';
