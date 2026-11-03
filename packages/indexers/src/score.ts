/**
 * Release scorer: `ParsedRelease` + `RawRelease` + `SeriesScoreProfile` → `ScoredRelease`.
 *
 * Weights (plan §6):
 *
 * | Signal                                    | Weight |
 * |-------------------------------------------|--------|
 * | subs `ptbr` / `multi` / `raw` / `eng` / `unknown` | +30 / +26 / -100 / +6 / 0 |
 * | resolution 2160p / 1080p / 720p / 480p    | +12 / +10 / +5 / -5 |
 * | codec av1 / h265 / h264                   | +6 / +6 / +3 |
 * | source BD / WEB / TV / DVD                | +8 / +5 / +2 / 0 |
 * | seeders `>= 50` / `>= 10` / `>= 1`        | +22 / +12 / +4 |
 * | trusted release (`raw.trusted`)           | +5 |
 * | category English-translated + subs `eng`  | +2 |
 * | category Non-English + subs `ptbr`        | +3 |
 * | best title-alias match                    | +round(score × 10) |
 * | preferred group / preferred term (each)   | +20 / +8 |
 * | size inside the profile ceiling           | +5 |
 * | size above the profile ceiling            | -20 |
 *
 * The `subs` row is the only place the language preference costs points: `ptbr` +30, `multi` +26,
 * `raw` -100, `eng` +6, `unknown` 0. That ranking is the whole of `preferPtbr` — it never gates the
 * verdict (T13.2), so an English-only release is `accepted` and grabbable, just sorted below a
 * PT-BR one.
 *
 * There is **one** gate and it is the total (T13.8): a release is `accepted` only when its score is
 * **above zero**, and only `accepted` releases are downloaded. A value nobody wants is therefore a
 * very negative weight instead of a flag — `subs/raw` ships at -100, which beats the four criteria's
 * best case (+30 subtitles +22 seeders +12 resolution +6 codec +8 source = **+78**), so with the
 * shipped profile a release with no subtitle track stays `unsure`. It does **not** beat the fixed
 * signals (trusted +5, category +3, preferred group +20, preferred term +8, size +5, title match
 * +10, episode +8, season +3 = **+62** on top): a profile that switches all of them on can lift a
 * `raw` release to at most +40 and accept it. The floor of the weight scale is -100, so the number
 * cannot go lower without widening the scale (recorded in T13.8). Nothing reads a value for a
 * verdict, so a wrongly priced row is visible in the number the screen already shows.
 *
 * With a `ReleaseContext` the scorer also honours the season/episode the user asked for (T9.6):
 *
 * | Signal (only with the matching `context` field defined)      | Weight |
 * |--------------------------------------------------------------|--------|
 * | `parsed.episodes` includes `context.episode`                 | +8     |
 * | `parsed.season === context.season` (both defined)            | +3     |
 * | `parsed.season` defined and different from `context.season`  | -10    |
 *
 * Without a context every number and verdict is the pre-T9.6 one.
 *
 * The `-10` is ranking only. One tracked series is **one season** (T9.15), so a caller that knows
 * the season must call {@link scoreWithContext}, not `scoreRelease`: that wrapper is where a
 * release naming another cour is rejected outright. The feed and the rules preview both go through
 * it, so the screen can never predict a grab the refresh would refuse.
 *
 * Rules, in this order:
 *
 * 1. a `rejected` title substring always wins (`verdict='rejected'`, `rejectedReason` set);
 * 2. a missing `required` substring rejects too (`missing_required:<term>`);
 * 3. a release that names other episodes and is not a pack/batch rejects with
 *    `rejectedReason='episode_mismatch'` when `context.episode` is set;
 * 4. when `profile.aliases` is non-empty and no alias matches the title, the release cannot be this
 *    series: `verdict='rejected'`, `rejectedReason='title_mismatch'`;
 * 5. a release with no episode number at all (movie, unnumbered dump) is `unsure` with
 *    `rejectedReason='episode_missing'` when `context.episode` is set — unsure, not rejected: it
 *    may still be the right file, it just needs a human (T9.8);
 * 6. otherwise `accepted` when the additive score is **above zero**, `unsure` when it is zero or
 *    negative (T13.8). This is the only score-driven verdict: the language preference is never a
 *    gate (T13.2). A release with no PT-BR track already pays for it in the `subs` row (+6 for
 *    `eng`, +26 for `multi`, 0 for `unknown`), so it stays `accepted` whenever the total is positive
 *    and the automatic selection can grab an English-only series. Every non-PT-BR release still
 *    carries the `no_ptbr_signal` reason so the UI can explain the ordering — it is sorted below the
 *    PT-BR releases by score, never hidden and never blocked.
 *
 * `scoreWithContext` adds rule 7 on top of the list above: a release naming a positive season other
 * than `context.season` is `rejected` with `rejectedReason='season_mismatch'`, whatever its score
 * (T9.15) — unless it proves it continues the tracked season (T18.3). A release does that when it
 * lists a run of at least two episodes, every one inside `1..context.episodesTotal`, and the run
 * starts above 1: the uploader counted across the seasons it invented instead of restarting at 1.
 * Such a row keeps the verdict and the score `scoreRelease` gave it (the −10 for naming another
 * cour stays), and its `season_mismatch` reason is replaced in place by `season:absolute`. Without
 * `context.episodesTotal` there is no evidence and the label-only gate applies unchanged.
 * It is a wrapper, not a weight, so `scoreRelease` on its own stays additive.
 *
 * The verdict rules 3 and 5 push their own code as the first entry of `reasons`; they never change
 * a weight, so every score stays the T9.6 one. Rules 3/5 are inert without `context.episode`,
 * which keeps every series-level (or pre-T9.6) caller byte-identical. A pack/batch is a candidate
 * like any other: it is priced by the same table and never demoted by a separate rule, so a
 * multi-sub pack with a better price outranks a single-episode release in English. T9.19 retired
 * the `episode_pack` rejection T9.8 introduced; the `-6` ranking penalty that replaced it is gone
 * too, because a pack that covers the episode is exactly as good a source for it.
 *
 * `reasons` starts with `subs:`, then the context signals (`episode:…` / `season:…`), then the rest
 * — and every other criterion of `values.sets` pushes `<setId>:<value>` in set order
 * (`resolution:1080p`, `codec:h265`, `source:BD`, `audio:jpn`), exactly where the four historical
 * fields used to push theirs. A title that matched nothing in a set gets no reason for it.
 *
 * An empty `aliases` list means "no title gate", so every pre-T9.2 profile keeps its verdicts.
 *
 * Pure and deterministic: no clock, no randomness, no IO. `reasons` is a stable, ordered list.
 */
