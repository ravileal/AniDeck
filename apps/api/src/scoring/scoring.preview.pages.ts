/**
 * Page resolution for the rules preview (T17.2, requirement 5).
 *
 * The preview never fetches on its own: `readPreviewPages` resolves both maps through the injected
 * `ReleaseDescriptionsService`, because a preview must stay a pure function of its arguments like
 * the scorer. Evidence first (the walk), decoration after (the pack rows on screen), from one
 * budget.
 */
import type { ReleaseDescription, SeriesScoreProfile } from '@ravileal/anideck-indexers';
import type { EpisodeRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import type {
  DescriptionBatch,
  DescriptionCandidate,
} from '../releases/release-descriptions.service.js';
import { canReadDescription } from '../releases/release-descriptions.service.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isEpisodicFormat } from '../series/series.format.js';
import { firstEpisodeWithoutFile } from '../series/series.selection.js';
import { describeWalk, rankSecondLevel, walkSecondLevel } from './second-level.js';
import type { SecondLevelStop } from './second-level.js';
import { buildPreview } from './scoring.preview.core.js';
import { evidenceOf, previewCandidates, previewLevelOne } from './scoring.preview.rows.js';
import type { PreviewContext } from './scoring.preview.rows.js';

/** What one preview spent on pages, and how the walk ended (T17.2, requirement 5). */
export interface PreviewPageStats {
  fetched: number;
  cached: number;
  failed: number;
  elapsedMs: number;
}

export interface PreviewPageReading {
  /** Evidence pages, keyed by the release `guid`; the only map that may reach `parseRelease`. */
  readonly pages: ReadonlyMap<string, ReleaseDescription>;
  /** Decoration pages, keyed by the release `guid`; never reaches `parseRelease`. */
  readonly decoration: ReadonlyMap<string, ReleaseDescription>;
  readonly stats: PreviewPageStats;
  readonly walk: { pageReads: number; walked: readonly string[]; stoppedBy: SecondLevelStop };
  /** One line for the log: pages read and how the walk stopped (requirement 5). */
  readonly logLine: string;
}

/** The slice of `ReleaseDescriptionsService` this module needs; injected, so tests read no page. */
export interface PageReader {
  describe(
    candidates: readonly DescriptionCandidate[],
    options?: { maxFetches?: number },
  ): Promise<DescriptionBatch>;
}

export interface PreviewPageInput {
  readonly releases: readonly Release[];
  readonly candidate: SeriesScoreProfile;
  readonly context: PreviewContext;
  readonly service: PageReader;
  /** Hard ceiling on reads for this preview (`PREVIEW_DESCRIPTION_FETCHES`). */
  readonly budget: number;
}

/** The pack rows on screen whose page the walk did not already read. */
const decorationWanted = (
  screen: ReturnType<typeof buildPreview>,
  pages: ReadonlyMap<string, ReleaseDescription>,
  byGuid: ReadonlyMap<string, Release>,
): DescriptionCandidate[] => {
  const wanted: DescriptionCandidate[] = [];
  for (const row of screen.rows) {
    if (!row.isPack || row.url === null) continue;
    if (pages.has(row.url)) continue;
    const release = byGuid.get(row.url);
    if (release === undefined) continue;
    wanted.push({
      url: release.guid,
      indexer: release.indexer as DescriptionCandidate['indexer'],
    });
  }
  return wanted;
};

/**
 * Resolve the pages one preview may need, evidence first and decoration after (T17.2).
 *
 * 1. **The walk** (`walkSecondLevel`) buys the page of the row that can still change the answer,
 *    re-ranks, continues past a silent page while the ceiling allows, and stops at ceiling, budget
 *    or exhausted — so a preview reads only the pages that can still matter, not one per row.
 * 2. **The decoration** is resolved afterwards, only for the pack rows that are actually on screen
 *    and whose page the walk did not already read, with what is left of the same budget. Those pages
 *    are handed to `packFileForEpisode` and to nothing else.
 *
 * A failed page is neutral in both halves: the row keeps the title-only parse.
 */
export const readPreviewPages = async (input: PreviewPageInput): Promise<PreviewPageReading> => {
  const evidence = evidenceOf(input.candidate, input.context);
  const episode = input.context.episode ?? null;
  const levelOne = previewLevelOne(input.releases, input.candidate, input.context);

  // The pool the download could take (T18.6): one filter shared with the refresh and the reprice.
  const candidates = previewCandidates(levelOne, episode);

  const stats: PreviewPageStats = { fetched: 0, cached: 0, failed: 0, elapsedMs: 0 };
  const addStats = (batch: DescriptionBatch): void => {
    stats.fetched += batch.stats.fetched;
    stats.cached += batch.stats.cached;
    stats.failed += batch.stats.failed;
    stats.elapsedMs += batch.stats.elapsedMs;
  };

  const walk = await walkSecondLevel({
    candidates,
    rank: rankSecondLevel,
    // One candidate per call: the walk owns the order, the service owns the cache and the request.
    readPage: async (row) => {
      const candidate = { url: row.raw.guid, indexer: row.raw.indexer };
      if (!canReadDescription(candidate)) return null;
      const batch = await input.service.describe([candidate], { maxFetches: 1 });
      addStats(batch);
      return batch.descriptions.get(row.raw.guid) ?? null;
    },
    budget: input.budget,
    evidence,
  });

  const remaining = Math.max(0, Math.trunc(input.budget) - walk.pageReads);
  const byGuid = new Map(input.releases.map((release) => [release.guid, release]));
  // The rows on screen, built from the evidence alone: a file name never moves a row, so the order
  // (and therefore which rows are on screen) is already final here.
  const wanted =
    remaining > 0 && episode !== null
      ? decorationWanted(
          buildPreview(input.releases, input.candidate, input.context, walk.pages),
          walk.pages,
          byGuid,
        )
      : [];

  const decoration = new Map<string, ReleaseDescription>();
  if (wanted.length > 0) {
    const batch = await input.service.describe(wanted, { maxFetches: remaining });
    addStats(batch);
    for (const [url, page] of batch.descriptions) decoration.set(url, page);
  }

  return {
    pages: walk.pages,
    decoration,
    stats,
    walk,
    logLine: `descriptions: ${stats.fetched} fetched, ${stats.cached} cached, ${stats.failed} failed, ${describeWalk(walk)}`,
  };
};

/** What resolving the previewed episode needs: the series, the stored rows and the episode rows. */
export interface PreviewEpisodeInput {
  series: Series;
  /** The episode the client asked about; `undefined` means "the next one without a file". */
  requestedEpisode: number | undefined;
  releases: readonly Release[];
  episodes: EpisodeRepository;
}

/**
 * The episode the ranking answers (T15.2): the one the caller named, otherwise the episode the
 * automatic download would act on next — the lowest without a file on the same complete list the
 * download walks (`buildEpisodeList`), falling back to 1 when the season is complete.
 *
 * `null` for a format that carries no episodes (`MOVIE`, `MUSIC`, unclassified): there is no
 * episode to choose, and inventing one would preview a decision the download never takes — a film
 * is grabbed as a single release, so the caller ranks it by score/seeders.
 */
export const resolvePreviewEpisode = async (input: PreviewEpisodeInput): Promise<number | null> => {
  const { series, requestedEpisode, releases, episodes } = input;
  if (!isEpisodicFormat(series.format)) return null;
  if (requestedEpisode !== undefined) return requestedEpisode;

  const rows = await episodes.listBySeries(series.id);
  const list = buildEpisodeList(rows, releases, series.episodesTotal, {
    seriesId: series.id,
    monitored: series.monitored,
    season: series.seasonIndex,
  });
  return firstEpisodeWithoutFile(list) ?? 1;
};
