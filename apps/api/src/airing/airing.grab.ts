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
  AiringScanSkippedAutoDto,
} from './airing.dto.js';
import { groupBySeries, keyOf } from './airing.grab.plan.js';
import type { AttemptSink, EpisodeContext } from './airing.grab.plan.js';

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

/**
 * The auto-download half of the scheduled scan (task T10.5).
 * The scan already knows which episodes the tracker owes; this service decides which of them the
 * policy may queue, and does it through the same two pieces as the manual button:
 * `selectBestReleaseForEpisode` (the single selection rule, T9.18) and `GrabService.grab` (the only
 * writer of a queue row and of `download.queued`, T4.2). Nothing here re-ranks, re-scores or
 * publishes on its own.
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
 * 4. At most `MAX_AUTO_GRAB` episodes per run, ordered `seriesId` then `episode`, so two runs agree.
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
    const sink: AttemptSink = {
      grabbed: [],
      grabFailed: [],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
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

      const pending = this.pendingEpisodes(
        series,
        grouped.get(seriesId) ?? [],
        inFlight,
        sink.skippedAuto,
      );
      if (pending.length === 0) continue;

      if (this.resting(seriesId, input.now)) {
        sink.skippedAuto.retry += pending.length;
        continue;
      }

      await this.attemptSeries(series, pending, input.now, sink);
    }

    return { grabbed: sink.grabbed, grabFailed: sink.grabFailed, skippedAuto: sink.skippedAuto };
  }

  /** Rule 1 and 2: the auto-download gate, then the in-flight gate, each counted once per episode. */
  private pendingEpisodes(
    series: Series,
    episodes: readonly number[],
    inFlight: ReadonlySet<string>,
    skippedAuto: AiringScanSkippedAutoDto,
  ): number[] {
    if (!series.autoDownload) {
      skippedAuto.autoDownloadOff += episodes.length;
      return [];
    }
    const pending = episodes.filter((episode) => !inFlight.has(keyOf(series.id, episode)));
    skippedAuto.inFlight += episodes.length - pending.length;
    return pending;
  }

  /** Rule 3: a series that queued nothing rests until `restingUntil` passes. */
  private resting(seriesId: number, now: Date): boolean {
    const restingUntil = this.retryAt.get(seriesId);
    return restingUntil !== undefined && now.getTime() < restingUntil;
  }

  /** One series: at most one stored read, at most one refresh, sequential grabs (rules 5 and 6). */
  private async attemptSeries(
    series: Series,
    episodes: readonly number[],
    now: Date,
    sink: AttemptSink,
  ): Promise<void> {
    // The cap is already spent: no search and no attempt, the episodes stay due for the next tick.
    if (sink.grabbed.length >= MAX_AUTO_GRAB) {
      sink.skippedAuto.capped += episodes.length;
      return;
    }

    const { rows, refreshFailed } = await this.loadRows(series, episodes);
    const tally = { queued: 0, attempted: 0 };

    for (const episode of episodes) {
      await this.attemptEpisode(episode, { series, rows, refreshFailed, sink, tally });
    }

    // Rule 3: a series that queued nothing rests; one that queued an episode is asked again next run
    // (a new episode can only appear after it aired). Episodes that were all capped were not
    // attempted, so they must not start a rest window either.
    if (tally.queued > 0) this.retryAt.delete(series.id);
    else if (tally.attempted > 0) this.retryAt.set(series.id, now.getTime() + AUTO_RETRY_MS);
  }

  /** Rule 5: stored rows first, one refresh only when a target episode has no accepted row. */
  private async loadRows(
    series: Series,
    episodes: readonly number[],
  ): Promise<{ rows: ReleaseDto[]; refreshFailed: boolean }> {
    const stored = await this.releases.list(series.id, { refresh: false });
    const needsRefresh = episodes.some(
      (episode) => selectBestReleaseForEpisode(stored, episode) === null,
    );
    if (!needsRefresh) return { rows: stored, refreshFailed: false };

    try {
      return { rows: await this.releases.list(series.id, { refresh: true }), refreshFailed: false };
    } catch (error) {
      this.logger.warn(
        `release search failed for series ${series.id}, keeping the stored rows: ${describe(error)}`,
      );
      return { rows: stored, refreshFailed: true };
    }
  }

  /** Rule 6: one episode, one selection, one sequential grab; every outcome lands in the report. */
  private async attemptEpisode(episode: number, context: EpisodeContext): Promise<void> {
    const { series, rows, refreshFailed, sink, tally } = context;
    if (sink.grabbed.length >= MAX_AUTO_GRAB) {
      sink.skippedAuto.capped += 1;
      return;
    }

    const release = selectBestReleaseForEpisode(rows, episode);
    if (release === null) {
      tally.attempted += 1;
      this.fail(sink, series.id, episode, refreshFailed ? 'indexers_unavailable' : 'no_release');
      return;
    }

    tally.attempted += 1;
    try {
      const outcome = await this.grab(series, release.id, episode);
      tally.queued += 1;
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
      this.fail(sink, series.id, episode, blocked ? 'release_blocked' : 'grab_failed');
    }
  }

  /** One grab with the series' own season (spec 65). */
  private grab(series: Series, releaseId: number, episode: number) {
    return this.grabs.grab({ releaseId, episodes: [episode], season: series.seasonIndex });
  }

  /** Records an episode that could not be grabbed. */
  private fail(sink: AttemptSink, seriesId: number, episode: number, reason: string): void {
    sink.grabFailed.push({ seriesId, episode, reason });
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