import type { ParsedRelease } from './parse.js';
import type { RawRelease } from './port.js';
import {
  DEFAULT_SCORE_PROFILE,
  DEFAULT_SCORING_WEIGHTS,
  type ScoringWeights,
  type SeriesScoreProfile,
} from './profile.js';
import { titleMatchScore } from './title-match.js';
import {
  DEFAULT_VALUE_SETS,
  attributeSetById,
  attributeWeightKey,
  firstMatchingSeederTier,
  seederWeightKey,
  type AttributeSet,
  type ScoringValueSets,
} from './values.js';

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** The season/episode the user asked for; the release that names it must win (T9.6). */
export interface ReleaseContext {
  readonly season?: number;
  readonly episode?: number;
  /**
   * The tracked `series.episodes_total`. Context for {@link continuesSeason}, never a signal: it
   * must not appear in the weight table, in `reasons` or in the score (T18.3).
   */
  readonly episodesTotal?: number;
}

/** What the API persists in `releases` and returns in `ReleaseDTO`. */
export interface ScoredRelease {
  readonly score: number;
  readonly verdict: ReleaseVerdict;
  readonly rejectedReason: string | null;
  readonly reasons: string[];
}

const GIB = 1024 ** 3;

/** Read one weight by key; a missing key (legacy profile) is worth `0`, never `NaN`. */
function weightAt(weights: ScoringWeights, key: string): number {
  return (weights as Record<string, number | undefined>)[key] ?? 0;
}

/** The points of one attribute id, or `0` when the id is no longer in the set (or the set is gone). */
function valuePoints(weights: ScoringWeights, set: AttributeSet | undefined, id: string): number {
  if (set === undefined) return 0;
  if (!set.values.some((rule) => rule.id === id)) return 0;
  return weightAt(weights, attributeWeightKey(set, id));
}

