/**
 * Level-1 rows of the rules preview (T15.2, T17.2): the stored release rebuilt as a scorer input,
 * re-parsed and re-scored with the candidate profile.
 *
 * Nothing here writes, and the candidate is never stored. The preview never fetches on its own: the
 * pages it is given are the evidence the walk already read.
 */
import type {
  IndexerId,
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Release } from '../db/types.js';
import { providesEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import { applyPageEvidence, levelOneRow, selectableOfRow } from './second-level.js';
import type { SecondLevelEvidence, SecondLevelRow } from './second-level.js';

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
export interface RescoredRow {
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
export const selectableOf = (release: Release, parsed: ParsedRelease): SelectableRelease => ({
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
export const rescore = (
  levelOne: readonly SecondLevelRow<Release>[],
  evidence: SecondLevelEvidence,
  pages: ReadonlyMap<string, ReleaseDescription>,
): RescoredRow[] =>
  levelOne.map((row) => {
    const page = pages.get(row.raw.guid);
    const priced = page === undefined ? row : applyPageEvidence(row, page, evidence);
    return { release: row.candidate, parsed: priced.parsed, scored: priced.scored };
  });
