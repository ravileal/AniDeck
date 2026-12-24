/**
 * Level 1 and page-evidence pricing for the two-level rules (T17.2).
 *
 * Level 1 is the title-only parse and score of a candidate — free, no page, no request. Level 2
 * prices one page's evidence into one row, in one place so the walk and the preview cannot apply
 * two different versions of the rule.
 */
import {
  attributeSetById,
  descriptionSubtitleVerdict,
  halveWeightFor,
  parseRelease,
  scoreWithContext,
  weightFor,
} from '@ravileal/anideck-indexers';
import type {
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ScoredRelease,
} from '@ravileal/anideck-indexers';
import { compareReleases } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import type { SecondLevelEvidence, SecondLevelRow } from './second-level.types.js';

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

export const contextOf = (
  evidence: SecondLevelEvidence,
): { season?: number; episode?: number; episodesTotal?: number } => ({
  ...(evidence.season === undefined ? {} : { season: evidence.season }),
  ...(evidence.episode === undefined ? {} : { episode: evidence.episode }),
  ...(evidence.episodesTotal === undefined ? {} : { episodesTotal: evidence.episodesTotal }),
});

/** The `subs` value id a profile treats as "the title says nothing". */
const fallbackSubsId = (values: SecondLevelEvidence['values']): string => {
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
 * Idempotent by construction: it re-derives the class, the fallback gate and the halving from the
 * **title**, never from the row it is handed — twice applies the same score and reasons once.
 */
export const applyPageEvidence = <C>(
  row: SecondLevelRow<C>,
  page: ReleaseDescription,
  evidence: SecondLevelEvidence,
): SecondLevelRow<C> => {
  const parsed = parseRelease(row.raw.title, evidence.values, row.raw.category, page);
  const scored = scoreWithContext(parsed, row.raw, evidence.profile, contextOf(evidence));
  const pageVerdict = descriptionSubtitleVerdict(page);
  const titleSubs = parseRelease(row.raw.title, evidence.values, row.raw.category).subs,
    subs = parsed.subs;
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

  if (titleSubs === fallbackSubsId(evidence.values) && pageVerdict.subs !== null) {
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