/**
 * The points one value of one criterion is worth in this profile, `0` when the set or the value is
 * gone. Exported because the second level prices a single criterion outside the scorer: a page that
 * proves a `multi` title has no PT-BR track halves that one value for that one row, and the number
 * must come from the profile instead of being written down twice (T17.2).
 */
export function weightFor(profile: SeriesScoreProfile, setId: string, valueId: string): number {
  const values = profile.values ?? DEFAULT_VALUE_SETS;
  const set = attributeSetById(values, setId);
  if (set === undefined) return 0;
  return valuePoints(profile.weights ?? DEFAULT_SCORING_WEIGHTS, set, valueId);
}

/**
 * The same points, halved: the price a `multi` subtitle claim pays for one row when the release
 * page shows no PT-BR track (T17.2, 26 → 13).
 *
 * It is a **per-row** price, never a new value in the profile: the stored criterion and every other
 * row keep the full weight. Rounded toward zero, so the shipped even weights stay exact.
 */
export function halveWeightFor(
  profile: SeriesScoreProfile,
  setId: string,
  valueId: string,
): number {
  return Math.trunc(weightFor(profile, setId, valueId) / 2);
}

/** Pre-T12.1 `releases.parsed` rows carry only these aliases; `attributes` is the new map. */
const LEGACY_ATTRIBUTE_IDS = ['subs', 'resolution', 'codec', 'source'] as const;

/**
 * The attribute map of a parsed release. A row stored before T12.1 has no `attributes`, so its four
 * aliases are lifted into the same shape instead of being skipped.
 */
function attributeMap(parsed: ParsedRelease): Readonly<Record<string, string | null>> {
  const map = parsed.attributes as Readonly<Record<string, string | null>> | undefined;
  if (map !== undefined && map !== null) return map;
  const legacyRecord = parsed as unknown as Record<string, unknown>;
  const legacy: Record<string, string | null> = {};
  for (const id of LEGACY_ATTRIBUTE_IDS) {
    const value = legacyRecord[id];
    legacy[id] = typeof value === 'string' ? value : null;
  }
  return legacy;
}

/** Points of the first seeder band that contains the count (bands read torrent metadata). */
function seederWeight(
  seeders: number | null,
  values: ScoringValueSets,
  weights: ScoringWeights,
): number {
  if (seeders === null) return 0;
  const tier = firstMatchingSeederTier(values.seederTiers, seeders);
  return tier === null ? 0 : weightAt(weights, seederWeightKey(tier.minSeeders));
}

/** Which way the feed's category label says the release is translated. */
function categoryLanguage(category: string | null): 'english' | 'non_english' | null {
  if (category === null) return null;
  if (/non[-_ ]?english/i.test(category)) return 'non_english';
  if (/english/i.test(category)) return 'english';
  return null;
}

function matches(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function findMatch(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(title, trimmed)) return trimmed;
  }
  return null;
}

function findMissing(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && !matches(title, trimmed)) return trimmed;
  }
  return null;
}

function findPreferredGroup(group: string | null, groups: readonly string[]): string | null {
  if (group === null) return null;
  const needle = group.toLowerCase();
  for (const candidate of groups) {
    const trimmed = candidate.trim();
    if (trimmed !== '' && trimmed.toLowerCase() === needle) return trimmed;
  }
  return null;
}

