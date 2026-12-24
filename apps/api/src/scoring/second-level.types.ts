/**
 * Wire shapes of the second-level walk (T17.2, T34.1). Kept apart from the walk itself so
 * `second-level.ts` can stay a small public surface over evidence pricing and the page walk.
 */
import type {
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
  ScoringValueSets,
} from '@ravileal/anideck-indexers';

/** The profile and the season/episode every page is priced with; the same for the whole walk. */
export interface SecondLevelEvidence {
  readonly values: ScoringValueSets;
  readonly profile: SeriesScoreProfile;
  readonly season?: number;
  readonly episode?: number;
  /** The tracked `series.episodes_total`, so the season gate can read continuity (T18.3). */
  readonly episodesTotal?: number;
}

/**
 * One candidate as level 1 left it. `candidate` is the caller's own row (a stored `Release`, a fresh
 * `RawRelease`) and the walk never looks inside it; `id`/`fetchedAt` exist only so the shared
 * comparator can order the rows exactly as the grab does.
 *
 * A dead row (`seeders === 0`) is never walked: `walkSecondLevel` filters the pool, so a torrent
 * nobody seeds cannot spend a page read, win the walk, or come back in its rows (T23.1).
 */
export interface SecondLevelRow<C = unknown> {
  /** Stable identity inside one walk (the release id, or the guid of a row not stored yet). */
  readonly key: string;
  /** The release id; `0` for a row the refresh has not persisted yet. */
  readonly id: number;
  readonly fetchedAt: string;
  readonly candidate: C;
  readonly raw: RawRelease;
  /** The parse the row is currently priced with: title-only, or title + the page's evidence. */
  readonly parsed: ParsedRelease;
  readonly scored: ScoredRelease;
  /** `true` once a page's evidence was priced into this row. */
  readonly evidenced: boolean;
}

/** Why the walk stopped spending requests: every candidate examined, ceiling, or the page cap. */
export type SecondLevelStop = 'exhausted' | 'ceiling' | 'budget';

/**
 * How many pages the fallback sweep may read. The sweep is not part of the walk (T34.1): it exists
 * for the case the walk's ceiling rule deliberately skips — a `multi`-titled row that cannot beat the
 * leader on points yet whose page says PT-BR — and T34.2 calls it when the first choice fails after
 * the download starts.
 */
export const MULTI_SWEEP_PAGE_LIMIT = 5;

/** Why the fallback sweep stopped. `found_ptbr` is the success: the series does have a PT-BR release. */
export type MultiSweepStop = 'found_ptbr' | 'exhausted' | 'budget';

/** What the fallback sweep cost and why it stopped. `null` when it did not run. */
export interface MultiSweep {
  /** The keys whose pages the sweep read, in the order it read them. */
  readonly keys: readonly string[];
  readonly stoppedBy: MultiSweepStop;
}

export interface SecondLevelWalk<C = unknown> {
  /** The rows after the walk, in the caller's ranking order. */
  readonly rows: readonly SecondLevelRow<C>[];
  /** The evidence pages that were read, keyed by page URL. */
  readonly pages: ReadonlyMap<string, ReleaseDescription>;
  /** `readPage` calls spent (a cache hit counts: it is a page the walk consumed). */
  readonly pageReads: number;
  /** The keys the walk examined, in the order it examined them. */
  readonly walked: readonly string[];
  readonly stoppedBy: SecondLevelStop;
}

export interface SecondLevelWalkInput<C = unknown> {
  /** Level-1 scored candidates that could serve the decision (packs included, no pack rule). */
  readonly candidates: readonly SecondLevelRow<C>[];
  /** The comparator the caller ranks with; `rankSecondLevel` is the grab's own. */
  readonly rank: (left: SecondLevelRow<C>, right: SecondLevelRow<C>) => number;
  /** Reads one candidate's page. `null` (or a throw) is *no evidence*, never a penalty. */
  readonly readPage: (row: SecondLevelRow<C>) => Promise<ReleaseDescription | null>;
  /** Pages this call may read. Zero reads nothing and stops with `stoppedBy: 'budget'`. */
  readonly budget: number;
  readonly evidence: SecondLevelEvidence;
}
