import { BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import { parseRelease, scoreWithContext } from '@ravileal/anime-tracker-indexers';
import type {
  RawRelease,
  ReleaseContext,
  ReleaseDescription,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { RELEASE_REPOSITORY } from '../db/nest.providers.js';
import type { ReleaseRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import {
  describeWalk,
  levelOneRow,
  rankSecondLevel,
  walkSecondLevel,
} from '../scoring/second-level.js';
import type { SecondLevelEvidence, SecondLevelRow } from '../scoring/second-level.js';
import { previewCandidates } from '../scoring/scoring.preview.js';
import { DESCRIPTION_FETCH_LIMIT, canReadDescription } from './release-descriptions.service.js';
import { ReleaseDescriptionsService } from './release-descriptions.service.js';
import { buildReleaseRows } from './releases.rows.js';
import type { ParsedFeedRow } from './releases.rows.js';
import { dedupeReleases } from './releases.query.js';
import { RELEASES_SEARCH_PORT, type ReleaseSearchPort } from './releases.providers.js';

/**
 * `?refresh=true`: search → parse → score → persist (task T9.1 sections 2–8, T14.1, T17.2, T18.2).
 *
 * The pipeline is the same the scoring previews run, and it must stay that way: level 1 parses and
 * prices every title for free, level 2 (`second-level.ts`) buys the page of the row that could
 * still change the answer, and the pack coverage pass reads the file list of the unnumbered packs
 * (coverage only — it never moves a score). The persistence rule itself lives in
 * `releases.rows.ts`; this class owns the order of the side effects: one search, the coverage
 * pages, the walk's pages, then one upsert.
 */

/** The search scope of one refresh; `refresh` itself is the caller's flag, not a scoring input. */
export interface RefreshScope {
  season?: number;
  episode?: number;
}

/**
 * Unnumbered packs whose file list one refresh reads for coverage (T18.2). The pass is coverage
 * only — it never changes a score or a verdict — so a tight cap keeps the extra requests bounded.
 */
export const PACK_COVERAGE_FETCH_LIMIT = 10;

/** The scoring context of a refresh: season/episode from the query, total from the series. */
const contextOf = (series: Series, scope: RefreshScope): ReleaseContext => ({
  ...(scope.season === undefined ? {} : { season: scope.season }),
  ...(scope.episode === undefined ? {} : { episode: scope.episode }),
  ...(series.episodesTotal === null ? {} : { episodesTotal: series.episodesTotal }),
});

/** One description batch's counters, accumulated in place across the passes of a refresh. */
interface DescribedStats {
  fetched: number;
  cached: number;
  failed: number;
  elapsedMs: number;
}

@Injectable()
export class ReleaseRefresher {
  private readonly logger = new Logger(ReleaseRefresher.name);

  constructor(
    @Inject(RELEASES_SEARCH_PORT) private readonly search: ReleaseSearchPort,
    @Inject(RELEASE_REPOSITORY) private readonly releases: ReleaseRepository,
    @Inject(ReleaseDescriptionsService)
    private readonly descriptions: ReleaseDescriptionsService,
  ) {}

  async refresh(
    series: Series,
    aliases: readonly string[],
    scope: RefreshScope,
    profile: SeriesScoreProfile,
  ): Promise<void> {
    if (aliases.length === 0) return;

    const fetched = await this.searchFeeds(aliases, profile, scope);
    const context = contextOf(series, scope);
    const evidence: SecondLevelEvidence = {
      values: profile.values,
      profile,
      ...context,
    };
    const stats: DescribedStats = { fetched: 0, cached: 0, failed: 0, elapsedMs: 0 };

    const parsedRows: ParsedFeedRow[] = fetched.map((raw) => ({
      raw,
      parsed: parseRelease(raw.title, profile.values, raw.category),
    }));

    // Coverage only (T18.2): read the file list of the unnumbered packs so "this pack is a season"
    // becomes "this pack names these episodes". The pages are read before the walk and their result
    // is written to the stored row, never into a score: the numbers stay the title's.
    const coverageFiles = await this.readPackCoverage(parsedRows, profile, context, stats);

    // The walk pool is the preview's candidate pool (T18.6): the same builder, the same filter, so
    // the refresh cannot walk (and store) a row the preview never sees.
    const walk = await this.walkRows(parsedRows, evidence, scope.episode, stats);

    this.logger.log(
      `descriptions: ${stats.fetched} fetched, ${stats.cached} cached, ${stats.failed} failed, ${stats.elapsedMs} ms — ${describeWalk(walk)}`,
    );

    const priced = new Map(walk.rows.map((row) => [row.raw.guid, row]));
    const rows = buildReleaseRows({
      series,
      parsedRows,
      priced,
      coverageFiles,
      profile,
      context,
      episode: scope.episode,
    });

    if (rows.length > 0) await this.releases.upsertMany(rows);
  }

  /**
   * Ask every configured indexer once and merge the feeds. An empty list must mean "the feeds
   * answered and had nothing", never "the network died": only a total failure is a `502`.
   */
  private async searchFeeds(
    aliases: readonly string[],
    profile: SeriesScoreProfile,
    scope: RefreshScope,
  ): Promise<RawRelease[]> {
    const outcomes = await this.search.search({
      aliases,
      categories: profile.categories,
      ...(scope.season === undefined ? {} : { season: scope.season }),
      ...(scope.episode === undefined ? {} : { episode: scope.episode }),
    });

    const failed = outcomes.filter((outcome) => outcome.error !== null);
    for (const outcome of failed) {
      this.logger.warn(
        `indexer ${outcome.indexer} failed: ${outcome.error?.message ?? 'unknown error'}`,
      );
    }
    if (outcomes.length > 0 && failed.length === outcomes.length) {
      throw new BadGatewayException({
        error: 'indexers_unavailable',
        indexers: failed.map((outcome) => outcome.indexer),
      });
    }

    return dedupeReleases(outcomes.flatMap((outcome) => outcome.releases));
  }

  /**
   * Level 2 over the preview's candidate pool: the page of the row that could still change the
   * answer is read, its evidence is priced into that row only, and the list is re-ranked until a
   * page changes nothing. Same walk, same evidence rule, same comparator as the rules preview, so
   * the stored numbers are the numbers the screen shows.
   */
  private walkRows(
    candidates: readonly ParsedFeedRow[],
    evidence: SecondLevelEvidence,
    episode: number | undefined,
    stats: DescribedStats,
  ): Promise<Awaited<ReturnType<typeof walkSecondLevel>>> {
    const levelOne = previewCandidates(
      candidates.map((entry) =>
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
      episode ?? null,
    );

    return walkSecondLevel({
      candidates: levelOne,
      rank: rankSecondLevel,
      readPage: (row) => this.readWalkPage(row, stats),
      budget: DESCRIPTION_FETCH_LIMIT,
      evidence,
    });
  }

  /** One walk page through the same service (and LRU) the previews use; `null` is no evidence. */
  private async readWalkPage(
    row: SecondLevelRow<unknown>,
    stats: DescribedStats,
  ): Promise<ReleaseDescription | null> {
    const candidate = { url: row.raw.guid, indexer: row.raw.indexer };
    if (!canReadDescription(candidate)) return null;
    const batch = await this.descriptions.describe([candidate], { maxFetches: 1 });
    stats.fetched += batch.stats.fetched;
    stats.cached += batch.stats.cached;
    stats.failed += batch.stats.failed;
    stats.elapsedMs += batch.stats.elapsedMs;
    return batch.descriptions.get(row.raw.guid) ?? null;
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
    rows: readonly ParsedFeedRow[],
    profile: SeriesScoreProfile,
    context: ReleaseContext,
    stats: DescribedStats,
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
