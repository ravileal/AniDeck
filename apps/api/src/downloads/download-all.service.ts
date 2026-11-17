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
import {
  coversEpisode,
  episodesNamedBy,
  isPackRelease,
  selectBestReleaseForEpisode,
} from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';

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

    const ordered = [...episodes].sort((left, right) => left.number - right.number);
    // T45: the per-episode stopwatch is a real gate. An episode the user unmonitored is skipped
    // even when the series is still monitored, which is what makes the row icon mean something.
    const missing = series.monitored
      ? ordered.filter(
          (episode) => episode.monitored && !episode.hasFile && !inFlight.has(episode.number),
        )
      : [];

    /** Episode numbers this call already put in the queue, one or many per grab. */
    const queued = new Set<number>();
    /** `episode → reason` for the episodes a grab could not cover; last reason wins. */
    const failed = new Map<number, string>();
    /** `releaseId → reason` for the releases already tried and refused, so a pack is asked once. */
    const attempted = new Map<number, string>();

    for (const episode of missing) {
      // A pack claimed for an earlier episode already carries this one.
      if (queued.has(episode.number)) continue;

      const release = selectBestReleaseForEpisode(releases, episode.number);
      if (release === null) {
        recordFailure(failed, [episode.number], 'no_release');
        continue;
      }

      const pack = isPackRelease(release);
      const coverage = pack
        ? [episode.number, ...episodesCarriedAfter(release, missing, queued, episode.number)]
        : [episode.number];

      const refusal = attempted.get(release.id);
      if (refusal !== undefined) {
        recordFailure(failed, coverage, refusal);
        continue;
      }

      try {
        await this.grabs.grab(
          pack
            ? { releaseId: release.id, episodes: claimEpisodes(release, coverage) }
            : { releaseId: release.id },
        );
        for (const number of coverage) {
          queued.add(number);
          failed.delete(number);
        }
      } catch (error) {
        const reason = error instanceof ConflictException ? 'release_blocked' : 'grab_failed';
        if (reason === 'grab_failed') {
          this.logger.warn(
            `could not grab episodes ${coverage.join(',')} of series ${seriesId} from release ${release.id}: ${describe(error)}`,
          );
        }
        attempted.set(release.id, reason);
        recordFailure(failed, coverage, reason);
      }
    }

    const queuedEpisodes = [...queued].sort((left, right) => left - right);
    return {
      seriesId,
      queued: queuedEpisodes.length,
      skipped: ordered.length - missing.length,
      episodes: queuedEpisodes,
      failed: [...failed.entries()]
        .sort(([left], [right]) => left - right)
        .map(([episode, reason]) => ({ episode, reason })),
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

/**
 * The missing episodes that come after `first` and that this pack carries without an earlier grab
 * already covering them, ascending because `missing` is.
 */
const episodesCarriedAfter = (
  release: SelectableRelease,
  missing: readonly { number: number }[],
  queued: ReadonlySet<number>,
  first: number,
): number[] =>
  missing
    .filter(
      (episode) =>
        episode.number > first &&
        !queued.has(episode.number) &&
        coversEpisode(release, episode.number),
    )
    .map((episode) => episode.number);

/**
 * Episode list a pack claim records on the queue row: the numbers the release itself names plus the
 * ones this call needed, deduplicated and ascending like every other episode list the api stores.
 *
 * The release's own numbers are kept because the queue row must describe the torrent the importer
 * will see — its parsed-episode fallback aligns files and numbers by position, so a subset would
 * break that alignment. `needed` only adds anything for an unnumbered pack, which would otherwise
 * store an empty list and leave the row unable to say what it covers.
 */
const claimEpisodes = (release: SelectableRelease, needed: readonly number[]): number[] =>
  [...new Set([...episodesNamedBy(release), ...needed])].sort((left, right) => left - right);

/** Records the reason for each episode a grab did not cover. Last write wins. */
const recordFailure = (
  failed: Map<number, string>,
  episodes: readonly number[],
  reason: string,
): void => {
  for (const episode of episodes) failed.set(episode, reason);
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
