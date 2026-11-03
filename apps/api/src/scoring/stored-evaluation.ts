import { withFileCoverage } from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  ReleaseDescription,
  ScoredRelease,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type { Release, ReleasePriceUpdate } from '../db/types.js';
import type { ParsedReleaseData } from '../db/types.js';
import {
  DESCRIPTION_FETCH_LIMIT,
  canReadDescription,
} from '../releases/release-descriptions.service.js';
import { applyPageEvidence, rankSecondLevel, walkSecondLevel } from './second-level.js';
import type { SecondLevelStop } from './second-level.js';
import { evidenceOf, previewCandidates, previewLevelOne } from './scoring.preview.js';
import type { PageReader, PreviewContext } from './scoring.preview.js';

/**
 * The price of a stored row, re-derived from the running rule (T18.6).
 *
 * A `releases` row keeps the tuple the generation that wrote it produced. `?refresh=false` and the
 * airing pick answer from that row as-is, so a rule change never reaches them. This module closes
 * that gap without a second evaluator: it builds level one with `previewLevelOne` — the very call
 * the preview makes — prices a row with its cached page through `applyPageEvidence`, and returns
 * one `ScoredRelease` whose score, verdict, `rejectedReason` and `reasons` come from the same pass.
 *
 * Pure and synchronous: no clock, no IO, no cache access of its own. The page map is handed in by
 * the caller, exactly like `buildPreview`.
 *
 * T18.7 — there is no price cache, and this module is the reason there is none to invalidate. The
 * stored row **is** the cache: `releases` holds the tuple the last pass wrote, and every read path
 * re-derives it with the running rule (`priceStoredSeries` here, `repriceStoredSeries` for the
 * write-back). No TTL, fingerprint column, purge route or background sweep exists or may be added:
 * a rule change takes effect on the next read of any screen, and a purged/invalidated cache would
 * only reintroduce the gap. Measured on `main` before this task (series 10, `PATCH /scoring`
 * rejecting `1080p`): `GET /releases/coverage` kept answering the old generation — `acceptedCount 3`,
 * `bestScore 46` — until a feed read repriced 23 of 38 stored rows; `GET /series/10` carried the
 * same stale tuple. `SeriesService.completeEpisodeList` is deliberately not a price read (it reads
 * only `parsed`), so only the coverage endpoint needed `priceStoredSeries` added.
 */

/** The stored form of one row (`parsed` JSON) plus the live tuple it must now carry. */
export interface StoredPrice {
  readonly parsed: ParsedReleaseData;
  readonly scored: ScoredRelease;
}

export interface StoredPricesInput {
  readonly releases: readonly Release[];
  readonly profile: SeriesScoreProfile;
  readonly context: PreviewContext;
  /** Evidence pages keyed by the release `guid`; the walk's map, never decoration. */
  readonly pages: ReadonlyMap<string, ReleaseDescription>;
}

export interface PriceStoredSeriesInput {
  readonly releases: readonly Release[];
  readonly profile: SeriesScoreProfile;
  readonly context: PreviewContext;
  /** The injected description service; the walk asks it cache-only (`maxFetches: 0`). */
  readonly reader: PageReader;
  /** Pages the walk may consume; {@link DESCRIPTION_FETCH_LIMIT} by default. */
  readonly budget?: number;
}

/** One walk over the cache and the price of every stored row — nothing written (T18.7). */
export interface PriceStoredSeriesResult {
  /** `Map<releaseId, { parsed, scored }>` for every stored row of the series. */
  readonly prices: Map<number, StoredPrice>;
  readonly pageReads: number;
  readonly walked: readonly string[];
  readonly stoppedBy: SecondLevelStop;
}

export interface RepriceStoredSeriesInput extends PriceStoredSeriesInput {
  /** One call with the changed rows only, or no call when nothing changed. */
  readonly write: (updates: readonly ReleasePriceUpdate[]) => Promise<number>;
}

export interface RepriceStoredSeriesResult {
  /** Rows actually written by `write`. */
  readonly written: number;
  /** Stored rows that were priced (all of them, not just the pool). */
  readonly considered: number;
  readonly pageReads: number;
  readonly walked: readonly string[];
  readonly stoppedBy: SecondLevelStop;
}

/** The parts of a stored `parsed` JSON this module reads; the column is opaque. */
interface StoredParsedShape {
  readonly episodes?: unknown;
  readonly trusted?: unknown;
}

const storedParsed = (parsed: ParsedReleaseData): StoredParsedShape =>
  typeof parsed === 'object' && parsed !== null ? parsed : {};

const storedEpisodes = (parsed: ParsedReleaseData): number[] => {
  const episodes = storedParsed(parsed).episodes;
  return Array.isArray(episodes)
    ? episodes.filter((entry): entry is number => typeof entry === 'number')
    : [];
};

/**
 * The `parsed` this pass writes back: the live parse, plus what the row already proved and the pass
 * must not lose (T18.6).
 *
 * - the page's file coverage when the page has files, because a pack's episode list is coverage,
 *   never a price — the same `withFileCoverage` the refresh writes;
 * - the stored coverage `episodes` list when no page is at hand, for an unnumbered pack/batch that
 *   the title still parses as a pack. A list the row measured earlier is a fact; the pass never
 *   invents one and never clears one just because the cache missed;
 * - the stored `trusted` seal when it is a boolean, because the profile prices it and the row is the
 *   only place that fact survives.
 */
