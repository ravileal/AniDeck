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
import { GrabService } from '../queue/grab.service.js';
import { ReleasesService } from '../releases/releases.service.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';

/** One episode the call could not queue, with the stable reason the web toast counts. */
export interface DownloadAllFailureDto {
  episode: number;
  /** `no_release` | `release_blocked` | `grab_failed`. */
  reason: string;
}

/**
 * Answer of `POST /api/v1/series/:id/download-all`.
 *
 * A command that reports what it did, not a created resource: `queued` is the number of episodes
 * this call put in the queue, `skipped` the ones that already had a file, were already in flight or
 * belong to an unmonitored series, and `failed` names every episode it could not queue.
 */
export interface DownloadAllResultDto {
  seriesId: number;
  queued: number;
  skipped: number;
  /** Episode numbers queued by this call, ascending. */
  episodes: number[];
  failed: DownloadAllFailureDto[];
}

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
 * Episodes are never grabbed via `Promise.all`; a single slow indexer refresh is amortised by step
 * 2 instead.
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

    const rows = await this.episodeRepo.listBySeries(seriesId);
    const stored = await this.releaseRepo.listBySeries(seriesId);
    const episodes = buildEpisodeList(rows, stored, series.episodesTotal, {
      seriesId: series.id,
      monitored: series.monitored,
      season: series.seasonIndex,
    });

    const inFlight = await this.inFlightEpisodes(seriesId);

    const queuedEpisodes: number[] = [];
    const failed: DownloadAllFailureDto[] = [];
    let skipped = 0;

    for (const episode of [...episodes].sort((left, right) => left.number - right.number)) {
      if (!series.monitored || episode.hasFile || inFlight.has(episode.number)) {
        skipped += 1;
        continue;
      }

      const release = selectBestReleaseForEpisode(releases, episode.number);
      if (release === null) {
        failed.push({ episode: episode.number, reason: 'no_release' });
        continue;
      }

      try {
        await this.grabs.grab({ releaseId: release.id });
        queuedEpisodes.push(episode.number);
      } catch (error) {
        const reason = error instanceof ConflictException ? 'release_blocked' : 'grab_failed';
        if (reason === 'grab_failed') {
          this.logger.warn(
            `could not grab episode ${episode.number} of series ${seriesId} from release ${release.id}: ${describe(error)}`,
          );
        }
        failed.push({ episode: episode.number, reason });
      }
    }

    return {
      seriesId,
      queued: queuedEpisodes.length,
      skipped,
      episodes: queuedEpisodes,
      failed,
    };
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
