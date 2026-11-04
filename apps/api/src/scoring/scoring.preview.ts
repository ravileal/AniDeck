import { withFileCoverage } from '@ravileal/anime-tracker-indexers';
import type {
  IndexerId,
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { EpisodeRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import type {
  DescriptionBatch,
  DescriptionCandidate,
} from '../releases/release-descriptions.service.js';
import { canReadDescription } from '../releases/release-descriptions.service.js';
import { buildEpisodeList } from '../series/series.episodes.js';
import { isEpisodicFormat } from '../series/series.format.js';
import type { ScoringPreviewDto, ScoringPreviewRow } from '../series/series.scoring.dto.js';
import {
  compareReleases,
  firstEpisodeWithoutFile,
  isPackRelease,
  providesEpisode,
  rankReleasesForEpisode,
} from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import {
  applyPageEvidence,
  describeWalk,
  levelOneRow,
  rankSecondLevel,
  selectableOfRow,
  walkSecondLevel,
} from './second-level.js';
import type { SecondLevelEvidence, SecondLevelRow, SecondLevelStop } from './second-level.js';

/**
 * The 20-row rules preview shared by both preview routes (tasks T11.2, T14.2, T15.2, T17.2).
 *
 * The stored `releases.parsed` JSON is not trusted as the parse: a profile edit can change the
 * value patterns, so every row is re-parsed with the candidate's `values` before it is scored. That
 * is exactly what the next `refresh=true` would persist, so the preview and the feed agree. Nothing
 * here writes, and the candidate is never stored.
 *
 * Two maps, two roles, never one map (T17.2, requirement 3):
 *
 * - `pages` is **evidence**: a page the second-level walk read because it could change the answer.
 *   It reaches `parseRelease`, and from there the score and the order.
 * - `decoration` is a page read only so a pack row can name the file it would fetch
 *   (`packFileForEpisode`). It never reaches `parseRelease`, so a file name can never move a
 *   subtitle class or a verdict.
 *
 * The preview never fetches on its own: `readPreviewPages` resolves both maps through the injected
 * `ReleaseDescriptionsService`, because a preview must stay a pure function of its arguments like the
 * scorer.
 */

/** Cap on the rows the screen shows; `approvedCount` still counts the whole approved pool. */
const MAX_PREVIEW_ROWS = 20;

/** The scorer context (`season`/`episode`) of a preview. `episode: null` means "no episode". */
export interface PreviewContext {
  season?: number;
  episode?: number | null;
  /** The tracked `series.episodes_total`, so the gate can read continuity (T18.3). */
  episodesTotal?: number;
}

interface ReleaseParsedShape {
  readonly trusted?: unknown;
}

/** One stored row re-parsed and re-scored with the candidate profile. */
interface RescoredRow {
  release: Release;
  parsed: ParsedRelease;
  scored: ScoredRelease;
}

/** Rebuild the `RawRelease` the scorer needs from a stored row (the trusted flag included). */
export const rawReleaseFromRow = (release: Release): RawRelease => {
  const parsed = release.parsed as ReleaseParsedShape;
  return {
    indexer: release.indexer as IndexerId,
    title: release.title,
    guid: release.guid,
    link: '',
    torrentUrl: null,
    infoHash: release.infoHash,
    size: release.size,
    seeders: release.seeders,
    leechers: null,
    category: release.category,
    trusted: parsed.trusted === true,
    publishedAt: release.publishedAt === null ? null : new Date(release.publishedAt),
    raw: {},
  };
};

/** The profile and the season/episode every page of this preview is priced with. */
export const evidenceOf = (
  candidate: SeriesScoreProfile,
  context: PreviewContext,
): SecondLevelEvidence => ({
  values: candidate.values,
  profile: candidate,
  ...(context.season === undefined ? {} : { season: context.season }),
  ...(context.episode === undefined || context.episode === null
    ? {}
    : { episode: context.episode }),
  ...(context.episodesTotal === undefined ? {} : { episodesTotal: context.episodesTotal }),
});

/**
 * The facts the one selection rule reads, built from a re-parsed row: `series.selection.ts` is the
 * grab's comparator, so the preview hands it the same shape the download does.
 */
const selectableOf = (release: Release, parsed: ParsedRelease): SelectableRelease => ({
  id: release.id,
  verdict: release.verdict,
  score: release.score,
  seeders: release.seeders,
  fetchedAt: release.fetchedAt,
  parsed,
});

/**
 * Level 1 of every stored row: the title-only parse and the score it earns, which is what the row
 * is ranked by before a single page is read. Free — no request, no clock.
 */
export const previewLevelOne = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext,
): SecondLevelRow<Release>[] => {
  const evidence = evidenceOf(candidate, context);
  return releases.map((release) =>
    levelOneRow({
      key: String(release.id),
      id: release.id,
      fetchedAt: release.fetchedAt,
      candidate: release,
      raw: rawReleaseFromRow(release),
      evidence,
    }),
  );
};

/**
 * The candidates the walk may spend a page on: not rejected (a gate never reads a page) and
 * covering the episode. `unsure` rows are candidates — their page is exactly what may promote
 * them.
 *
 * Exported because the refresh and the reprice pass must walk the same pool the preview walks
 * (T18.6): one predicate, `parsedProvidesEpisode`, and one filter, so the three paths cannot rank
 * different rows and store/rank different prices.
 */
export const previewCandidates = <C>(
  levelOne: readonly SecondLevelRow<C>[],
  episode: number | null,
): SecondLevelRow<C>[] =>
  levelOne.filter(
    (row) =>
      row.scored.verdict !== 'rejected' &&
      (episode === null || providesEpisode(selectableOfRow(row), episode)),
  );

/**
 * Level 2 of `releases` with the pages the walk already read: the rows that were examined are
 * re-priced with their page, every other row keeps the title-only price it was ranked with.
 */
const rescore = (
  levelOne: readonly SecondLevelRow<Release>[],
  evidence: SecondLevelEvidence,
  pages: ReadonlyMap<string, ReleaseDescription>,
): RescoredRow[] =>
  levelOne.map((row) => {
    const page = pages.get(row.raw.guid);
    const priced = page === undefined ? row : applyPageEvidence(row, page, evidence);
    return { release: row.candidate, parsed: priced.parsed, scored: priced.scored };
  });

/** The release page the row opens; the stored `guid` and nothing else (never invented). */
export const releaseUrl = (release: Release): string | null => {
  const url = release.guid.trim();
  return url === '' ? null : url;
};

/**
 * `true` when `name` (one file inside the torrent) names `episode`: `S01E03`, `E03` or ` - 03 `.
 *
 * Only markers, never a bare `03`: a pack's page lists `03` inside `1080p` or a CRC too often, and
 * the contract is explicit that a wrong file is worse than no file.
 */
export const fileNamesEpisode = (
  name: string,
  episode: number,
  season?: number | null,
): boolean => {
  const seasonEpisode = new RegExp(`\\bS(\\d+)E0*${episode}(?![0-9])`, 'i').exec(name);
  if (seasonEpisode !== null) {
    if (season === undefined || season === null) return true;
    return Number(seasonEpisode[1]) === season;
  }
  if (new RegExp(`(^|[^A-Za-z0-9])E0*${episode}(?![0-9])`, 'i').test(name)) return true;
  return new RegExp(`\\s-\\s0*${episode}(?![0-9])`).test(name);
};

/**
 * The file a pack would fetch for `episode`, read from the release page's file list (T14.1).
 *
 * `null` for a page nobody read, for no match, and for two different files that both name the
 * episode: the preview names a file only when the page names exactly one.
 */
export const packFileForEpisode = (
  page: ReleaseDescription | null | undefined,
  episode: number,
  season?: number | null,
): string | null => {
  if (page === null || page === undefined) return null;
  const matches = [
    ...new Set(page.files.filter((name) => fileNamesEpisode(name, episode, season))),
  ];
  return matches.length === 1 ? (matches[0] ?? null) : null;
};

/**
 * The size in bytes of `file` as the release page states it (T22.2), or `null` when the page was
 * not read, names no such file or lists it without a readable size.
 */
export const packFileSizeFor = (
  page: ReleaseDescription | null | undefined,
  file: string | null | undefined,
): number | null => {
  if (page === null || page === undefined || file === null || file === undefined) return null;
  const size = page.fileSizes?.[file];
  return typeof size === 'number' && Number.isFinite(size) ? size : null;
};

/** One row of the payload: the approved release, its page and — for a pack — the file it fetches. */
const toRow = (
  entry: RescoredRow,
  selectable: SelectableRelease,
  episode: number | null,
  season: number | undefined,
  pages: ReadonlyMap<string, ReleaseDescription>,
  decoration: ReadonlyMap<string, ReleaseDescription>,
): ScoringPreviewRow => {
  const isPack = isPackRelease(selectable);
  return {
    id: entry.release.id,
    title: entry.release.title,
    score: selectable.score,
    seeders: entry.release.seeders,
    url: releaseUrl(entry.release),
    isPack,
    // The file is decoration, never evidence. An evidence page is reused here because it is the
    // very same page — asking twice for bytes already in hand would be the cost T17.2 removes.
    file:
      isPack && episode !== null
        ? packFileForEpisode(
            decoration.get(entry.release.guid) ?? pages.get(entry.release.guid),
            episode,
            season,
          )
        : null,
    reasons: entry.scored.reasons,
  };
};

/**
 * Re-score every stored release with `candidate` and answer the one ranking the download uses
 * (T15.2).
 *
 * This deliberately supersedes T14.2 requirements 2 and 5: the 20-row table is no longer the
 * context-free list with a separate per-episode block bolted on. There is **one** order here — the
 * comparator `download-all`, the add-time download and the airing scan call
 * (`rankReleasesForEpisode`) — so `rows[0]` *is* the release the grab takes for `episode`. A pack
 * is a candidate like any other in that order: it is not pushed behind the episode-specific rows
 * (T16.0 removed the pack rule), and it still names the file it would fetch. Do not restore a
 * context-free table or a second ranking beside this one.
 *
 * `pages` is the evidence the walk read; `decoration` only names files. `episode: null` (a film)
 * ranks by score/seeders through the same `compareReleases`, which is what the movie grab does.
 */
export const buildPreview = (
  releases: readonly Release[],
  candidate: SeriesScoreProfile,
  context: PreviewContext = {},
  pages: ReadonlyMap<string, ReleaseDescription> = new Map(),
  decoration: ReadonlyMap<string, ReleaseDescription> = new Map(),
): ScoringPreviewDto => {
  const evidence = evidenceOf(candidate, context);
  const rescored = rescore(previewLevelOne(releases, candidate, context), evidence, pages);
  // A page's file list narrows what a pack covers (T18.2), but it is coverage, never a price: the
  // parsed that was scored stays untouched and the row keeps the number the title earned. The
  // decoration page counts too — it is the same page `packFileForEpisode` already names a file from.
  const covered = rescored.map((entry) => {
    const page = decoration.get(entry.release.guid) ?? pages.get(entry.release.guid);
    if (page === undefined) return entry;
    const parsed = withFileCoverage(entry.parsed, page.files);
    return parsed === entry.parsed ? entry : { ...entry, parsed };
  });
  const episode = context.episode ?? null;

  const approved = covered.filter((entry) => entry.scored.verdict === 'accepted');
  const selectable: SelectableRelease[] = approved.map((entry) => ({
    ...selectableOf(entry.release, entry.parsed),
    // The candidate's numbers, not the stored ones: this is the profile being previewed.
    verdict: entry.scored.verdict,
    score: entry.scored.score,
  }));
  const ranked =
    episode === null
      ? [...selectable].sort(compareReleases)
      : rankReleasesForEpisode(selectable, episode);

  const byId = new Map(covered.map((entry) => [entry.release.id, entry]));
  const rows: ScoringPreviewRow[] = [];
  for (const entry of ranked.slice(0, MAX_PREVIEW_ROWS)) {
    const row = byId.get(entry.id);
    if (row === undefined) continue;
    rows.push(toRow(row, entry, episode, context.season, pages, decoration));
  }

  return {
    releaseCount: releases.length,
    approvedCount: ranked.length,
    episode,
    rows,
    describedRows: releases.filter((release) => pages.has(release.guid)).length,
    // The page budget is measured by the caller that owns the fetcher (ScoringService); a preview
    // built from pages it already had reports zero network work.
    descriptionFetches: 0,
    descriptionCacheHits: 0,
    descriptionFailures: 0,
    descriptionElapsedMs: 0,
  };
};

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

/**
 * Resolve the pages one preview may need, evidence first and decoration after (T17.2).
 *
 * 1. **The walk** (`walkSecondLevel`) buys the page of the row that can still change the answer,
 *    re-ranks, and stops as soon as a page changed nothing — so a preview typically reads one or two
 *    pages instead of one per undecided row.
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
  const wanted: DescriptionCandidate[] = [];
  if (remaining > 0 && episode !== null) {
    // The rows on screen, built from the evidence alone: a file name never moves a row, so the
    // order (and therefore which rows are on screen) is already final here.
    const screen = buildPreview(input.releases, input.candidate, input.context, walk.pages);
    for (const row of screen.rows) {
      if (!row.isPack || row.url === null) continue;
      if (walk.pages.has(row.url)) continue;
      const release = byGuid.get(row.url);
      if (release === undefined) continue;
      wanted.push({
        url: release.guid,
        indexer: release.indexer as DescriptionCandidate['indexer'],
      });
    }
  }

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
