import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { ACTIVE_QUEUE_STATES } from '../db/types.js';
import type { Series } from '../db/types.js';
import { GrabService } from '../queue/grab.service.js';
import type { ReleaseDto } from '../releases/releases.dto.js';
import { ReleasesService } from '../releases/releases.service.js';
import type { AiringState } from '../series/series.airing.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';
import type {
  AiringGrabResultDto,
  AiringScanDueDto,
  AiringScanGrabFailureDto,
  AiringScanGrabbedDto,
  AiringScanSkippedAutoDto,
} from './airing.dto.js';

/** One candidate whose AniList payload answered: the row as stored plus the state derived from it. */
export interface RefreshedSeries {
  series: Series;
  airing: AiringState;
}

/** Episodes queued per run, across all series. A leftover stays due for the next tick. */
export const MAX_AUTO_GRAB = 5;

/** How long a series that queued nothing rests before the policy asks the indexers again. */
export const AUTO_RETRY_MS = 6 * 60 * 60 * 1000;

export interface AutoGrabInput {
  refreshed: readonly RefreshedSeries[];
  due: readonly AiringScanDueDto[];
  now: Date;
}

/** The episodes of one run, grouped by series and ordered by episode ascending (rule 4). */
const groupBySeries = (due: readonly AiringScanDueDto[]): Map<number, number[]> => {
  const grouped = new Map<number, number[]>();
  for (const row of due) {
    const episodes = grouped.get(row.seriesId);
    if (episodes === undefined) grouped.set(row.seriesId, [row.episode]);
    else episodes.push(row.episode);
  }
  for (const episodes of grouped.values()) episodes.sort((left, right) => left - right);
  return grouped;
};

const keyOf = (seriesId: number, episode: number): string => `${seriesId}:${episode}`;

/**
 * The auto-download half of the scheduled scan (task T10.5).
 *
 * The scan already knows which episodes the tracker owes; this service decides which of them the
 * policy may queue, and does it through the same two pieces as the manual button:
 * `selectBestReleaseForEpisode` (the single selection rule, T9.18) and `GrabService.grab` (the only
 * writer of a queue row and of `download.queued`, T4.2). Nothing here re-ranks, re-scores or
 * publishes on its own.
 *
 * Rules, in the order the code applies them:
 *
 * 1. `monitored` is re-checked (an unmonitored series is not even counted) and `autoDownload` must
 *    be on — without it nothing is downloaded without a click.
 * 2. In-flight episodes cost nothing: the three active queue states are read **once each** per run,
 *    never once per episode, so a second sweep inside the same download is cheap.
 * 3. A series that queued nothing rests for `AUTO_RETRY_MS` (the indexers already said no, and the
 *    airing clock brings a new episode only after it aired). The map is in memory on purpose: it is
 *    an optimisation, so a process restart costs one extra search and nothing else — nothing is
 *    persisted and nothing else reads it.
 * 4. At most `MAX_AUTO_GRAB` episodes per run, ordered `seriesId` then `episode` ascending, so two
 *    runs over the same database attempt the same episodes.
 * 5. One stored read per series, plus one refresh only when a target episode has no accepted stored
 *    release covering it. A refresh that throws (502 `indexers_unavailable`) keeps the stored rows
 *    and records the uncovered episodes instead of aborting the sweep.
 * 6. Selection is `selectBestReleaseForEpisode` on the rows in hand, and the grabs run sequentially:
 *    one SQLite file and one hub publisher sit behind them.
 */
@Injectable()
export class AiringGrabService {
  private readonly logger = new Logger(AiringGrabService.name);

  /** `seriesId` → instant before which the policy does not ask the indexers again (in memory). */
  private readonly retryAt = new Map<number, number>();

  constructor(
    @Inject(ReleasesService) private readonly releases: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
  ) {}

