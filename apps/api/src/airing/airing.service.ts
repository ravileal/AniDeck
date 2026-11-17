import { Inject, Injectable, Logger } from '@nestjs/common';
import { EPISODE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, Series } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';
import type { AiringState } from '../series/series.airing.js';
import { deriveAiring, isAired } from '../series/series.airing.js';
import { buildEpisodeList, hasKnownTotal } from '../series/series.episodes.js';
import { ANILIST_CLIENT } from '../series/series.providers.js';
import type { AniListPort } from '../series/series.providers.js';
import type { AiringScanDueDto, AiringScanFailureDto, AiringScanResultDto } from './airing.dto.js';
import type { RefreshedSeries } from './airing.grab.js';
import { AiringGrabService } from './airing.grab.js';

/**
 * One sweep over the tracked series that are still airing (task T10.2).
 *
 * The tracker freezes the airing state AniList answered on the day a series was added, so without
 * this run a show that aired two episodes overnight keeps advertising the same "next episode"
 * forever. The scan is the only writer of `airing_status` / `next_episode_number` /
 * `next_episode_at` after the add, and it owns no clock of its own: `run(now)` is driven by the hub
 * activity (`airing.scan`, every 30 min) or by the route, whichever fires.
 *
 * It refreshes, reports and, when the series has `auto_download` on, queues the due episodes in the
 * same run through `AiringGrabService` — the policy is a separate class, so a refresh that worked is
 * never turned into a failed sweep by the download half.
 */

/** Hard cap per run: one AniList pacer and one SQLite file are shared by the whole process. */
export const MAX_SCAN = 25;

/** AniList status that can still produce a future episode; every other value is skipped. */
const RELEASING = 'RELEASING';

/** The facts a due decision reads, whichever way the episode list was built. */
type OwedEpisode = Pick<Episode, 'number' | 'airDate' | 'hasFile' | 'monitored'>;

/** A series worth asking AniList about: still airing, and either due or with unknown state. */
const isCandidate = (series: Series, now: Date): boolean => {
  if (series.airingStatus !== RELEASING) return false;
  if (series.nextEpisodeAt === null) return true;
  return new Date(series.nextEpisodeAt).getTime() <= now.getTime();
};

/**
 * Cheapest first: unknown state before any known date, then the earliest due episode, then `id` so
 * two runs over an unchanged database pick the same series.
 */
const compareCandidates = (a: Series, b: Series): number => {
  if (a.nextEpisodeAt === null && b.nextEpisodeAt !== null) return -1;
  if (a.nextEpisodeAt !== null && b.nextEpisodeAt === null) return 1;
  if (a.nextEpisodeAt !== null && b.nextEpisodeAt !== null) {
    const delta = new Date(a.nextEpisodeAt).getTime() - new Date(b.nextEpisodeAt).getTime();
    if (delta !== 0) return delta;
  }
  return a.id - b.id;
};

