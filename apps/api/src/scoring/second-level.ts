import {
  attributeSetById,
  attributeSource,
  descriptionSubtitleVerdict,
  halveWeightFor,
  parseRelease,
  scoreWithContext,
  weightFor,
} from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
  ScoringValueSets,
} from '@ravileal/anime-tracker-indexers';
import { compareReleases, isDeadRelease } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';

/**
 * The second level of the two-level rules (T17.2): the walk that spends a page read only where it
 * can still change the answer, and the price a page's evidence has on one row.
 *
 * Why a walk and not a batch: a page read is the only request the scoring path pays, and reading
 * every candidate's page answers a question nobody asked. Level 1 already priced every row from the
 * title for free; level 2 asks "can the page of the row that is currently winning, or of a row that
 * could still pass it, change the ranking?" and buys exactly those pages. One function, injected
 * reader, so a test never touches the network and the refresh and both previews cannot drift apart.
 *
 * Two rules are deliberately separate and must stay that way (requirement 3 of the spec):
 *
 * - **evidence** is a page the walk read. It feeds `parseRelease`, and from there the score.
 * - **decoration** is a page read only so a pack row can name the file it would fetch
 *   (`packFileForEpisode` in `scoring.preview.ts`). It never reaches `parseRelease`: a page fetched
 *   to name a file must not move a subtitle class or a verdict.
 */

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

/** Why the walk stopped spending requests. */
export type SecondLevelStop = 'exhausted' | 'unchanged' | 'ceiling' | 'budget';

/**
 * How many pages the fallback sweep may read. It is **additional** to the walk's own budget, because
 * the sweep exists for the case the walk's ceiling rule deliberately skips: a `multi`-titled row that
 * cannot beat the leader on points yet whose page says PT-BR, which reclassifies it as `ptbr`.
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
  /** The fallback sweep over `multi`-titled rows, when the ranking held no PT-BR row. */
  readonly multiSweep: MultiSweep | null;
}

/**
 * A row as the grab's comparator sees it (`series.selection.ts` owns that rule). The seeder count is
 * passed verbatim: `null` is unknown, and flattening it to `0` would make a TokyoTosho row dead
 * (T23.1).
 */
export const selectableOfRow = (row: SecondLevelRow<unknown>): SelectableRelease => ({
  id: row.id,
  verdict: row.scored.verdict,
  score: row.scored.score,
  seeders: row.raw.seeders,
  fetchedAt: row.fetchedAt,
  parsed: row.parsed,
});

/**
 * The comparator the walk must rank with: `compareReleases`, the same one
 * `rankReleasesForEpisode` applies, so the walk's leader is the release the grab would take.
 */
export const rankSecondLevel = (
  left: SecondLevelRow<unknown>,
  right: SecondLevelRow<unknown>,
): number => compareReleases(selectableOfRow(left), selectableOfRow(right));

/** Level 1: the title-only parse and score of one candidate. Free — no page, no request. */
export const levelOneRow = <C>(input: {
  key: string;
  id: number;
  fetchedAt: string;
  candidate: C;
  raw: RawRelease;
  evidence: SecondLevelEvidence;
}): SecondLevelRow<C> => {
  const parsed = parseRelease(input.raw.title, input.evidence.values, input.raw.category);
  return {
    key: input.key,
    id: input.id,
    fetchedAt: input.fetchedAt,
    candidate: input.candidate,
    raw: input.raw,
    parsed,
    scored: scoreWithContext(parsed, input.raw, input.evidence.profile, contextOf(input.evidence)),
    evidenced: false,
  };
};

const contextOf = (
  evidence: SecondLevelEvidence,
): { season?: number; episode?: number; episodesTotal?: number } => ({
  ...(evidence.season === undefined ? {} : { season: evidence.season }),
  ...(evidence.episode === undefined ? {} : { episode: evidence.episode }),
  ...(evidence.episodesTotal === undefined ? {} : { episodesTotal: evidence.episodesTotal }),
});

/** The `subs` value id a profile treats as "the title says nothing". */
const fallbackSubsId = (values: ScoringValueSets): string => {
  const set = attributeSetById(values, 'subs');
  const fallback = set?.values[set.values.length - 1];
  return set === undefined || fallback === undefined ? 'unknown' : fallback.id;
};

/** The same parse, priced at another subtitle class, without touching the title's other evidence. */
const atSubtitleClass = (parsed: ParsedRelease, subs: string): ParsedRelease => ({
  ...parsed,
  subs,
  attributes: { ...(parsed.attributes ?? {}), subs },
});

/**
 * A score re-derived from one price change. The verdict follows the scorer's own rule (above zero),
 * except where a gate already decided it: the page may settle a language, it may never lift
 * `episode_missing` or a rejection (T17.2, requirement 2).
 */
const repriced = (scored: ScoredRelease, score: number): ScoredRelease => {
  const scoreDriven = scored.verdict === 'accepted' || scored.rejectedReason === null;
  return {
    ...scored,
    score,
    verdict: scoreDriven ? (score > 0 ? 'accepted' : 'unsure') : scored.verdict,
  };
};

