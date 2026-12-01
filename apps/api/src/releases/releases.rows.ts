import { scoreWithContext, withFileCoverage } from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  RawRelease,
  ReleaseContext,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { NewRelease, ParsedReleaseData, Series } from '../db/types.js';
import type { SecondLevelRow } from '../scoring/second-level.js';
import { keepForEpisode } from './releases.query.js';

/**
 * The stored rows one refresh writes (T9.1, T18.2, T19.1): the decision half of the pipeline,
 * separated from the walking half so it can be proved without a search port or a page reader.
 *
 * The rules, in order:
 *
 * 1. a row keeps the price the walk gave it; one the walk never read is scored from its title;
 * 2. the pack's file list travels into `parsed` as coverage, but is **never** scored — the list
 *    states what the pack covers, not what it is worth;
 * 3. a row whose title names no alias is not stored (`title_mismatch`): identity is a gate, not a
 *    preference. Preference rejections are stored with their verdict and reasons so the screen can
 *    explain and override them;
 * 4. a row that does not cover the requested episode is skipped, exactly like the read filter.
 */

/** One feed row after the title-only parse. */
export interface ParsedFeedRow {
  readonly raw: RawRelease;
  readonly parsed: ParsedRelease;
}

export interface ReleaseRowInput {
  readonly series: Series;
  readonly parsedRows: readonly ParsedFeedRow[];
  /** The walk's rows, keyed by guid; a row the walk never priced keeps its title-only parse. */
  readonly priced: ReadonlyMap<string, SecondLevelRow<unknown>>;
  /** Pack file lists read for coverage (T18.2), keyed by guid. */
  readonly coverageFiles: ReadonlyMap<string, readonly string[]>;
  /** The profile the refresh scores with, so a row keeps the price the walk gave it. */
  readonly profile: SeriesScoreProfile;
  /** Season/episode/total the refresh is priced with. */
  readonly context: ReleaseContext;
  readonly episode: number | undefined;
}

/** The `NewRelease` one feed row becomes, or `null` when a rule keeps it out of the database. */
const toNewRelease = (
  entry: ParsedFeedRow,
  input: ReleaseRowInput,
  after: SecondLevelRow<unknown> | undefined,
): NewRelease | null => {
  const { raw } = entry;
  const { series } = input;
  // The same value sets the scorer reads, so a custom resolution added on the screen parses.
  const base = after?.parsed ?? entry.parsed;
  const files = input.coverageFiles.get(raw.guid);
  const parsed = files === undefined ? base : withFileCoverage(base, files);
  if (!keepForEpisode(parsed, input.episode)) return null;

  // Scored from `base`, never from coverage: a row keeps the score/verdict/reasons it earned.
  const scored = after?.scored ?? scoreWithContext(base, raw, input.profile, input.context);
  // Identity is a gate, not a preference (T19.1): a release whose title names no alias does not
  // belong to this series, so it is not stored — there is nothing for the screen to explain.
  if (scored.rejectedReason === 'title_mismatch') return null;

  return {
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
  };
};

/** Build the persistable rows for one refresh, in feed order. */
export const buildReleaseRows = (input: ReleaseRowInput): NewRelease[] => {
  const rows: NewRelease[] = [];
  for (const entry of input.parsedRows) {
    const row = toNewRelease(entry, input, input.priced.get(entry.raw.guid));
    if (row !== null) rows.push(row);
  }
  return rows;
};