const storageParsed = (
  release: Release,
  live: ParsedRelease,
  page: ReleaseDescription | undefined,
): ParsedReleaseData => {
  let parsed = live;
  if (page !== undefined && page.files.length > 0) parsed = withFileCoverage(parsed, page.files);

  if (parsed.episodes.length === 0 && (parsed.isSeasonPack === true || parsed.isBatch === true)) {
    const episodes = storedEpisodes(release.parsed);
    if (episodes.length > 0) parsed = { ...parsed, episodes };
  }

  const trusted = storedParsed(release.parsed).trusted;
  if (typeof trusted === 'boolean') parsed = { ...parsed, trusted } as ParsedRelease;

  return parsed as unknown as ParsedReleaseData;
};

/**
 * `Map<releaseId, { parsed, scored }>` for **every** stored row of the series.
 *
 * Level one is `previewLevelOne`, so the parse, the values and the score are the preview's by
 * construction. A row whose `guid` has an evidence page is re-priced with it; every other row keeps
 * the title-only price it was ranked with. `scored` is one object read and written together — no
 * field is ever taken from the stored row.
 */
export const storedPrices = (input: StoredPricesInput): Map<number, StoredPrice> => {
  const evidence = evidenceOf(input.profile, input.context);
  const prices = new Map<number, StoredPrice>();

  for (const row of previewLevelOne(input.releases, input.profile, input.context)) {
    const page = input.pages.get(row.raw.guid);
    const priced = page === undefined ? row : applyPageEvidence(row, page, evidence);
    prices.set(row.id, {
      parsed: storageParsed(row.candidate, priced.parsed, page),
      scored: priced.scored,
    });
  }

  return prices;
};

/** Key-order-independent JSON, so a stored `parsed` can be compared for meaning, not formatting. */
const canonicalValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])] as const);
    return Object.fromEntries(entries);
  }
  return value;
};

const canonicalJson = (value: unknown): string => JSON.stringify(canonicalValue(value));

const sameReasons = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((reason, index) => reason === right[index]);

/** Does this stored row already carry the tuple the running rule produces? */
const samePrice = (release: Release, price: StoredPrice): boolean =>
  release.score === price.scored.score &&
  release.verdict === price.scored.verdict &&
  release.rejectedReason === price.scored.rejectedReason &&
  sameReasons(release.reasons, price.scored.reasons) &&
  canonicalJson(release.parsed) === canonicalJson(price.parsed);

/**
 * One walk, priced without writing (T18.7, requirement 1): the single implementation the coverage
 * read and the reprice pass share.
 *
 * The walk is `walkSecondLevel` with the grab's comparator and the same stop rules as the preview;
 * the only difference is `readPage`, which answers from the cache alone
 * (`reader.describe([candidate], { maxFetches: 0 })`). No indexer call and no page request: a page
 * older than the TTL is a miss, exactly as the service already defines it. `storedPrices` then
 * prices **every** stored row (the walk's pages for the candidates it examined, the title-only price
 * for the rest), so two callers cannot rank or price differently.
 */
export const priceStoredSeries = async (
  input: PriceStoredSeriesInput,
): Promise<PriceStoredSeriesResult> => {
  const episode = input.context.episode ?? null;

  if (input.releases.length === 0) {
    return { prices: new Map(), pageReads: 0, walked: [], stoppedBy: 'exhausted' };
  }

  const evidence = evidenceOf(input.profile, input.context);
  const levelOne = previewLevelOne(input.releases, input.profile, input.context);

  const walk = await walkSecondLevel({
    candidates: previewCandidates(levelOne, episode),
    rank: rankSecondLevel,
    readPage: async (row) => {
      const candidate = { url: row.raw.guid, indexer: row.raw.indexer };
      if (!canReadDescription(candidate)) return null;
      const batch = await input.reader.describe([candidate], { maxFetches: 0 });
      return batch.descriptions.get(row.raw.guid) ?? null;
    },
    budget: input.budget ?? DESCRIPTION_FETCH_LIMIT,
    evidence,
  });

  return {
    prices: storedPrices({
      releases: input.releases,
      profile: input.profile,
      context: input.context,
      pages: walk.pages,
    }),
    pageReads: walk.pageReads,
    walked: walk.walked,
    stoppedBy: walk.stoppedBy,
  };
};

/**
 * The reprice pass of requirement 3 (T18.6): `priceStoredSeries` plus the diff-and-write step.
 *
 * `write` is called once with the changed rows only, and not at all when the store already carries
 * the running tuple — which is what makes a second pass write nothing. The walk and the price are
 * the ones `priceStoredSeries` owns; this function adds only the comparison against the stored row.
 */
export const repriceStoredSeries = async (
  input: RepriceStoredSeriesInput,
): Promise<RepriceStoredSeriesResult> => {
  const considered = input.releases.length;
  const { prices, pageReads, walked, stoppedBy } = await priceStoredSeries(input);

  if (considered === 0) {
    return { written: 0, considered, pageReads, walked, stoppedBy };
  }

  const updates: ReleasePriceUpdate[] = [];
  for (const release of input.releases) {
    const price = prices.get(release.id);
    if (price === undefined || samePrice(release, price)) continue;
    updates.push({
      id: release.id,
      parsed: price.parsed,
      score: price.scored.score,
      verdict: price.scored.verdict,
      rejectedReason: price.scored.rejectedReason,
      reasons: [...price.scored.reasons],
    });
  }

  const written = updates.length === 0 ? 0 : await input.write(updates);
  return {
    written,
    considered,
    pageReads,
    walked,
    stoppedBy,
  };
};