/**
 * Price one page's evidence into one row — the whole of requirement 2 of T17.2, in one place so the
 * walk and the preview cannot apply two different versions of it.
 *
 * The page is read through the parser (`parseRelease` with the description), which already settles
 * `unknown` and prices every `description` criterion, and then the two `multi` rules are applied
 * here because they are per-row prices, not profile values:
 *
 * | level-1 class | page says             | row afterwards                          |
 * |---------------|----------------------|-----------------------------------------|
 * | `multi`       | PT-BR track          | `ptbr`, at the full ptbr weight         |
 * | `multi`       | anything else        | `multi`, at **half** the multi weight, reason `page_no_ptbr:multi_half` |
 * | `unknown`     | PT-BR / 2+ / one     | the class the page named               |
 * | `ptbr`/`eng`/`raw` | anything        | unchanged (a page can still name files) |
 *
 * Idempotent by construction: it re-derives both the class and the halving from the **title**, never
 * from the row it is handed, so reading the same page twice cannot halve twice.
 */
export const applyPageEvidence = <C>(
  row: SecondLevelRow<C>,
  page: ReleaseDescription,
  evidence: SecondLevelEvidence,
): SecondLevelRow<C> => {
  const parsed = parseRelease(row.raw.title, evidence.values, row.raw.category, page);
  const scored = scoreWithContext(parsed, row.raw, evidence.profile, contextOf(evidence));
  const pageVerdict = descriptionSubtitleVerdict(page);
  const subs = parsed.subs;

  if (subs === 'multi') {
    const multiWeight = weightFor(evidence.profile, 'subs', 'multi');
    if (pageVerdict.subs === 'ptbr') {
      const promoted = scoreWithContext(
        atSubtitleClass(parsed, 'ptbr'),
        row.raw,
        evidence.profile,
        contextOf(evidence),
      );
      return {
        ...row,
        parsed: atSubtitleClass(parsed, 'ptbr'),
        scored: { ...promoted, reasons: [...promoted.reasons, ...pageVerdict.reasons] },
        evidenced: true,
      };
    }
    // A page that names no PT-BR track — other languages, or none at all — halves this row's multi
    // price. The halved value is a price, so the class and the profile stay untouched.
    const halved = halveWeightFor(evidence.profile, 'subs', 'multi');
    const score = scored.score + (halved - multiWeight);
    return {
      ...row,
      parsed,
      scored: {
        ...repriced(scored, score),
        reasons: [...scored.reasons, 'page_no_ptbr:multi_half'],
      },
      evidenced: true,
    };
  }

  if (subs === fallbackSubsId(evidence.values) && pageVerdict.subs !== null) {
    const settled =
      pageVerdict.subs === subs
        ? scored
        : scoreWithContext(
            atSubtitleClass(parsed, pageVerdict.subs),
            row.raw,
            evidence.profile,
            contextOf(evidence),
          );
    return {
      ...row,
      parsed: pageVerdict.subs === subs ? parsed : atSubtitleClass(parsed, pageVerdict.subs),
      scored: { ...settled, reasons: [...settled.reasons, ...pageVerdict.reasons] },
      evidenced: true,
    };
  }

  return { ...row, parsed, scored, evidenced: true };
};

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

export interface SecondLevelWalkInput<C = unknown> {
  /** Level-1 scored candidates that could serve the decision (packs included, no pack rule). */
  readonly candidates: readonly SecondLevelRow<C>[];
  /** The comparator the caller ranks with; `rankSecondLevel` is the grab's own. */
  readonly rank: (left: SecondLevelRow<C>, right: SecondLevelRow<C>) => number;
  /** Reads one candidate's page. `null` (or a throw) is *no evidence*, never a penalty. */
  readonly readPage: (row: SecondLevelRow<C>) => Promise<ReleaseDescription | null>;
  /** Pages this call may read. Zero reads nothing and stops with `stoppedBy: 'budget'`. */
  readonly budget: number;
  /**
   * Pages the fallback sweep over `multi`-titled rows may read, on top of `budget`; `0` disables it.
   * Defaults to `MULTI_SWEEP_PAGE_LIMIT`.
   */
  readonly multiSweepBudget?: number;
  readonly evidence: SecondLevelEvidence;
}

