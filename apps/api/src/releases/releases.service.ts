import { BadGatewayException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  filterTitleAliases,
  mergeScoreProfile,
  needsDescription,
  parseRelease,
  scoreRelease,
} from '@ravileal/anime-tracker-indexers';
import type { RawRelease } from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  ScoredRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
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
import type { NewRelease, ParsedReleaseData, Series } from '../db/types.js';
import { resolveProfile } from '../scoring/scoring.attributes.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { summariseCoverage } from './releases.coverage.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { toReleaseDto } from './releases.mapper.js';
import type { DescriptionCandidate } from './release-descriptions.service.js';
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

/** The four aliases the pipeline searches with (task T9.1 step 2). */
const MAX_SEARCH_ALIASES = 4;

/**
 * How long a series that came back empty stays quiet (task T14.3). The scoring screens re-preview on
 * every profile edit, so without a cool-down a weekly show with no release yet would cost one
 * indexer search per keystroke.
 */
export const ENSURE_SEARCH_COOL_DOWN_MS = 60_000;

/** The aliases one series searches with, de-duplicated and capped. */
const searchAliases = (series: Series): string[] =>
  filterTitleAliases(series.titleRomaji, series.titleEnglish, series.synonyms).slice(
    0,
    MAX_SEARCH_ALIASES,
  );

/**
 * The parts of `parsed` the episode filter needs. The repository stores the parser output opaquely,
 * so the filter reads the three keys defensively instead of trusting the JSON column.
 */
interface ParsedEpisodeShape {
  readonly episodes?: unknown;
  readonly isSeasonPack?: unknown;
  readonly isBatch?: unknown;
}

/**
 * Keep a release for the requested episode when it names no episode, names this one, or is a
 * season pack/batch. With no `episode` in the query everything is kept (task T9.1 steps 6 and 8).
 */
export const keepForEpisode = (
  parsed: ParsedEpisodeShape,
  episode: number | undefined,
): boolean => {
  if (episode === undefined) return true;
  const episodes = Array.isArray(parsed.episodes)
    ? parsed.episodes.filter((entry): entry is number => typeof entry === 'number')
    : [];
  if (episodes.length === 0) return true;
  if (episodes.includes(episode)) return true;
  return parsed.isSeasonPack === true || parsed.isBatch === true;
};

/**
 * A release belongs to another season when it names a positive integer season different from the
 * context. A missing/garbage season (movies, season-less batches) is untouched by this rule (T9.15).
 */
export const isForeignSeason = (
  releaseSeason: number | null,
  contextSeason: number | undefined,
): boolean =>
  contextSeason !== undefined &&
  releaseSeason !== null &&
  Number.isInteger(releaseSeason) &&
  releaseSeason > 0 &&
  releaseSeason !== contextSeason;

/**
 * Score one feed row with the season/episode the request asked for (T9.6). A release of another
 * season is rejected outright (T9.15) instead of just losing the `season_mismatch` points: the
 * series owns one season, so a different cour is never a candidate for it.
 */
export const scoreWithContext = (
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  options: Pick<ListReleasesOptions, 'season' | 'episode'>,
): ScoredRelease => {
  const scored = scoreRelease(parsed, raw, profile, {
    season: options.season,
    episode: options.episode,
  });

  if (isForeignSeason(parsed.season, options.season)) {
    return { ...scored, verdict: 'rejected', rejectedReason: 'season_mismatch' };
  }

  return scored;
};

/**
 * One series' effective scoring preferences (series patch over global over defaults) plus the
 * derived title aliases, de-duplicated.
 */
export const scoringProfile = (
  series: Pick<Series, 'scoreProfile'>,
  aliases: readonly string[],
  global: SeriesScoreProfile | null = null,
): SeriesScoreProfile => {
  const base = resolveProfile(series.scoreProfile, global).profile;
  return mergeScoreProfile(base, { aliases: [...base.aliases, ...aliases] });
};

/**
 * Dedupe the merged feed by `infoHash` when present, else by `guid`, keeping the first occurrence
 * (task T9.1 step 5). Indexer order is the configured order, release order is the feed order.
 */
