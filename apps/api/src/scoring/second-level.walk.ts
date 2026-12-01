/**
 * The second level of the two-level rules (T17.2, T34.1): the walk that spends a page read only
 * where it can still change the answer.
 *
 * Why a walk and not a batch: a page read is the only request the scoring path pays, and reading
 * every candidate's page answers a question nobody asked. Level 1 already priced every row from the
 * title for free; level 2 asks "can the page of the row that is currently winning, or of a row that
 * could still pass it, change the ranking?" and buys exactly those pages. One function, injected
 * reader, so a test never touches the network and the refresh and both previews cannot drift apart.
 */
import { attributeSetById, attributeSource, weightFor } from '@ravileal/anime-tracker-indexers';
import type { ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import { isDeadRelease } from '../series/series.selection.js';
import { applyPageEvidence, selectableOfRow } from './second-level.evidence.js';
import { MULTI_SWEEP_PAGE_LIMIT } from './second-level.types.js';
import type {
  MultiSweep,
  MultiSweepStop,
  SecondLevelEvidence,
  SecondLevelRow,
  SecondLevelStop,
  SecondLevelWalk,
  SecondLevelWalkInput,
} from './second-level.types.js';

/** One page read; a throw is *no evidence*, never a penalty. */
const readPageOrNull = async <C>(
  readPage: (row: SecondLevelRow<C>) => Promise<ReleaseDescription | null>,
  row: SecondLevelRow<C>,
): Promise<ReleaseDescription | null> => {
  try {
    return await readPage(row);
  } catch {
    return null;
  }
};

/** The next candidate the walk has not examined yet. */
const nextUnexamined = <C>(
  order: readonly SecondLevelRow<C>[],
  examined: ReadonlySet<string>,
): SecondLevelRow<C> | undefined => order.find((row) => !examined.has(row.key));

/** The top approved row — the one the download would take. */
const leaderOf = <C>(order: readonly SecondLevelRow<C>[]): SecondLevelRow<C> | undefined =>
  order.find((row) => row.scored.verdict === 'accepted') ?? order[0];

/**
 * The most a page can add to this row, never a guess: the distance to the best subtitle class the
 * profile has, plus the distance to the best value of every `description`-only criterion the profile
 * carries. A row that can gain nothing from its page cannot overtake anybody, so its request is not
 * spent (`stoppedBy: 'ceiling'`).
 */
export const maxPossibleGain = (
  row: SecondLevelRow<unknown>,
  evidence: SecondLevelEvidence,
): number => {
  const subsSet = attributeSetById(evidence.values, 'subs');
  const bestSubs =
    subsSet === undefined
      ? 0
      : Math.max(
          0,
          ...subsSet.values.map((value) => weightFor(evidence.profile, 'subs', value.id)),
        );
  let gain = Math.max(0, bestSubs - weightFor(evidence.profile, 'subs', row.parsed.subs));

  for (const set of evidence.values.sets) {
    if (set.id === 'subs' || attributeSource(set) !== 'description') continue;
    const best = Math.max(
      0,
      ...set.values.map((value) => weightFor(evidence.profile, set.id, value.id)),
    );
    const current = row.parsed.attributes?.[set.id] ?? null;
    const now = current === null ? 0 : weightFor(evidence.profile, set.id, current);
    gain += Math.max(0, best - now);
  }

  return gain;
};

/** The ceiling rule: an accepted leader cannot be reached even with the best page. */
const ceilingBlocks = <C>(
  leader: SecondLevelRow<C> | undefined,
  next: SecondLevelRow<C>,
  evidence: SecondLevelEvidence,
): boolean =>
  leader !== undefined &&
  leader.scored.verdict === 'accepted' &&
  next.scored.score + maxPossibleGain(next, evidence) <= leader.scored.score;

/**
 * Walk the candidates: rank, buy the page of the row that could still change the answer, apply the
 * evidence to that row only, re-rank the whole list, and continue while the price moved.
 *
 * The leader is the top **approved** row — the one the download would take. A row that is `unsure`
 * is still a candidate (its page can promote it), a rejected row is not (its gate never reads the
 * page), so the caller hands over what it believes is grabbable and the walk orders it.
 *
 * Evidence is bought for the first place only (T34.1): the walk stops as soon as the row that leads
 * the points cannot be reached, and the sweep over `multi`-titled rows is not part of it; that pass
 * lives on as `sweepMultiPages` for the fallback of T34.2.
 *
 * Stops (`stoppedBy`): `unchanged` — the analyzed row's price did not move, so nothing below it can
 * be trusted to matter and the walk stops; `ceiling` — the next row cannot reach the leader even
 * with the best page it could possibly get, so the request is not spent; `budget` — the cap was
 * reached; `exhausted` — every candidate was examined. A page that fails is neutral: the row keeps
 * its level-1 price, the walk does not go back to it, and it never counts as "nothing changed".
 */
export const walkSecondLevel = async <C = unknown>(
  input: SecondLevelWalkInput<C>,
): Promise<SecondLevelWalk<C>> => {
  const { rank, readPage, evidence } = input;
  const budget = Number.isFinite(input.budget) ? Math.max(0, Math.trunc(input.budget)) : 0;

  // A dead row is not a candidate at all (T23.1): its page is never bought, and it can never be the
  // leader whose page the walk reads. Excluded at the pool so every caller of the walk inherits it.
  let rows = input.candidates.filter((row) => !isDeadRelease(selectableOfRow(row))).sort(rank);
  const pages = new Map<string, ReleaseDescription>();
  const examined = new Set<string>();
  const walked: string[] = [];
  let pageReads = 0;
  let stoppedBy: SecondLevelStop = 'exhausted';

  for (;;) {
    const order = [...rows].sort(rank);
    const next = nextUnexamined(order, examined);
    if (next === undefined) {
      stoppedBy = 'exhausted';
      break;
    }
    if (pageReads >= budget) {
      stoppedBy = 'budget';
      break;
    }
    if (ceilingBlocks(leaderOf(order), next, evidence)) {
      stoppedBy = 'ceiling';
      break;
    }

    examined.add(next.key);
    walked.push(next.key);

    const page = await readPageOrNull(readPage, next);
    pageReads += 1;
    // No evidence: the row keeps its level-1 price and the walk moves on to the next candidate.
    if (page === null) continue;

    pages.set(next.raw.guid, page);
    const updated = applyPageEvidence(next, page, evidence);
    rows = rows.map((row) => (row.key === next.key ? updated : row));
    if (updated.scored.score === next.scored.score) {
      stoppedBy = 'unchanged';
      break;
    }
  }

  return {
    rows: [...rows].sort(rank),
    pages,
    pageReads,
    walked,
    stoppedBy,
  };
};

/** A PT-BR row that is not rejected is the answer the sweep is looking for. */
const hasPtbr = <C>(rows: readonly SecondLevelRow<C>[]): boolean =>
  rows.some((row) => row.parsed.subs === 'ptbr' && row.scored.verdict !== 'rejected');

/** The highest-ranked `multi`-titled row the sweep has not examined yet. */
const nextPendingMulti = <C>(
  rows: readonly SecondLevelRow<C>[],
  rank: (left: SecondLevelRow<C>, right: SecondLevelRow<C>) => number,
  examined: ReadonlySet<string>,
): SecondLevelRow<C> | undefined =>
  [...rows]
    .sort(rank)
    .find(
      (row) =>
        row.parsed.subs === 'multi' && row.scored.verdict !== 'rejected' && !examined.has(row.key),
    );

/**
 * The fallback sweep: when the ranking ends without a single PT-BR row, the `multi`-titled torrents
 * the walk's ceiling rule refused to buy are the last place a PT-BR track can be hiding — a
 * `[Multi-Sub]` title only declares "two or more tracks", and its page is what names Portuguese.
 * Pages are read in ranking order, and the sweep stops on the first promotion: the question it
 * answers is "does this series have a PT-BR release at all", not "which of them is best".
 *
 * Its own budget, separate from any walk (T34.1): the exported function is the pass T34.2 runs when
 * the first choice fails after the download starts.
 *
 * It inherits the walk's stop rules where they still make sense: a row already examined keeps its
 * price (its page was read and said no PT-BR), a rejected row is never read, and a page that fails is
 * no evidence and does not count as a promotion.
 */
export const sweepMultiPages = async <C>(input: {
  rows: readonly SecondLevelRow<C>[];
  examined: Set<string>;
  walked: string[];
  pages: Map<string, ReleaseDescription>;
  rank: (left: SecondLevelRow<C>, right: SecondLevelRow<C>) => number;
  readPage: (row: SecondLevelRow<C>) => Promise<ReleaseDescription | null>;
  evidence: SecondLevelEvidence;
  /** Pages the sweep may read; defaults to `MULTI_SWEEP_PAGE_LIMIT`. */
  budget?: number;
}): Promise<{
  rows: SecondLevelRow<C>[];
  reads: number;
  report: MultiSweep | null;
}> => {
  const { examined, walked, pages, rank, readPage, evidence } = input;
  const budget = Number.isFinite(input.budget)
    ? Math.max(0, Math.trunc(input.budget as number))
    : MULTI_SWEEP_PAGE_LIMIT;
  let rows = [...input.rows];

  // A rejected PT-BR row is not a Portuguese release this series can grab: its gate (usually
  // `title_mismatch`) is exactly why it was never a candidate, so it cannot be the answer the sweep
  // is looking for.
  if (budget <= 0 || hasPtbr(rows) || nextPendingMulti(rows, rank, examined) === undefined) {
    return { rows, reads: 0, report: null };
  }

  const keys: string[] = [];
  let reads = 0;
  let stoppedBy: MultiSweepStop = 'exhausted';

  for (;;) {
    const next = nextPendingMulti(rows, rank, examined);
    if (next === undefined) {
      stoppedBy = 'exhausted';
      break;
    }
    if (reads >= budget) {
      stoppedBy = 'budget';
      break;
    }

    examined.add(next.key);
    walked.push(next.key);
    keys.push(next.key);

    const page = await readPageOrNull(readPage, next);
    reads += 1;
    if (page === null) continue;

    pages.set(next.raw.guid, page);
    const updated = applyPageEvidence(next, page, evidence);
    rows = rows.map((row) => (row.key === next.key ? updated : row));
    if (updated.parsed.subs === 'ptbr') {
      stoppedBy = 'found_ptbr';
      break;
    }
  }

  return { rows, reads, report: { keys, stoppedBy } };
};

/**
 * How a walk's cost reads in one log line (`T17.2`, requirement 5). The sweep is not part of a walk
 * (T34.1), so the line names only the pages read, the rows walked and the reason it stopped.
 */
export const describeWalk = (walk: {
  pageReads: number;
  walked: readonly string[];
  stoppedBy: SecondLevelStop;
}): string =>
  `${walk.pageReads} page(s) read, ${walk.walked.length} walked, stopped by ${walk.stoppedBy}`;