/** Score one parsed release against one profile. */
export function scoreRelease(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile = DEFAULT_SCORE_PROFILE,
  context?: ReleaseContext,
): ScoredRelease {
  const title = raw.title;
  const reasons: string[] = [];
  const weights = profile.weights ?? DEFAULT_SCORING_WEIGHTS;
  const values = profile.values ?? DEFAULT_VALUE_SETS;
  const subsSet = attributeSetById(values, 'subs');
  const ptbrClass = subsSet?.values[0]?.id ?? 'ptbr';
  const attributes = attributeMap(parsed);
  let score = 0;

  const rejectedTerm = findMatch(title, profile.rejected);
  const missingRequired = findMissing(title, profile.required);

  const subsValue = attributes['subs'] ?? parsed.subs;
  score += valuePoints(weights, subsSet, subsValue);
  reasons.push(`subs:${subsValue}`);

  // Context signals sit right after `subs:` so the reason list keeps one stable order.
  let episodeMismatch = false;
  let episodeMissing = false;
  if (context?.episode !== undefined) {
    const requestedEpisode = context.episode;
    const isPack = parsed.isSeasonPack || parsed.isBatch;
    const includesEpisode = parsed.episodes.includes(requestedEpisode);

    if (includesEpisode) {
      score += weightAt(weights, 'episodeMatch');
      reasons.push('episode:match');
    }
    episodeMismatch = parsed.episodes.length > 0 && !includesEpisode && !isPack;
    episodeMissing = parsed.episodes.length === 0 && !isPack;
  }

  if (context?.season !== undefined) {
    if (parsed.season !== null && parsed.season === context.season) {
      score += weightAt(weights, 'seasonMatch');
      reasons.push('season:match');
    } else if (parsed.season !== null && parsed.season !== context.season) {
      score += weightAt(weights, 'seasonMismatch');
      reasons.push('season_mismatch');
    }
  }

  const titleMatch =
    profile.aliases.length === 0
      ? { matchedAlias: null, score: 0 }
      : titleMatchScore(title, profile.aliases);
  if (titleMatch.matchedAlias !== null) {
    score += Math.round(titleMatch.score * weightAt(weights, 'titleMatch'));
    reasons.push(`title_match:${titleMatch.matchedAlias}`);
  }

  const seeders = seederWeight(raw.seeders, values, weights);
  if (seeders !== 0) {
    score += seeders;
    reasons.push(`seeders:${raw.seeders}`);
  }

  if (raw.trusted) {
    score += weightAt(weights, 'trusted');
    reasons.push('trusted');
  }

  const language = categoryLanguage(raw.category);
  if (language === 'english' && parsed.subs === 'eng') {
    score += weightAt(weights, 'categoryEnglish');
    reasons.push('category:english');
  } else if (language === 'non_english' && parsed.subs === 'ptbr') {
    score += weightAt(weights, 'categoryNonEnglish');
    reasons.push('category:non_english');
  }

  // Every remaining criterion pushes its reason where resolution/codec/source pushed theirs, in
  // set order; a set with no matched value (and no fallback) contributes nothing.
  for (const set of values.sets) {
    if (set.id === 'subs') continue;
    const value = attributes[set.id];
    if (value === null || value === undefined) continue;
    score += valuePoints(weights, set, value);
    reasons.push(`${set.id}:${value}`);
  }

  const preferredGroup = findPreferredGroup(parsed.group, profile.preferredGroups);
  if (preferredGroup !== null) {
    score += weightAt(weights, 'preferredGroup');
    reasons.push(`preferred_group:${preferredGroup}`);
  }

  for (const term of profile.preferred) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(title, trimmed)) {
      score += weightAt(weights, 'preferredTerm');
      reasons.push(`preferred_term:${trimmed}`);
    }
  }

  if (profile.maxSizeGb !== undefined && raw.size > 0) {
    if (raw.size <= profile.maxSizeGb * GIB) {
      score += weightAt(weights, 'sizeWithinLimit');
      reasons.push('size_within_limit');
    } else {
      score += weightAt(weights, 'sizeOverLimit');
      reasons.push('size_over_limit');
    }
  }

  // Language is a ranking signal, never a gate (T13.2): the `subs` row already cost the points, and
  // this reason only explains the order. `profile.preferPtbr` deliberately changes nothing here.
  if (parsed.subs !== ptbrClass) reasons.push('no_ptbr_signal');

  if (rejectedTerm !== null) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: `rejected_term:${rejectedTerm}`,
      reasons: [`rejected_term:${rejectedTerm}`, ...reasons],
    };
  }

  if (missingRequired !== null) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: `missing_required:${missingRequired}`,
      reasons: [`missing_required:${missingRequired}`, ...reasons],
    };
  }

  if (episodeMismatch) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: 'episode_mismatch',
      reasons: ['episode_mismatch', ...reasons],
    };
  }

  if (profile.aliases.length > 0 && titleMatch.score === 0) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: 'title_mismatch',
      reasons: ['title_mismatch', ...reasons],
    };
  }

  if (episodeMissing) {
    return {
      score,
      verdict: 'unsure',
      rejectedReason: 'episode_missing',
      reasons: ['episode_missing', ...reasons],
    };
  }

  const verdict: ReleaseVerdict = score > 0 ? 'accepted' : 'unsure';

  return { score, verdict, rejectedReason: null, reasons };
}

