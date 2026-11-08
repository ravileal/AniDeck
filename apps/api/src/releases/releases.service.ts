import { BadGatewayException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  filterTitleAliases,
  mergeScoreProfile,
  namesSeries,
  parseRelease,
  scoreWithContext,
  withFileCoverage,
} from '@ravileal/anime-tracker-indexers';
import type { IndexerId, ParsedRelease, RawRelease } from '@ravileal/anime-tracker-indexers';
import type { ReleaseContext, SeriesScoreProfile } from '@ravileal/anime-tracker-indexers';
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
import type { NewRelease, ParsedReleaseData, Release, Series } from '../db/types.js';
import { resolveProfile } from '../scoring/scoring.attributes.js';
import {
  describeWalk,
  levelOneRow,
  rankSecondLevel,
  walkSecondLevel,
} from '../scoring/second-level.js';
import type { SecondLevelEvidence } from '../scoring/second-level.js';
import {
  packFileForEpisode,
  packFileSizeFor,
  previewCandidates,
} from '../scoring/scoring.preview.js';
import { repriceStoredSeries, priceStoredSeries } from '../scoring/stored-evaluation.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isDeadRelease, parsedProvidesEpisode } from '../series/series.selection.js';
import { parsedEpisodes, summariseCoverage } from './releases.coverage.js';
import type { CoverageDto, ReleaseDto } from './releases.dto.js';
import { toReleaseDto } from './releases.mapper.js';
import {
  DESCRIPTION_FETCH_LIMIT,
  ReleaseDescriptionsService,
  canReadDescription,
} from './release-descriptions.service.js';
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
 * Unnumbered packs whose file list one refresh reads for coverage (T18.2). The pass is coverage
 * only — it never changes a score or a verdict — so a tight cap keeps the extra requests bounded.
 */
export const PACK_COVERAGE_FETCH_LIMIT = 10;

/**
 * Pages one decorated release read may fetch for the `file` field (T20.1). Cached pages are free,
 * so the cap only bounds the uncached ones: five is a screenful of packs, not a crawl.
 */
export const PACK_FILE_FETCH_LIMIT = 5;

/** The file a pack row would fetch, and its size in bytes when the page states one (T22.2). */
export interface PackFile {
  readonly name: string;
  readonly size: number | null;
}

/** A row whose page can name one file for the episode: a season pack or a multi-episode batch. */
const isMultiFileRelease = (release: Release): boolean => {
  const parsed =
    typeof release.parsed === 'object' && release.parsed !== null
      ? (release.parsed as { isSeasonPack?: unknown })
      : {};
  return parsed.isSeasonPack === true || parsedEpisodes(release.parsed).length > 1;
};

/**
 * How long a series that came back empty stays quiet (task T14.3). The scoring screens re-preview on
 * every profile edit, so without a cool-down a weekly show with no release yet would cost one
 * indexer search per keystroke.
 */
export const ENSURE_SEARCH_COOL_DOWN_MS = 60_000;

/**
 * The aliases one series searches **and** scores with, de-duplicated and capped.
 *
 * The scoring previews build their candidate profile from the same list: a row the feed rejected
 * as `title_mismatch` must not come back `accepted` on the rules screen.
 */
export const searchAliases = (
  series: Pick<Series, 'titleRomaji' | 'titleEnglish' | 'synonyms'> & {
    titleNative?: string | null;
  },
): string[] =>
  filterTitleAliases(
    series.titleRomaji,
    series.titleEnglish,
    series.synonyms,
    series.titleNative,
  ).slice(0, MAX_SEARCH_ALIASES);

/**
 * The stored rows a screen may serve: those whose title names the series (T19.1).
 *
 * The identity rule belongs to the scorer (`namesSeries`), and the rows archived before the rule
 * existed never met it — a release can be `accepted` today because it earned its score before the
 * gate shipped. Filtering on read is therefore the only way to keep the screens clean without
 * re-fetching the feed, and it deliberately does **not** delete anything: a stale row stays in the
 * database, invisible, until the next refresh overwrites or expires it. Verdicts and reasons are
 * never touched, so a preference rejection (`camrip`, no PT-BR, wrong season) is still served.
 */
export const keepForSeriesTitle = <Row extends { title: string }>(
  rows: readonly Row[],
  aliases: readonly string[],
): Row[] => rows.filter((row) => namesSeries(row.title, aliases));

