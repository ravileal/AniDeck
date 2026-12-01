import { BadGatewayException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import {
  DATABASE_CONTEXT,
  RELEASE_REPOSITORY,
  SERIES_REPOSITORY,
  EPISODE_REPOSITORY,
  SETTINGS_REPOSITORY,
} from '../db/nest.providers.js';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import { readScoringProfile } from '../db/repositories/settings.repository.js';
import type { Series } from '../db/types.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isDeadRelease } from '../series/series.selection.js';
import { summariseCoverage } from './releases.coverage.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { toReleaseDto } from './releases.mapper.js';
import { PackFileDecorator } from './releases.files.js';
import { ReleaseRefresher } from './releases.refresh.js';
import { ReleaseRepricer, applyPrice } from './releases.reprice.js';
import {
  keepForEpisode,
  keepForSeriesTitle,
  scoringProfile,
  searchAliases,
} from './releases.query.js';
import { ReleaseDescriptionsService } from './release-descriptions.service.js';
import { RELEASES_SEARCH_PORT } from './releases.providers.js';
import type { ReleaseSearchPort } from './releases.providers.js';

/** Query options of `GET /api/v1/series/:id/releases` once the controller has parsed them. */
export interface ListReleasesOptions {
  season?: number;
  episode?: number;
  /** `false` answers from the database only and never calls the search port. */
  refresh: boolean;
}

/**
 * How long a series that came back empty stays quiet (task T14.3). The scoring screens re-preview on
 * every profile edit, so without a cool-down a weekly show with no release yet would cost one
 * indexer search per keystroke.
 */
export const ENSURE_SEARCH_COOL_DOWN_MS = 60_000;

/**
 * `GET /api/v1/series/:id/releases` (task T9.1): search → parse → score → persist → list.
 *
 * Determinism: the only clock read is the repository's `fetched_at`; searches, parsing and scoring
 * are pure functions of the series row and the feed. Nothing here sorts the response — the
 * repository already returns accepted → unsure → rejected, score desc, seeders desc, and re-sorting
 * would hide the scorer's ranking from the UI.
 *
 * The work is split by responsibility around this class: the pure read rules live in
 * `releases.query.ts`, the refresh (search + pages + persistence rule) in `releases.refresh.ts`,
 * the pricing of stored rows in `releases.reprice.ts` and the pack-file decoration in
 * `releases.files.ts`. This service keeps the order of the calls — refresh, reprice, read.
 */
@Injectable()
export class ReleasesService {
  private readonly logger = new Logger(ReleasesService.name);

  /** Searches `ensureStored` already started, keyed by series, so a burst shares one indexer call. */
  private readonly ensureInFlight = new Map<number, Promise<boolean>>();

  /** When `ensureStored` last searched a series, so an empty feed is not re-queried per keystroke. */
  private readonly ensureAttemptedAt = new Map<number, number>();

  private readonly refresher: ReleaseRefresher;
  private readonly repricer: ReleaseRepricer;
  private readonly packFiles: PackFileDecorator;

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(RELEASES_SEARCH_PORT) private readonly search: ReleaseSearchPort,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
  ) {
    this.refresher = new ReleaseRefresher({
      search: this.search,
      releases: this.releaseRepo,
      descriptions: this.descriptions,
      logger: this.logger,
    });
    this.repricer = new ReleaseRepricer({
      releases: this.releaseRepo,
      descriptions: this.descriptions,
      logger: this.logger,
    });
    this.packFiles = new PackFileDecorator(this.descriptions, this.logger);
  }

  async list(seriesId: number, options: ListReleasesOptions): Promise<ReleaseDto[]> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const aliases = searchAliases(series);
    // The profile the refresh scores with is the one the read gate checks against, so the aliases
    // that decide what is stored and what is served can never drift apart (T19.1).
    const profile = await this.effectiveProfile(series, aliases);

    // One tracked item is one season (T9.15): the series' season is the default search context, an
    // explicit query value still wins for previews/inspection.
    const context: ListReleasesOptions = {
      ...options,
      season: options.season ?? series.seasonIndex,
    };

    if (context.refresh) await this.refresher.refresh(series, aliases, context, profile);

    // The read path reprices before it answers (T18.6): a stored row keeps the tuple of the rule
    // generation that wrote it otherwise, and `?refresh=false` / the airing pick would serve it.
    // The pass is cache-only, so a refresh=false read still never touches an indexer.
    await this.repricer.reprice(series, profile, context);

    // Rows persisted by an earlier episode stay in the database; the filters run again on read.
    // The title gate runs first because it is identity, not preference: a row that names another
    // show is not an option for this series at all, while a rejected camrip still is (T19.1).
    // A dead row (zero seeders) is stored but never served: grabbing it parks the client at 0 peers
    // forever, so this is a read rule on both the stored and the `refresh=true` read (T23.1).
    const releases = await this.releaseRepo.listBySeries(seriesId);
    const served = keepForSeriesTitle(releases, profile.aliases).filter(
      (release) => keepForEpisode(release.parsed, options.episode) && !isDeadRelease(release),
    );
    const files = await this.packFiles.decorate(
      served,
      options.episode,
      context.season ?? series.seasonIndex,
    );
    return served.map((release) => {
      const pack = files.get(release.id) ?? null;
      return toReleaseDto(release, pack?.name ?? null, pack?.size ?? null);
    });
  }

  /**
   * Fills an empty series from the indexers before a preview answers (task T14.3).
   *
   * The two scoring previews read stored rows by design — a preview re-scores, it never searches —
   * which made a series whose queue was never filled answer "no approved release covers this
   * episode" about a feed nobody had read. A series with zero stored rows has no stored rows to
   * re-score, so it searches once with the same pipeline `?refresh=true` runs (aliases, categories,
   * season context, description pass, upsert) and the preview then reads what that wrote.
   *
   * Three guards keep a screen from turning into a crawler: any stored row means no search at all,
   * a call already in flight is shared, and a series that answered empty stays quiet for
   * {@link ENSURE_SEARCH_COOL_DOWN_MS}. An indexer outage is a logged warning and `false`, never a
   * `502`: the preview still owes the screen its honest empty answer.
   *
   * No `episode` is forwarded on purpose — the rows are persisted for the whole season, not just
   * the episode the screen happens to be showing.
   */
  async ensureStored(seriesId: number, options: { season?: number } = {}): Promise<boolean> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const stored = await this.releaseRepo.listBySeries(seriesId);
    if (stored.length > 0) return false;

    const pending = this.ensureInFlight.get(seriesId);
    if (pending !== undefined) return pending;

    const attemptedAt = this.ensureAttemptedAt.get(seriesId);
    if (attemptedAt !== undefined && Date.now() - attemptedAt < ENSURE_SEARCH_COOL_DOWN_MS) {
      return false;
    }

    const run = this.searchEmptySeries(series, options).finally(() => {
      this.ensureInFlight.delete(seriesId);
      this.ensureAttemptedAt.set(seriesId, Date.now());
    });
    this.ensureInFlight.set(seriesId, run);
    return run;
  }

  /** The search behind {@link ensureStored}: `true` when the indexers were asked. */
  private async searchEmptySeries(series: Series, options: { season?: number }): Promise<boolean> {
    const aliases = searchAliases(series);
    if (aliases.length === 0) return false;

    try {
      await this.refresher.refresh(
        series,
        aliases,
        {
          ...(options.season === undefined ? {} : { season: options.season }),
        },
        await this.effectiveProfile(series, aliases),
      );
      return true;
    } catch (error) {
      if (error instanceof BadGatewayException) {
        this.logger.warn(
          `search for series ${series.id} failed, the preview answers from empty rows: ${error.message}`,
        );
        return false;
      }
      throw error;
    }
  }

  /**
   * `GET /api/v1/series/:id/releases/coverage` (task T9.9): a read-only summary under the running
   * rule (T18.7).
   *
   * No search port call and no write: it reads the persisted releases, prices them with the series'
   * effective profile and the **series-level** context (`season: series.seasonIndex`, no episode) —
   * the same context a series-level feed read uses — then derives the same complete episode list the
   * detail screen shows (T9.10) and folds both through `summariseCoverage`. The pricing walk is
   * cache-only (`maxFetches: 0`), so a rule change reaches this endpoint on the next read.
   * `404` mirrors the list route.
   *
   * The series' season is the default and the only one the api knows (T9.15): an explicit `season`
   * of another cour answers an empty episode list instead of inventing a franchise.
   */
  async coverage(seriesId: number, season?: number): Promise<CoverageDto> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const requested = season ?? series.seasonIndex;
    const [rows, stored, profile] = await Promise.all([
      this.episodeRepo.listBySeries(seriesId),
      this.releaseRepo.listBySeries(seriesId),
      this.effectiveProfile(series, searchAliases(series)),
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
      seriesId,
      monitored: series.monitored,
      season: series.seasonIndex,
      // Coverage is a read too, so a still-releasing season's future rows are `upcoming` here as
      // well (T20.1). Not a persisted fact: the clock is only read by the service layer.
      now: new Date().toISOString(),
    });

    return summariseCoverage(episodes, releases, requested, seriesId);
  }

  /**
   * The effective scoring profile of one series: its stored override over the global profile over
   * the defaults, plus the derived title aliases.
   *
   * One reader, two consumers (T19.1). `refresh` scores with it; the read path and the coverage
   * summary gate with its `aliases`, which is what makes "not stored" and "not served" the same
   * statement about the same series.
   */
  private async effectiveProfile(
    series: Series,
    aliases: readonly string[],
  ): Promise<SeriesScoreProfile> {
    const [stored, global] = await Promise.all([
      this.database.readStoredScoreProfile(series.id),
      readScoringProfile(this.settings),
    ]);
    return scoringProfile({ scoreProfile: stored }, aliases, global);
  }
}

/**
 * The public names the rest of the api already imports from this module: the pure read rules and
 * the budgets. They live in their own files now and stay reachable here so a caller — and a spec —
 * keeps one import site.
 */
export {
  dedupeReleases,
  keepForEpisode,
  keepForSeriesTitle,
  scoringProfile,
  searchAliases,
} from './releases.query.js';
export { PACK_FILE_FETCH_LIMIT } from './releases.files.js';
export type { PackFile } from './releases.files.js';
export { PACK_COVERAGE_FETCH_LIMIT } from './releases.refresh.js';