@Injectable()
export class AiringScanService {
  private readonly logger = new Logger(AiringScanService.name);

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Inject(AiringGrabService) private readonly airingGrab: AiringGrabService,
  ) {}

  async run(now: Date = new Date()): Promise<AiringScanResultDto> {
    const all = await this.seriesRepo.list();
    const candidates = all
      .filter((series) => isCandidate(series, now))
      .sort(compareCandidates)
      .slice(0, MAX_SCAN);

    const failed: AiringScanFailureDto[] = [];
    const refreshed: RefreshedSeries[] = [];
    // The schedule the payload carried, kept for the due list: it is the only source of the episodes
    // a season without a known count never materialised. Read once, never fetched again.
    const schedules = new Map<number, Record<number, string>>();
    let changed = 0;
    let unchanged = 0;

    // Sequential on purpose: one AniList pacer and a single SQLite file are behind these calls, and
    // one bad series must never abort the sweep.
    for (const series of candidates) {
      let media: AnimeMetadata | null;
      try {
        media = await this.aniList.getById(series.anilistId);
      } catch {
        failed.push({ seriesId: series.id, reason: 'metadata_unavailable' });
        continue;
      }
      if (media === null) {
        failed.push({ seriesId: series.id, reason: 'metadata_missing' });
        continue;
      }

      const airing = deriveAiring(media, now);
      refreshed.push({ series, airing });
      schedules.set(series.id, media.airDates ?? {});

      // T37 F5: this is the existing metadata refresh, so it is also where `banner_image` is
      // backfilled — one write, only when AniList answered a banner the row does not carry yet. A
      // `null` answer never clears a stored one (an entry that lost its artwork is not a reason to
      // erase what the TV screen is already painting).
      if (media.bannerImage !== null && media.bannerImage !== (series.bannerImage ?? null)) {
        await this.seriesRepo.updateBannerImage(series.id, media.bannerImage);
      }

      // Same refresh, same rule: the genre chips, the studio and the score badge the TV series page
      // reads are backfilled here from the payload the scan already fetched. `updateMetadata` is
      // additive on its own (an empty answer leaves the stored column alone), so no comparison is
      // duplicated at this call site.
      await this.seriesRepo.updateMetadata(series.id, {
        genres: media.genres ?? [],
        studios: media.studios ?? [],
        averageScore: media.averageScore ?? null,
        description: media.description ?? null,
      });

      const unchangedColumns =
        airing.airingStatus === series.airingStatus &&
        airing.nextEpisodeNumber === series.nextEpisodeNumber &&
        airing.nextEpisodeAt === series.nextEpisodeAt;

      if (unchangedColumns) {
        // No write: the three columns still describe what AniList answered.
        unchanged += 1;
        continue;
      }

      // A `null` answer means the series was deleted mid-run; it still counts as a rewrite attempt.
      await this.seriesRepo.updateAiring(series.id, airing);
      changed += 1;
    }

    const due = await this.collectDue(refreshed, schedules, now);

    // The download policy must never turn a good refresh into a non-2xx: the hub retries any non-2xx
    // forever, so a bug in `autoGrab` is logged and the answer keeps the refresh report with an empty
    // grab report.
    let auto = {
      grabbed: [] as AiringScanResultDto['grabbed'],
      grabFailed: [] as AiringScanResultDto['grabFailed'],
      skippedAuto: { autoDownloadOff: 0, inFlight: 0, retry: 0, capped: 0 },
    };
    try {
      auto = await this.airingGrab.autoGrab({ refreshed, due, now });
    } catch (error) {
      this.logger.warn(`automatic download failed after the refresh: ${describe(error)}`);
    }

    return {
      scanned: candidates.length,
      changed,
      unchanged,
      skipped: all.length - candidates.length,
      due,
      failed,
      ...auto,
    };
  }

  /**
   * Episodes the tracker owes: monitored candidate, aired, no file. A candidate whose metadata could
   * not be read has no freshly derived state to judge against and is left out (it is in `failed`).
   * Ordered by series id then episode number, so the answer is stable run to run.
   *
   * The rows are not the whole list: a season whose count AniList does not know materialised no row
   * at all, and only the complete list (T9.10) can name the episode that aired last night.
   */
  private async collectDue(
    refreshed: RefreshedSeries[],
    airDates: ReadonlyMap<number, Record<number, string>>,
    now: Date,
  ): Promise<AiringScanDueDto[]> {
    const due: AiringScanDueDto[] = [];

    for (const { series, airing } of refreshed) {
      if (!series.monitored) continue;
      const episodes = await this.owedEpisodes(series, airing, airDates.get(series.id) ?? {});
      for (const episode of episodes) {
        if (episode.hasFile) continue;
        // T45: the per-episode stopwatch also decides what the sweep owes. An episode the user
        // unmonitored is skipped even while its series is monitored.
        if (!episode.monitored) continue;
        // The only gate to being owed. An episode whose known air date is still ahead is never due,
        // so the rows that exist to be seen are never rows that can be queued early.
        if (!isAired(episode.number, episode.airDate, airing, now)) continue;
        due.push({ seriesId: series.id, episode: episode.number });
      }
    }

    return due.sort((a, b) => a.seriesId - b.seriesId || a.episode - b.episode);
  }

  /**
   * What a sweep may owe for one series. A season with a usable AniList count materialises every
   * episode it expects at add time, so its persisted rows are the list and nothing is invented. A
   * season whose count is unknown has no rows until a release names one, so the same complete list
   * the detail screen shows is used — that is what makes the next episode grabbable once it airs.
   */
  private async owedEpisodes(
    series: Series,
    airing: AiringState,
    airDates: Record<number, string>,
  ): Promise<readonly OwedEpisode[]> {
    const rows = await this.episodeRepo.listBySeries(series.id);
    if (hasKnownTotal(series.episodesTotal)) return rows;

    return buildEpisodeList(rows, [], series.episodesTotal, {
      seriesId: series.id,
      monitored: series.monitored,
      season: series.seasonIndex,
      airDates,
      airingStatus: airing.airingStatus,
      nextEpisodeNumber: airing.nextEpisodeNumber,
    });
  }
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
