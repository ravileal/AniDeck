import { Inject, Injectable } from '@nestjs/common';
import { EPISODE_REPOSITORY, RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, ReleaseRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { applyPrice, ReleaseRepricer } from './releases.reprice.js';
import { summariseCoverage } from './releases.coverage.js';
import type { CoverageDto } from './releases.dto.js';
import { ReleaseProfiles } from './releases.profile.js';
import { keepForSeriesTitle, searchAliases } from './releases.query.js';

/**
 * `GET /api/v1/series/:id/releases/coverage` (task T9.9): a read-only summary under the running
 * rule (T18.7).
 *
 * No search port call and no write: it reads the persisted releases, prices them with the series'
 * effective profile and the **series-level** context (`season: series.seasonIndex`, no episode) —
 * the same context a series-level feed read uses — then derives the same complete episode list the
 * detail screen shows (T9.10) and folds both through `summariseCoverage`. The pricing walk is
 * cache-only (`maxFetches: 0`), so a rule change reaches this endpoint on the next read.
 *
 * It is the third read beside the feed, and it is the only one that also reads the `episodes`
 * table: that is why it lives here instead of inside `ReleasesService`, which never needs an
 * episode row.
 */
@Injectable()
export class CoverageReader {
  constructor(
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(ReleaseRepricer) private readonly repricer: ReleaseRepricer,
    @Inject(ReleaseProfiles) private readonly profiles: ReleaseProfiles,
  ) {}

  /**
   * The coverage of one series — `404` is the caller's, it already holds the series row.
   *
   * The series' season is the default and the only one the api knows (T9.15): an explicit `season`
   * of another cour answers an empty episode list instead of inventing a franchise.
   */
  async read(series: Series, season?: number): Promise<CoverageDto> {
    const requested = season ?? series.seasonIndex;
    const [rows, stored, profile] = await Promise.all([
      this.episodes.listBySeries(series.id),
      this.releases.listBySeries(series.id),
      this.profiles.effective(series, searchAliases(series)),
    ]);
    // Coverage counts what the list serves and nothing else (T19.1): a stale row that names another
    // show must not attribute an episode, inflate `packs` or show up in `unnumbered`.
    const served = keepForSeriesTitle(stored, profile.aliases);

    // Coverage derives verdicts and scores from the running rule (T18.7, requirement 2): it is a
    // price read like the feed, so it cannot serve a tuple an older rule generation wrote. The walk
    // is the feed's own (`priceStoredSeries`), cache-only, and nothing is written back — the endpoint
    // stays read-only.
    const priced = await this.repricer.priceForCoverage(series, profile, served);
    const releases = served.map((row) => applyPrice(row, priced.prices.get(row.id)));

    const episodes = buildEpisodeList(rows, releases, series.episodesTotal, {
      seriesId: series.id,
      monitored: series.monitored,
      season: series.seasonIndex,
      // Coverage is a read too, so a still-releasing season's future rows are `upcoming` here as
      // well (T20.1). Not a persisted fact: the clock is only read by the service layer.
      now: new Date().toISOString(),
    });

    return summariseCoverage(episodes, releases, requested, series.id);
  }
}