/**
 * A release belongs to another season when it names a positive integer season different from the
 * context. A missing/garbage season (movies, season-less batches) is untouched by this rule (T9.15).
 */
export function isForeignSeason(
  releaseSeason: number | null,
  contextSeason: number | undefined,
): boolean {
  return (
    contextSeason !== undefined &&
    releaseSeason !== null &&
    Number.isInteger(releaseSeason) &&
    releaseSeason > 0 &&
    releaseSeason !== contextSeason
  );
}

/**
 * `true` when a release that names another season still proves it belongs to the tracked one: it
 * carries a run of at least two episodes, every one inside `1..episodesTotal`, and the run does not
 * start at 1 — the uploader numbered across the seasons it split, instead of restarting.
 *
 * It reads the parsed release as stored, so a coverage list filled from the torrent's file list is
 * valid evidence and an unnumbered pack proves nothing. Nothing else is inferred: no title, file
 * name, indexer or AniList call (T18.3).
 */
export function continuesSeason(
  parsed: Pick<ParsedRelease, 'season' | 'episodes'>,
  context: Pick<ReleaseContext, 'season' | 'episodesTotal'>,
): boolean {
  const contextSeason = context.season;
  const episodesTotal = context.episodesTotal;
  if (contextSeason === undefined || !Number.isInteger(contextSeason) || contextSeason <= 0) {
    return false;
  }
  if (episodesTotal === undefined || !Number.isInteger(episodesTotal) || episodesTotal <= 0) {
    return false;
  }

  const season = parsed.season;
  if (season === null || !Number.isInteger(season) || season <= 0) return false;
  if (season === contextSeason) return false;

  const episodes = parsed.episodes;
  if (!episodes.every((episode) => Number.isInteger(episode))) return false;

  const distinct = new Set(episodes);
  if (distinct.size < 2) return false;
  if (![...distinct].every((episode) => episode >= 1 && episode <= episodesTotal)) return false;

  return Math.min(...distinct) > 1;
}

/**
 * The reason list of a rescued row: the label's `season_mismatch` becomes `season:absolute` at the
 * same index, so the order a test or the screen reads does not move (T18.3).
 */
function withAbsoluteSeason(reasons: readonly string[]): string[] {
  const next = [...reasons];
  const index = next.indexOf('season_mismatch');
  if (index === -1) next.push('season:absolute');
  else next[index] = 'season:absolute';
  return next;
}

/**
 * Score one parsed release with the season/episode the caller asked for (T9.6), then apply the
 * season gate (T9.15), read as continuity (T18.3).
 *
 * This is the **only** scoring entry point for a caller that knows the series' season: the feed
 * refresh that persists rows and the rules preview that re-scores them both call it, so a row can
 * never be `accepted` on one screen and `rejected` in the database. `scoreRelease` alone is for
 * callers with no season at all.
 */
export function scoreWithContext(
  parsed: ParsedRelease,
  raw: RawRelease,
  profile: SeriesScoreProfile,
  context: Pick<ReleaseContext, 'season' | 'episode' | 'episodesTotal'>,
): ScoredRelease {
  const scored = scoreRelease(parsed, raw, profile, {
    season: context.season,
    episode: context.episode,
  });

  if (isForeignSeason(parsed.season, context.season)) {
    if (!continuesSeason(parsed, context)) {
      return { ...scored, verdict: 'rejected', rejectedReason: 'season_mismatch' };
    }
    // Rescued: the title still says another season, so the −10 stays and the verdict is the one
    // the additive scorer gave. Only the explanation changes, in place.
    return { ...scored, reasons: withAbsoluteSeason(scored.reasons) };
  }

  return scored;
}

/** Sort helper for the releases endpoint: accepted → unsure → rejected, score desc. */
export function compareScoredReleases(left: ScoredRelease, right: ScoredRelease): number {
  const rank: Record<ReleaseVerdict, number> = { accepted: 0, unsure: 1, rejected: 2 };
  const byVerdict = rank[left.verdict] - rank[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  return right.score - left.score;
}