export const dedupeReleases = (releases: readonly RawRelease[]): RawRelease[] => {
  const seen = new Set<string>();
  const unique: RawRelease[] = [];

  for (const release of releases) {
    const byHash = release.infoHash !== null && release.infoHash !== '';
    const key = byHash ? `infoHash:${release.infoHash}` : `guid:${release.guid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(release);
  }

  return unique;
};

/**
 * `GET /api/v1/series/:id/releases` (task T9.1): search → parse → score → persist → list.
 *
 * Determinism: the only clock read is the repository's `fetched_at`; searches, parsing and scoring
 * are pure functions of the series row and the feed. Nothing here sorts the response — the
 * repository already returns accepted → unsure → rejected, score desc, seeders desc, and re-sorting
 * would hide the scorer's ranking from the UI.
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
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
    @Inject(RELEASES_SEARCH_PORT) private readonly search: ReleaseSearchPort,
    @Inject(EPISODE_REPOSITORY) private readonly episodeRepo: EpisodeRepository,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
    @Inject(DATABASE_CONTEXT) private readonly database: DatabaseContext,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
  ) {}

  async list(seriesId: number, options: ListReleasesOptions): Promise<ReleaseDto[]> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const aliases = searchAliases(series);

    // One tracked item is one season (T9.15): the series' season is the default search context, an
    // explicit query value still wins for previews/inspection.
    const context: ListReleasesOptions = {
      ...options,
      season: options.season ?? series.seasonIndex,
    };

    if (context.refresh) await this.refresh(series, aliases, context);

    // Rows persisted by an earlier episode stay in the database; the filter runs again on read.
    const releases = await this.releaseRepo.listBySeries(seriesId);
    return releases
      .filter((release) => keepForEpisode(release.parsed, options.episode))
      .map(toReleaseDto);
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
      await this.refresh(series, aliases, {
        refresh: true,
        ...(options.season === undefined ? {} : { season: options.season }),
      });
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
   * `GET /api/v1/series/:id/releases/coverage` (task T9.9): a database-only summary.
   *
   * No search port call and no write: it reads the persisted releases, derives the same complete
   * episode list the detail screen shows (T9.10) and folds both through `summariseCoverage`, so a
   * synthetic episode is reported with the very releases that put it on the list. `404` mirrors the
   * list route.
   *
   * The series' season is the default and the only one the api knows (T9.15): an explicit `season`
   * of another cour answers an empty episode list instead of inventing a franchise.
   */
  async coverage(seriesId: number, season?: number): Promise<CoverageDto> {
    const series = await this.seriesRepo.findById(seriesId);
    if (series === null) throw new NotFoundException({ error: 'not_found' });

    const requested = season ?? series.seasonIndex;
    const [rows, releases] = await Promise.all([
      this.episodeRepo.listBySeries(seriesId),
      this.releaseRepo.listBySeries(seriesId),
    ]);
    const episodes = buildEpisodeList(rows, releases, series.episodesTotal, {
      seriesId,
      monitored: series.monitored,
      season: series.seasonIndex,
    });

    return summariseCoverage(episodes, releases, requested, seriesId);
  }

  private async refresh(
    series: Series,
    aliases: readonly string[],
    options: ListReleasesOptions,
  ): Promise<void> {
    if (aliases.length === 0) return;

    const [stored, global] = await Promise.all([
      this.database.readStoredScoreProfile(series.id),
      readScoringProfile(this.settings),
    ]);
    const profile = scoringProfile({ scoreProfile: stored }, aliases, global);

    const outcomes = await this.search.search({
      aliases,
      categories: profile.categories,
      ...(options.season === undefined ? {} : { season: options.season }),
      ...(options.episode === undefined ? {} : { episode: options.episode }),
    });

    const failed = outcomes.filter((outcome) => outcome.error !== null);
    for (const outcome of failed) {
      this.logger.warn(
        `indexer ${outcome.indexer} failed: ${outcome.error?.message ?? 'unknown error'}`,
      );
    }
    // An empty list must mean "the feeds answered and had nothing", never "the network died".
    if (outcomes.length > 0 && failed.length === outcomes.length) {
      throw new BadGatewayException({
        error: 'indexers_unavailable',
        indexers: failed.map((outcome) => outcome.indexer),
      });
    }

    const fetched = dedupeReleases(outcomes.flatMap((outcome) => outcome.releases));

    // Two passes (T14.1): the title is free, the release page is one request. Parse every title
    // first, then read pages only for the releases the title could not settle.
    const parsedRows = fetched.map((raw) => ({
      raw,
      parsed: parseRelease(raw.title, profile.values, raw.category),
    }));

    const candidates: DescriptionCandidate[] = [];
    for (const entry of parsedRows) {
      if (!keepForEpisode(entry.parsed, options.episode)) continue;
      if (!needsDescription(entry.parsed, profile.values)) continue;
      candidates.push({ url: entry.raw.guid, indexer: entry.raw.indexer });
    }
    const described = candidates.length === 0 ? null : await this.descriptions.describe(candidates);
    if (described !== null) {
      const { fetched: pages, cached, failed, skipped, elapsedMs } = described.stats;
      this.logger.log(
        `descriptions: ${pages} fetched, ${cached} cached, ${failed} failed, ${skipped} skipped in ${elapsedMs} ms`,
      );
    }

    const rows: NewRelease[] = [];
    for (const entry of parsedRows) {
      const { raw } = entry;
      const page = described?.descriptions.get(raw.guid) ?? null;
      // The same value sets the scorer reads, so a custom resolution added on the screen parses.
      const parsed =
        page === null ? entry.parsed : parseRelease(raw.title, profile.values, raw.category, page);
      if (!keepForEpisode(parsed, options.episode)) continue;
      const scored = scoreWithContext(parsed, raw, profile, options);
      rows.push({
        seriesId: series.id,
        indexer: raw.indexer,
        title: raw.title,
        guid: raw.guid,
        infoHash: raw.infoHash,
        size: raw.size,
        seeders: raw.seeders ?? 0,
        category: raw.category,
        // The repository serialises this object into the `parsed` JSON column.
        parsed: parsed as unknown as ParsedReleaseData,
        score: scored.score,
        verdict: scored.verdict,
        rejectedReason: scored.rejectedReason,
        reasons: scored.reasons,
        // The indexer parses the feed date; persist its ISO form and keep `null` when absent.
        publishedAt: raw.publishedAt === null ? null : raw.publishedAt.toISOString(),
      });
    }

    if (rows.length > 0) await this.releaseRepo.upsertMany(rows);
  }
}
