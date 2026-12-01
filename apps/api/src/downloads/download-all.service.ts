import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  EPISODE_REPOSITORY,
  QUEUE_REPOSITORY,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
} from '../db/nest.providers.js';
import type {
  EpisodeRepository,
  QueueRepository,
  ReleaseRepository,
  SeriesRepository,
} from '../db/ports.js';
import { ACTIVE_QUEUE_STATES } from '../db/types.js';
import type { Series } from '../db/types.js';
import { GrabService } from '../queue/grab.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isPackRelease, selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { claimEpisodes, coverageFor, createFanoutState } from './download-all.plan.js';
import type { DownloadAllResultDto, FanoutState } from './download-all.plan.js';
import {
  recordFailure,
  recordQueued,
  selectMissing,
  sortByNumber,
  toResult,
} from './download-all.plan.js';

export type { DownloadAllFailureDto, DownloadAllResultDto } from './download-all.plan.js';

/**
 * "Download every missing episode of this series" (task T9.18).
 *
 * The sequence is the acceptance, in this order:
 *
 * 1. the series must exist (404 before any search);
 * 2. one refresh for the whole series — never one search per episode — so a 502
 *    `indexers_unavailable` propagates instead of being reported as "no release";
 * 3. the complete episode list the detail screen shows (`buildEpisodeList`, synthetic rows
 *    included) is derived from the persisted rows and releases;
 * 4. episodes already in `queued|published|downloading` are skipped, so a second call is
 *    idempotent even before the queue rows are visible to the grab;
 * 5. each remaining episode walks `!monitored → hasFile → in flight → selection → grab` in that
 *    order and is counted exactly once;
 * 6. the grabs run sequentially: SQLite is the bottleneck and the queue ids must not interleave.
 *
 * A multi-episode release is claimed **once** and covers every missing episode it carries, in
 * ascending order: the pack that serves episode 2 is the same torrent for episodes 3 and 4, so a
 * second `grab({releaseId})` would either queue the same torrent again or answer `release_blocked`
 * while those episodes stayed unfilled. The claim carries the full coverage (the release's own
 * numbers plus the episodes this call still needed) and the episodes it covers are never visited
 * again; a claim that throws is remembered by `releaseId`, so a blocked pack is not re-offered for
 * every episode it carries.
 *
 * Episodes are never grabbed via `Promise.all`; a single slow indexer refresh is amortised by step
 * 2 instead.
 *
 * The decisions themselves — which episodes are missing, what a pack covers, how the answer is
 * counted — are pure functions in `download-all.plan.ts`; this class only reads, grabs and logs.
 */
@Injectable()
export class DownloadAllService {
  private readonly logger = new Logger(DownloadAllService.name);

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(QUEUE_REPOSITORY) private readonly queueRepo: QueueRepository,
    @Inject(ReleasesService) private readonly releasesService: ReleasesService,
    @Inject(GrabService) private readonly grabs: GrabService,
  ) {}

  async run(seriesId: number): Promise<DownloadAllResultDto> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const releases = await this.releasesService.list(seriesId, { refresh: true });
    const ordered = sortByNumber(await this.episodeList(series));
    const inFlight = await this.inFlightEpisodes(seriesId);
    const missing = series.monitored ? selectMissing(ordered, inFlight) : [];

    const state = createFanoutState();
    for (const episode of missing)
      await this.claimEpisode(seriesId, releases, missing, episode, state);

    return toResult(seriesId, ordered, missing, state);
  }

  /** The list the detail screen shows: persisted rows plus the releases' synthetic episodes. */
  private async episodeList(series: Series): Promise<EpisodeDto[]> {
    const rows = await this.episodeRepo.listBySeries(series.id);
    const stored = await this.releaseRepo.listBySeries(series.id);
    return buildEpisodeList(rows, stored, series.episodesTotal, {
      seriesId: series.id,
      monitored: series.monitored,
      season: series.seasonIndex,
    });
  }

  /**
   * One episode of the walk: select, claim, count. A pack claimed for an earlier episode already
   * carries this one, and a release refused once is refused for every episode it covers.
   */
  private async claimEpisode(
    seriesId: number,
    releases: readonly SelectableRelease[],
    missing: readonly EpisodeDto[],
    episode: EpisodeDto,
    state: FanoutState,
  ): Promise<void> {
    if (state.queued.has(episode.number)) return;

    const release = selectBestReleaseForEpisode(releases, episode.number);
    if (release === null) {
      recordFailure(state.failed, [episode.number], 'no_release');
      return;
    }

    const coverage = coverageFor(release, missing, state.queued, episode.number);
    const refusal = state.attempted.get(release.id);
    if (refusal !== undefined) {
      recordFailure(state.failed, coverage, refusal);
      return;
    }

    try {
      await this.claim(release, coverage);
      recordQueued(state, coverage);
    } catch (error) {
      const reason = error instanceof ConflictException ? 'release_blocked' : 'grab_failed';
      if (reason === 'grab_failed') {
        this.logger.warn(
          `could not grab episodes ${coverage.join(',')} of series ${seriesId} from release ${release.id}: ${describe(error)}`,
        );
      }
      state.attempted.set(release.id, reason);
      recordFailure(state.failed, coverage, reason);
    }
  }

  /** One grab for the whole coverage of the release that won the episode. */
  private async claim(release: SelectableRelease, coverage: readonly number[]): Promise<void> {
    await this.grabs.grab(
      isPackRelease(release)
        ? { releaseId: release.id, episodes: claimEpisodes(release, coverage) }
        : { releaseId: release.id },
    );
  }

  /** Episode numbers already occupying the release: the union over the three active states. */
  private async inFlightEpisodes(seriesId: number): Promise<Set<number>> {
    const episodes = new Set<number>();
    for (const state of ACTIVE_QUEUE_STATES) {
      const rows = await this.queueRepo.list({ state });
      for (const row of rows) {
        if (row.seriesId !== seriesId) continue;
        for (const episode of row.episodes) episodes.add(episode);
      }
    }
    return episodes;
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