/**
 * Keep a release for the requested episode with the one pool predicate (T18.6).
 *
 * The same question is asked by the feed's read filter, the refresh's walk and persisted set, the
 * preview's candidate pool and the download pick, so it must have one answer: a release that names
 * the episode, or an unnumbered pack/batch. A batch whose title names only episode 300 is therefore
 * not kept for episode 1 — it is a candidate for 300 and on a series-level read. With no `episode`
 * in the query everything is kept (task T9.1 steps 6 and 8).
 */
export const keepForEpisode = (parsed: unknown, episode: number | undefined): boolean =>
  episode === undefined ? true : parsedProvidesEpisode(parsed, episode);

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

  /**
   * The tail of each series' reprice chain (T18.6). Two reads of the same series must not write the
   * same rows at once: the second waits for the first, then prices what the first wrote (which is
   * usually zero rows). The entry is removed when it is still the tail, so a quiet series does not
   * leak a promise.
   */
  private readonly repriceQueue = new Map<number, Promise<void>>();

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
    // The profile the refresh scores with is the one the read gate checks against, so the aliases
    // that decide what is stored and what is served can never drift apart (T19.1).
    const profile = await this.effectiveProfile(series, aliases);

    // One tracked item is one season (T9.15): the series' season is the default search context, an
    // explicit query value still wins for previews/inspection.
    const context: ListReleasesOptions = {
      ...options,
      season: options.season ?? series.seasonIndex,
    };

    if (context.refresh) await this.refresh(series, aliases, context, profile);

    // The read path reprices before it answers (T18.6): a stored row keeps the tuple of the rule
    // generation that wrote it otherwise, and `?refresh=false` / the airing pick would serve it.
    // The pass is cache-only, so a refresh=false read still never touches an indexer.
    await this.reprice(series, profile, context);

    // Rows persisted by an earlier episode stay in the database; the filters run again on read.
    // The title gate runs first because it is identity, not preference: a row that names another
    // show is not an option for this series at all, while a rejected camrip still is (T19.1).
    // A dead row (zero seeders) is stored but never served: grabbing it parks the client at 0 peers
    // forever, so this is a read rule on both the stored and the `refresh=true` read (T23.1).
    const releases = await this.releaseRepo.listBySeries(seriesId);
    const served = keepForSeriesTitle(releases, profile.aliases).filter(
      (release) => keepForEpisode(release.parsed, options.episode) && !isDeadRelease(release),
    );
    const files = await this.decorateEpisodeFiles(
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
   * The file each pack row would fetch for `episode` (T20.1, sizes added by T22.2), read from the
   * release page exactly like the scoring preview does.
   *
   * Only multi-episode rows are asked; the page comes from the same description service and cache
   * the preview uses, with {@link PACK_FILE_FETCH_LIMIT} bounding the uncached reads. A page that
   * was not read (budget, unsupported site, failed fetch) leaves `null` — the list never guesses and
   * never 502s because of decoration.
   */
  private async decorateEpisodeFiles(
    releases: readonly Release[],
    episode: number | undefined,
    season: number,
  ): Promise<Map<number, PackFile | null>> {
    const files = new Map<number, PackFile | null>();
    if (episode === undefined) return files;

    const eligible = releases.filter(isMultiFileRelease);
    if (eligible.length === 0) return files;

    try {
      const batch = await this.descriptions.describe(
        eligible.map((release) => ({
          url: release.guid,
          indexer: release.indexer as IndexerId,
        })),
        { maxFetches: PACK_FILE_FETCH_LIMIT },
      );
      for (const release of eligible) {
        const page = batch.descriptions.get(release.guid);
        const name = packFileForEpisode(page, episode, season);
        files.set(release.id, name === null ? null : { name, size: packFileSizeFor(page, name) });
      }
    } catch (error) {
      // Decoration is best effort: the list still owes the screen its rows.
      this.logger.warn(
        `could not decorate release files for episode ${episode}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      for (const release of eligible) files.set(release.id, null);
    }
    return files;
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
      await this.refresh(
        series,
        aliases,
        {
          refresh: true,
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
    const priced = await priceStoredSeries({
      releases: served,
      profile,
      context: {
        season: series.seasonIndex,
        episode: null,
        ...(series.episodesTotal === null ? {} : { episodesTotal: series.episodesTotal }),
      },
      reader: this.descriptions,
    });
    const releases = served.map((row) => {
      const price = priced.prices.get(row.id);
      if (price === undefined) return row;
      return {
        ...row,
        parsed: price.parsed,
        score: price.scored.score,
        verdict: price.scored.verdict,
        rejectedReason: price.scored.rejectedReason,
        reasons: [...price.scored.reasons],
      };
    });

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

  /**
   * Queue one repricing pass per series (T18.6, requirement 5).
   *
   * The chain is what makes two concurrent reads safe: the previous pass (or an immediately
   * resolved promise) settles first, so no two passes of the same series interleave their writes.
   * Identical concurrent calls share the queue instead of racing; the later pass then reads the
   * rows the earlier one wrote and usually writes nothing.
   */
  private reprice(
    series: Series,
    profile: SeriesScoreProfile,
    options: ListReleasesOptions,
  ): Promise<void> {
    const previous = this.repriceQueue.get(series.id);
    const run = (previous === undefined ? Promise.resolve() : previous.catch(() => undefined)).then(
      () => this.runReprice(series, profile, options),
    );
    this.repriceQueue.set(series.id, run);
    const clear = (): void => {
      if (this.repriceQueue.get(series.id) === run) this.repriceQueue.delete(series.id);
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
    options: ListReleasesOptions,
  ): Promise<void> {
    const releases = await this.releaseRepo.listBySeries(series.id);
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
      write: (updates) => this.releaseRepo.updatePrice(updates),
    });

    this.logger.log(
      `stored prices series ${series.id}: ${result.written} of ${result.considered} row(s) repriced, ${result.pageReads} page(s) read`,
    );
  }

  private async refresh(
    series: Series,
    aliases: readonly string[],
    options: ListReleasesOptions,
    profile: SeriesScoreProfile,
  ): Promise<void> {
    if (aliases.length === 0) return;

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

    // Two levels (T14.1/T17.2): the title is free, the release page is one request. Level 1 parses
    // and scores every title; level 2 is the shared walk (`second-level.ts`) — the page of the row
    // that could still change the answer is read, its evidence is priced into that row only, and the
    // list is re-ranked until a page changes nothing. Same walk, same evidence rule, same comparator
    // as the rules preview, so the stored numbers are the numbers the screen shows.
    //
    // The series total travels with the context (T18.3) so the season gate can read a run of
    // absolute episode numbers as continuity. It is context, never a signal: `scoreRelease` ignores
    // it and the score does not move.
    const scoringContext: ReleaseContext = {
      ...(options.season === undefined ? {} : { season: options.season }),
      ...(options.episode === undefined ? {} : { episode: options.episode }),
      ...(series.episodesTotal === null ? {} : { episodesTotal: series.episodesTotal }),
    };
    const evidence: SecondLevelEvidence = {
      values: profile.values,
      profile,
      ...scoringContext,
    };
    const describedStats = { fetched: 0, cached: 0, failed: 0, elapsedMs: 0 };

    const parsedRows = fetched.map((raw) => ({
      raw,
      parsed: parseRelease(raw.title, profile.values, raw.category),
    }));

    // Coverage only (T18.2): read the file list of the unnumbered packs so "this pack is a season"
    // becomes "this pack names these episodes". The pages are read before the walk and their result
    // is written to the stored row, never into a score: the numbers stay the title's.
    const coverageFiles = await this.readPackCoverage(
      parsedRows,
      profile,
      scoringContext,
      describedStats,
    );

    // The walk pool is the preview's candidate pool (T18.6): the same builder, the same filter, so
    // the refresh cannot walk (and store) a row the preview never sees.
    const levelOne = previewCandidates(
      parsedRows.map((entry) =>
        levelOneRow({
          // A row that is not stored yet has no id: its guid is its identity inside this walk.
          key: entry.raw.guid,
          id: 0,
          fetchedAt: entry.raw.publishedAt?.toISOString() ?? '',
          candidate: entry.raw,
          raw: entry.raw,
          evidence,
        }),
      ),
      options.episode ?? null,
    );

    const walk = await walkSecondLevel({
      candidates: levelOne,
      rank: rankSecondLevel,
      readPage: async (row) => {
        const candidate = { url: row.raw.guid, indexer: row.raw.indexer };
        if (!canReadDescription(candidate)) return null;
        const batch = await this.descriptions.describe([candidate], { maxFetches: 1 });
        describedStats.fetched += batch.stats.fetched;
        describedStats.cached += batch.stats.cached;
        describedStats.failed += batch.stats.failed;
        describedStats.elapsedMs += batch.stats.elapsedMs;
        return batch.descriptions.get(row.raw.guid) ?? null;
      },
      budget: DESCRIPTION_FETCH_LIMIT,
      evidence,
    });

    this.logger.log(
      `descriptions: ${describedStats.fetched} fetched, ${describedStats.cached} cached, ${describedStats.failed} failed, ${describedStats.elapsedMs} ms — ${describeWalk(walk)}`,
    );

    const priced = new Map(walk.rows.map((row) => [row.raw.guid, row]));

    const rows: NewRelease[] = [];
    for (const entry of parsedRows) {
      const { raw } = entry;
      const after = priced.get(raw.guid);
      // The same value sets the scorer reads, so a custom resolution added on the screen parses.
      const base = after?.parsed ?? entry.parsed;
      const files = coverageFiles.get(raw.guid);
      const parsed = files === undefined ? base : withFileCoverage(base, files);
      if (!keepForEpisode(parsed, options.episode)) continue;
      // Scored from `base`, never from coverage: the file list states what the pack covers, not
      // what it is worth. A row keeps the score/verdict/reasons it earned before the read.
      const scored = after?.scored ?? scoreWithContext(base, raw, profile, scoringContext);
      // Identity is a gate, not a preference (T19.1): a release whose title names no alias does not
      // belong to this series, so it is not stored — there is nothing for the screen to explain.
      // Preference rejections (camrip, no PT-BR, wrong season/episode) are still stored, verdict and
      // reasons included, because those are decisions the user may want to see and override.
      if (scored.rejectedReason === 'title_mismatch') continue;
      rows.push({
        seriesId: series.id,
        indexer: raw.indexer,
        title: raw.title,
        guid: raw.guid,
        infoHash: raw.infoHash,
        size: raw.size,
        // Verbatim, `null` included: a feed that carries no count must not read as "dead" (T23.1).
        seeders: raw.seeders,
        category: raw.category,
        // The repository serialises this object into the `parsed` JSON column. The seal the row was
        // scored with travels with it (T18.4): the preview rebuilds its `RawRelease` from this JSON,
        // so without the flag it would price a trusted row without the profile's `trusted` weight.
        parsed: { ...parsed, trusted: raw.trusted } as unknown as ParsedReleaseData,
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

  /**
   * The file list of every unnumbered pack, keyed by guid (T18.2).
   *
   * The candidates are the packs whose title names no episode, ordered by the level-1 score and
   * capped at {@link PACK_COVERAGE_FETCH_LIMIT}. Each page is read through the same injected
   * service the second-level walk uses, so the LRU and `release_descriptions` do the caching and
   * the site sees the same polite one-page call. A failed/unreadable page is neutral: the row is
   * left exactly as the title parsed it, never with a zero list that was not measured.
   */
  private async readPackCoverage(
    rows: readonly { raw: RawRelease; parsed: ParsedRelease }[],
    profile: SeriesScoreProfile,
    context: ReleaseContext,
    stats: { fetched: number; cached: number; failed: number; elapsedMs: number },
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    const candidates = rows
      .filter((entry) => entry.parsed.episodes.length === 0)
      .filter((entry) => entry.parsed.isSeasonPack === true || entry.parsed.isBatch === true)
      // A page this module cannot read would only consume the cap: skip it without a request.
      .filter((entry) => canReadDescription({ url: entry.raw.guid, indexer: entry.raw.indexer }))
      .map((entry) => ({
        raw: entry.raw,
        score: scoreWithContext(entry.parsed, entry.raw, profile, context).score,
      }))
      .sort((left, right) => right.score - left.score)
      .slice(0, PACK_COVERAGE_FETCH_LIMIT);

    const files = new Map<string, readonly string[]>();
    for (const { raw } of candidates) {
      try {
        const batch = await this.descriptions.describe([{ url: raw.guid, indexer: raw.indexer }], {
          maxFetches: 1,
        });
        stats.fetched += batch.stats.fetched;
        stats.cached += batch.stats.cached;
        stats.failed += batch.stats.failed;
        stats.elapsedMs += batch.stats.elapsedMs;
        const page = batch.descriptions.get(raw.guid);
        if (page !== undefined) files.set(raw.guid, page.files);
      } catch {
        // Neutral by contract: an unread page leaves the pack parsed as the title stated it.
      }
    }
    return files;
  }
}
