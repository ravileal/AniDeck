import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { ReleaseRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import { priceStoredSeries, repriceStoredSeries } from '../scoring/stored-evaluation.js';
import type { StoredPrice } from '../scoring/stored-evaluation.js';
import { ReleaseDescriptionsService } from './release-descriptions.service.js';
import type { RefreshScope } from './releases.refresh.js';

/**
 * Pricing of the stored rows under the running rule (T18.6, T18.7).
 *
 * Two readers, one walk. The list reprices before it answers and writes only the tuples that moved;
 * coverage prices the same rows cache-only and writes nothing. Both go through
 * `stored-evaluation.ts`, so a rule change cannot reach one screen and miss the other.
 *
 * The per-series chain is what makes two concurrent reads safe: the previous pass settles first, so
 * no two passes of the same series interleave their writes. Identical concurrent calls share the
 * queue instead of racing; the later pass then reads the rows the earlier one wrote.
 */

@Injectable()
export class ReleaseRepricer {
  /** The tail of each series' reprice chain, removed when it is still the tail. */
  private readonly queue = new Map<number, Promise<void>>();
  private readonly logger = new Logger(ReleaseRepricer.name);

  constructor(
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(ReleaseDescriptionsService) private readonly descriptions: ReleaseDescriptionsService,
  ) {}

  /** Queue one repricing pass per series (T18.6, requirement 5). */
  reprice(series: Series, profile: SeriesScoreProfile, options: RefreshScope): Promise<void> {
    const previous = this.queue.get(series.id);
    const run = (previous === undefined ? Promise.resolve() : previous.catch(() => undefined)).then(
      () => this.runReprice(series, profile, options),
    );
    this.queue.set(series.id, run);
    const clear = (): void => {
      if (this.queue.get(series.id) === run) this.queue.delete(series.id);
    };
    void run.then(clear, clear);
    return run;
  }

  /**
   * One repricing pass over the series' stored rows (T18.6).
   *
   * It makes no search-port call and reads pages cache-only, so it can run after `refresh=false`.
   * `repriceStoredSeries` prices every stored row with the running profile and the preview's own
   * walk, and writes only the tuples that moved; the log line is the measured answer, not a guess.
   */
  private async runReprice(
    series: Series,
    profile: SeriesScoreProfile,
    options: RefreshScope,
  ): Promise<void> {
    const releases = await this.releases.listBySeries(series.id);
    if (releases.length === 0) return;

    const result = await repriceStoredSeries({
      releases,
      profile,
      context: {
        season: options.season,
        episode: options.episode ?? null,
        episodesTotal: series.episodesTotal ?? undefined,
      },
      reader: this.descriptions,
      write: (updates) => this.releases.updatePrice(updates),
    });

    this.logger.log(
      `stored prices series ${series.id}: ${result.written} of ${result.considered} row(s) repriced, ${result.pageReads} page(s) read`,
    );
  }

  /**
   * Price the served rows for the coverage summary (T18.7): the feed's own cache-only walk, no
   * write. Returns the prices keyed by release id; a row with no entry keeps what it was stored
   * with.
   */
  async priceForCoverage(
    series: Series,
    profile: SeriesScoreProfile,
    releases: readonly Release[],
  ): Promise<Awaited<ReturnType<typeof priceStoredSeries>>> {
    return priceStoredSeries({
      releases,
      profile,
      context: {
        season: series.seasonIndex,
        episode: null,
        ...(series.episodesTotal === null ? {} : { episodesTotal: series.episodesTotal }),
      },
      reader: this.descriptions,
    });
  }
}

/** A stored row with the price the running rule gives it; an unpriced row keeps its own tuple. */
export const applyPrice = (row: Release, price: StoredPrice | undefined): Release => {
  if (price === undefined) return row;
  return {
    ...row,
    parsed: price.parsed,
    score: price.scored.score,
    verdict: price.scored.verdict,
    rejectedReason: price.scored.rejectedReason,
    reasons: [...price.scored.reasons],
  };
};
