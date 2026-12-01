import { BadGatewayException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
import { SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { SeriesRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import { CoverageReader } from './releases.coverage.read.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { ReleaseFeed } from './releases.feed.js';
import type { ListReleasesOptions } from './releases.feed.js';
import { ReleaseProfiles } from './releases.profile.js';
import { searchAliases } from './releases.query.js';
import { ReleaseRefresher } from './releases.refresh.js';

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
 * The work is split by responsibility around this class, and this class owns the order of the
 * calls — refresh, reprice, read. The pure read rules live in `releases.query.ts`, the search in
 * `releases.refresh.ts`, the pricing in `releases.reprice.ts`, the served rows and their pack
 * decoration in `releases.feed.ts`, the coverage projection in `releases.coverage.read.ts` and the
 * effective profile in `releases.profile.ts`.
 */
@Injectable()
export class ReleasesService {
  private readonly logger = new Logger(ReleasesService.name);

  /** Searches `ensureStored` already started, keyed by series, so a burst shares one indexer call. */
  private readonly ensureInFlight = new Map<number, Promise<boolean>>();

  /** When `ensureStored` last searched a series, so an empty feed is not re-queried per keystroke. */
  private readonly ensureAttemptedAt = new Map<number, number>();

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(ReleaseProfiles) private readonly profiles: ReleaseProfiles,
    @Inject(ReleaseRefresher) private readonly refresher: ReleaseRefresher,
    @Inject(ReleaseFeed) private readonly feed: ReleaseFeed,
    @Inject(CoverageReader) private readonly coverageReader: CoverageReader,
  ) {}

  async list(seriesId: number, options: ListReleasesOptions): Promise<ReleaseDto[]> {
    const series = await this.requireSeries(seriesId);

    // The profile the refresh scores with is the one the read gate checks against, so the aliases
    // that decide what is stored and what is served can never drift apart (T19.1).
    const aliases = searchAliases(series);
    const profile = await this.profiles.effective(series, aliases);

    // One tracked item is one season (T9.15): the series' season is the default search context, an
    // explicit query value still wins for previews/inspection.
    if (options.refresh) {
      await this.refresher.refresh(
        series,
        aliases,
        { ...options, season: options.season ?? series.seasonIndex },
        profile,
      );
    }

    return this.feed.read(series, options, profile);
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
    const series = await this.requireSeries(seriesId);

    if (await this.feed.hasStored(seriesId)) return false;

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
        await this.profiles.effective(series, aliases),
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
   * rule (T18.7). `404` mirrors the list route; the projection itself is `CoverageReader`.
   */
  async coverage(seriesId: number, season?: number): Promise<CoverageDto> {
    return this.coverageReader.read(await this.requireSeries(seriesId), season);
  }

  /**
   * The effective profile of one series, as the feed scores it.
   *
   * The rules preview extends a series' profile instead of rebuilding it, so it asks this reader
   * for the base rather than merging the stored override over the global row on its own: the
   * inheritance order has one implementation, and a preview can never rank against a profile the
   * feed would not use (T9.11/T14.2).
   */
  async effectiveProfile(series: Series): Promise<SeriesScoreProfile> {
    return this.profiles.effective(series, searchAliases(series));
  }

  /** The series row, or the `404` every releases route answers for an id nobody tracks. */
  private async requireSeries(seriesId: number): Promise<Series> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    return series;
  }
}

/**
 * The public names the rest of the api already imports from this module: the pure read rules and
 * the budgets. They live in their own files now and stay reachable here so a caller — and a spec —
 * keeps one import site.
 */
export type { ListReleasesOptions } from './releases.feed.js';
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