  async autoGrab(input: AutoGrabInput): Promise<AiringGrabResultDto> {
    const grabbed: AiringScanGrabbedDto[] = [];
    const grabFailed: AiringScanGrabFailureDto[] = [];
    const skippedAuto: AiringScanSkippedAutoDto = {
      autoDownloadOff: 0,
      inFlight: 0,
      retry: 0,
      capped: 0,
    };

    const seriesById = new Map(input.refreshed.map((entry) => [entry.series.id, entry.series]));
    const inFlight = await this.inFlightEpisodes();
    const grouped = groupBySeries(input.due);

    // The order is part of the contract (rule 4): two runs over the same database attempt the same
    // episodes first.
    for (const seriesId of [...grouped.keys()].sort((left, right) => left - right)) {
      const series = seriesById.get(seriesId);
      if (series === undefined) continue;
      // `due` never carries an unmonitored series; re-checked here, and not counted in any bucket.
      if (!series.monitored) continue;

      const episodes = grouped.get(seriesId) ?? [];
      if (!series.autoDownload) {
        skippedAuto.autoDownloadOff += episodes.length;
        continue;
      }

      const pending: number[] = [];
      for (const episode of episodes) {
        if (inFlight.has(keyOf(seriesId, episode))) {
          skippedAuto.inFlight += 1;
          continue;
        }
        pending.push(episode);
      }
      if (pending.length === 0) continue;

      const restingUntil = this.retryAt.get(seriesId);
      if (restingUntil !== undefined && input.now.getTime() < restingUntil) {
        skippedAuto.retry += pending.length;
        continue;
      }

      await this.attemptSeries(series, pending, input.now, { grabbed, grabFailed, skippedAuto });
    }

    return { grabbed, grabFailed, skippedAuto };
  }

  /** One series: at most one stored read, at most one refresh, sequential grabs (rules 5 and 6). */
  private async attemptSeries(
    series: Series,
    episodes: readonly number[],
    now: Date,
    sink: {
      grabbed: AiringScanGrabbedDto[];
      grabFailed: AiringScanGrabFailureDto[];
      skippedAuto: AiringScanSkippedAutoDto;
    },
  ): Promise<void> {
    // The cap is already spent: no search and no attempt, the episodes stay due for the next tick.
    if (sink.grabbed.length >= MAX_AUTO_GRAB) {
      sink.skippedAuto.capped += episodes.length;
      return;
    }

    const stored = await this.releases.list(series.id, { refresh: false });
    const needsRefresh = episodes.some(
      (episode) => selectBestReleaseForEpisode(stored, episode) === null,
    );

    let rows: ReleaseDto[] = stored;
    let refreshFailed = false;
    if (needsRefresh) {
      try {
        rows = await this.releases.list(series.id, { refresh: true });
      } catch (error) {
        refreshFailed = true;
        this.logger.warn(
          `release search failed for series ${series.id}, keeping the stored rows: ${describe(error)}`,
        );
      }
    }

    let queued = 0;
    let attempted = 0;

    for (const episode of episodes) {
      if (sink.grabbed.length >= MAX_AUTO_GRAB) {
        sink.skippedAuto.capped += 1;
        continue;
      }

      const release = selectBestReleaseForEpisode(rows, episode);
      if (release === null) {
        attempted += 1;
        sink.grabFailed.push({
          seriesId: series.id,
          episode,
          reason: refreshFailed ? 'indexers_unavailable' : 'no_release',
        });
        continue;
      }

      attempted += 1;
      try {
        const outcome = await this.grabs.grab({ releaseId: release.id, episodes: [episode] });
        queued += 1;
        sink.grabbed.push({
          seriesId: series.id,
          episode,
          releaseId: release.id,
          queueId: outcome.item.id,
        });
      } catch (error) {
        const blocked = error instanceof ConflictException;
        if (!blocked) {
          this.logger.warn(
            `could not grab episode ${episode} of series ${series.id} from release ${release.id}: ${describe(error)}`,
          );
        }
        sink.grabFailed.push({
          seriesId: series.id,
          episode,
          reason: blocked ? 'release_blocked' : 'grab_failed',
        });
      }
    }

    // Rule 3: a series that queued nothing rests; one that queued an episode is asked again next run
    // (a new episode can only appear after it aired). Episodes that were all capped were not
    // attempted, so they must not start a rest window either.
    if (queued > 0) this.retryAt.delete(series.id);
    else if (attempted > 0) this.retryAt.set(series.id, now.getTime() + AUTO_RETRY_MS);
  }

  /** The union of `queued|published|downloading`: three reads per run, never one per episode. */
  private async inFlightEpisodes(): Promise<Set<string>> {
    const covered = new Set<string>();
    for (const state of ACTIVE_QUEUE_STATES) {
      const rows = await this.queue.list({ state });
      for (const row of rows) {
        for (const episode of row.episodes) covered.add(keyOf(row.seriesId, episode));
      }
    }
    return covered;
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