/**
 * Walk the candidates: rank, buy the page of the row that could still change the answer, apply the
 * evidence to that row only, re-rank the whole list, and continue while the price moved.
 *
 * The leader is the top **approved** row — the one the download would take. A row that is `unsure`
 * is still a candidate (its page can promote it), a rejected row is not (its gate never reads the
 * page), so the caller hands over what it believes is grabbable and the walk orders it.
 *
 * Stops (`stoppedBy`): `unchanged` — the analyzed row's price did not move, so nothing below it can
 * be trusted to matter and the walk stops; `ceiling` — the next row cannot reach the leader even
 * with the best page it could possibly get, so the request is not spent; `budget` — the cap was
 * reached; `exhausted` — every candidate was examined. A page that fails is neutral: the row keeps
 * its level-1 price, the walk does not go back to it, and it never counts as "nothing changed".
 *
 * The walk then hands over to the **fallback sweep** (`sweepMultiRows`): if the ranking ends with no
 * PT-BR row at all, the `multi`-titled rows the ceiling rule skipped get their pages read — within
 * `multiSweepBudget`, additional to the walk's budget — because a `[Multi-Sub]` title does not say
 * which languages it carries. `multiSweep` reports that pass, `null` when it was not needed, and a
 * `budget: 0` caller disables it.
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
    const next = order.find((row) => !examined.has(row.key));
    if (next === undefined) {
      stoppedBy = 'exhausted';
      break;
    }
    if (pageReads >= budget) {
      stoppedBy = 'budget';
      break;
    }

    const leader = order.find((row) => row.scored.verdict === 'accepted') ?? order[0];
    if (
      leader !== undefined &&
      leader.scored.verdict === 'accepted' &&
      next.scored.score + maxPossibleGain(next, evidence) <= leader.scored.score
    ) {
      stoppedBy = 'ceiling';
      break;
    }

    examined.add(next.key);
    walked.push(next.key);

    let page: ReleaseDescription | null = null;
    try {
      page = await readPage(next);
    } catch {
      page = null;
    }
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

  const multiSweepBudget = Number.isFinite(input.multiSweepBudget)
    ? Math.max(0, Math.trunc(input.multiSweepBudget as number))
    : MULTI_SWEEP_PAGE_LIMIT;
  // A caller that asked for no reads at all (budget 0) asked for no fallback either.
  const multiSweep = await sweepMultiRows({
    rows,
    examined,
    walked,
    pages,
    rank,
    readPage,
    evidence,
    budget: budget <= 0 ? 0 : multiSweepBudget,
  });

  rows = multiSweep.rows;
  pageReads += multiSweep.reads;

  return {
    rows: [...rows].sort(rank),
    pages,
    pageReads,
    walked,
    stoppedBy,
    multiSweep: multiSweep.report,
  };
};

/**
 * The fallback sweep: when the ranking ends without a single PT-BR row, the `multi`-titled torrents
 * the walk's ceiling rule refused to buy are the last place a PT-BR track can be hiding — a
 * `[Multi-Sub]` title only declares "two or more tracks", and its page is what names Portuguese.
 * Pages are read in ranking order, and the sweep stops on the first promotion: the question it
 * answers is "does this series have a PT-BR release at all", not "which of them is best".
 *
 * It inherits the walk's stop rules where they still make sense: a row already examined keeps its
 * price (its page was read and said no PT-BR), a rejected row is never read, and a page that fails is
 * no evidence and does not count as a promotion.
 */
const sweepMultiRows = async <C>(input: {
  rows: readonly SecondLevelRow<C>[];
  examined: Set<string>;
  walked: string[];
  pages: Map<string, ReleaseDescription>;
  rank: (left: SecondLevelRow<C>, right: SecondLevelRow<C>) => number;
  readPage: (row: SecondLevelRow<C>) => Promise<ReleaseDescription | null>;
  evidence: SecondLevelEvidence;
  budget: number;
}): Promise<{
  rows: SecondLevelRow<C>[];
  reads: number;
  report: MultiSweep | null;
}> => {
  const { examined, walked, pages, rank, readPage, evidence, budget } = input;
  let rows = [...input.rows];

  // A rejected PT-BR row is not a Portuguese release this series can grab: its gate (usually
  // `title_mismatch`) is exactly why it was never a candidate, so it cannot be the answer the sweep
  // is looking for.
  const hasPtbr = (): boolean =>
    rows.some((row) => row.parsed.subs === 'ptbr' && row.scored.verdict !== 'rejected');
  const pendingMulti = (): SecondLevelRow<C> | undefined =>
    [...rows]
      .sort(rank)
      .find(
        (row) =>
          row.parsed.subs === 'multi' &&
          row.scored.verdict !== 'rejected' &&
          !examined.has(row.key),
      );

  if (budget <= 0 || hasPtbr() || pendingMulti() === undefined) {
    return { rows, reads: 0, report: null };
  }

  const keys: string[] = [];
  let reads = 0;
  let stoppedBy: MultiSweepStop = 'exhausted';

  for (;;) {
    const next = pendingMulti();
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

    let page: ReleaseDescription | null = null;
    try {
      page = await readPage(next);
    } catch {
      page = null;
    }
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

/** How a walk's cost reads in one log line (`T17.2`, requirement 5). */
export const describeWalk = (walk: {
  pageReads: number;
  walked: readonly string[];
  stoppedBy: SecondLevelStop;
  multiSweep?: MultiSweep | null;
}): string => {
  const sweep =
    walk.multiSweep === null || walk.multiSweep === undefined
      ? 'no multi sweep'
      : `multi sweep ${walk.multiSweep.keys.length} page(s) (${walk.multiSweep.stoppedBy})`;
  return `${walk.pageReads} page(s) read, ${walk.walked.length} walked, stopped by ${walk.stoppedBy}, ${sweep}`;
};
