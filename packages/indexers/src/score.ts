/**
 * Release scorer: `ParsedRelease` + `RawRelease` + `SeriesScoreProfile` → `ScoredRelease`.
 *
 * Weights (plan §6):
 *
 * | Signal                                    | Weight |
 * |-------------------------------------------|--------|
 * | subs `ptbr` / `multi` / `eng` / `unknown` | +30 / +26 / +6 / 0 |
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
 * `eng` +6, `unknown` 0. That ranking is the whole of `preferPtbr` — it never gates the verdict
 * (T13.2), so an English-only release is `accepted` and grabbable, just sorted below a PT-BR one.
 *
 * The one gate over subtitles is a **value flagged `reject`** (T13.3): the shipped global profile
 * marks `subs/raw` that way, so a release that says it ships no subtitle track is `rejected` with
 * `rejectedReason='blocked_value:subs:raw'` — nothing downstream could translate it. Every other
 * subtitle class (`ptbr`, `multi`, `eng`, the `unknown` fallback) stays merely scored, so an
 * English-only release is still grabbed and translated afterwards. The gate reads the matched value,
 * never the total, so seeders and resolution cannot out-vote it; it changes no weight.
 *
 * With a `ReleaseContext` the scorer also honours the season/episode the user asked for (T9.6):
 *
 * | Signal (only with the matching `context` field defined)      | Weight |
 * |--------------------------------------------------------------|--------|
 * | `parsed.episodes` includes `context.episode`                 | +8     |
 * | `parsed.isSeasonPack || parsed.isBatch`                      | -6     | (ranking only)
 * | `parsed.season === context.season` (both defined)            | +3     |
 * | `parsed.season` defined and different from `context.season`  | -10    |
 *
 * Without a context every number and verdict is the pre-T9.6 one.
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
 * 6. otherwise `accepted` when the additive score is non-negative, `unsure` when it is not. This
 *    is the only score-driven verdict: the language preference is never a gate (T13.2). A release
 *    with no PT-BR track already pays for it in the `subs` row (-10 for `eng`, +15 for `multi`, 0
 *    for `unknown`), so it stays `accepted` whenever the total is non-negative and the automatic
 *    selection can grab an English-only series. Every non-PT-BR release still carries the
 *    `no_ptbr_signal` reason so the UI can explain the ordering — it is sorted below the PT-BR
 *    releases by score, never hidden and never blocked.
 *
 * The verdict rules 3 and 5 push their own code as the first entry of `reasons`; they never change
 * a weight, so every score stays the T9.6 one. Rules 3/5 are inert without `context.episode`,
 * which keeps every series-level (or pre-T9.6) caller byte-identical. A pack/batch is never a
 * verdict: it pays the `-6` and ranks below an episode-specific release, and it stays grabbable
 * when the score holds (T9.19 retired the `episode_pack` rejection T9.8 introduced).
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

/**
 * The first criterion whose **matched value** is flagged `reject` (`subs:raw`), or `null`.
 *
 * This is the one gate a value carries: it is read from the matched value, never from the score, so
 * no seeder or resolution bonus can out-vote it. A release with no subtitle track is rejected
 * because there is nothing to translate afterwards (T13.3); every other value still only scores.
 */
function blockedAttribute(
  values: ScoringValueSets,
  attributes: Readonly<Record<string, string | null>>,
  subsValue: string,
): string | null {
  for (const set of values.sets) {
    const value = set.id === 'subs' ? subsValue : (attributes[set.id] ?? null);
    if (value === null || value === undefined) continue;
    const rule = set.values.find((candidate) => candidate.id === value);
    if (rule?.reject === true) return `${set.id}:${value}`;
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

  // A value flagged `reject` blocks the release whatever its score (data-driven, T13.3).
  const blockedValue = blockedAttribute(values, attributes, subsValue);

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
    // A pack only loses the ranking weight (T9.19): it stays a candidate, never a verdict.
    if (isPack) {
      score += weightAt(weights, 'episodePack');
      reasons.push('episode:pack');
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

  if (blockedValue !== null) {
    return {
      score,
      verdict: 'rejected',
      rejectedReason: `blocked_value:${blockedValue}`,
      reasons: [`blocked_value:${blockedValue}`, ...reasons],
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

  const verdict: ReleaseVerdict = score < 0 ? 'unsure' : 'accepted';

  return { score, verdict, rejectedReason: null, reasons };
}

/** Sort helper for the releases endpoint: accepted → unsure → rejected, score desc. */
export function compareScoredReleases(left: ScoredRelease, right: ScoredRelease): number {
  const rank: Record<ReleaseVerdict, number> = { accepted: 0, unsure: 1, rejected: 2 };
  const byVerdict = rank[left.verdict] - rank[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  return right.score - left.score;
}
