/**
 * Scoring value sets as data (T11.1), a set per criterion (T12.1).
 *
 * The parser used to derive the four release attributes from module regexes and the scorer turned
 * each result into points through static key maps, so a new codec, resolution, subtitle token or
 * seeder threshold needed a code change. T11.1 made the **values** data; T12.1 makes the **list of
 * criteria** data too: a criterion is one {@link AttributeSet} in `ScoringValueSets.sets`, so
 * "áudio", "container" or "grupo" is a form entry instead of a deploy.
 *
 * A pattern is matched against the **raw feed title** — never the normalised title
 * `title-match.ts` builds, which drops bracketed blocks; `[CR]` and `[Raw]` only exist before
 * folding:
 *
 * - `/body/flags` → a JavaScript regex over the raw title, `i` added when absent;
 * - a term containing `*` or `?` → an anchored, case-insensitive glob over the raw title;
 * - anything else → a case-insensitive substring of the raw title.
 *
 * First match wins in every set, so the order is behaviour.
 *
 * **The fallback rule, stated once:** a set's fallback is its **last value, when that value has no
 * patterns**. `firstMatchingRule` returns it only after every patterned value failed, and
 * `validateScoreProfile` rejects a patternless value that is not last. A set whose last value is
 * patterned simply has no fallback, so a title that matches nothing yields `null` for that set.
 */

import { InvalidTitlePatternError } from './title-match.js';

export interface AttributeRule {
  /** Stable id, used verbatim in `ParsedRelease.attributes` and in the reasons (`subs:ptbr`). */
  id: string;
  /** PT-BR label for the screen; `id` when omitted. */
  label?: string;
  /** Title patterns (see the dialect above). Empty means "the fallback value". */
  patterns: string[];
  /**
   * Built-in tokens a **description** criterion looks for (T14.1). Only meaningful on a set whose
   * `source` is `description`, and never free text: the reader picks from
   * {@link DESCRIPTION_TOKEN_DEFINITIONS}, because a hand-written regex over a Chinese release note
   * is a rule nobody can review.
   */
  tokens?: readonly DescriptionToken[];
  /** Points this value adds (or removes). */
  weight: number;
}

/** Where a criterion reads its value from (T14.1): the feed title or the torrent's page. */
export type AttributeSource = 'title' | 'description';

export const ATTRIBUTE_SOURCES: readonly AttributeSource[] = ['title', 'description'];

export interface AttributeSet {
  /** Stable set id, used in `ParsedRelease.attributes` and in the reason strings (`audio:jpn`). */
  id: string;
  /** PT-BR section title on the rules screens (`Legendas`, `Resolução`, …). */
  label: string;
  /** Prefix of every weight key of this set; defaults to `id`. */
  keyPrefix?: string;
  /**
   * Where the criterion reads from; absent means `title` (T14.1).
   *
   * A **title** criterion is free: every search reads it out of the feed item the indexer already
   * returned. A **description** criterion needs the torrent's own page, so it is only consulted
   * when the cheap title pass left the subtitle class undecided — one extra request per undecided
   * release, never one per row.
   */
  source?: AttributeSource;
  /** Ordered values; first match wins; a value with no patterns/tokens is the fallback. */
  values: AttributeRule[];
}

/**
 * The closed vocabulary a description criterion matches (T14.1).
 *
 * Descriptions are written by humans in PT-BR, English and Chinese, so the tokens are the handful
 * of facts a release page actually states — which languages are in the subtitle tracks, whether the
 * track is burned in, and whether there is any track at all. Every token is a built-in regex; the
 * screen only offers its label, so no user regex ever runs against release notes.
 */
export const DESCRIPTION_TOKEN_DEFINITIONS = [
  {
    id: 'ptbr',
    label: 'PT-BR',
    source:
      'pt[\\s_-]?br|portugu[eê]s|portuguese|brazilian|dublado|legendas?\\s*(?:em|:)?\\s*pt\\b',
  },
  {
    id: 'eng',
    label: 'Inglês',
    source: 'english|ingl[eê]s|\\beng\\b|legendas?\\s*(?:em|:)?\\s*english',
  },
  {
    id: 'multi',
    label: 'Multi',
    source: 'multi[\\s-]?subs?|multi[\\s-]?subtitle[sd]?|multisubs?|multi[\\s-]?legendas?',
  },
  {
    id: 'raw',
    label: 'Raw (sem legenda)',
    source: '\\braw\\b|sem legendas?|no subs?(?:titles?)?|unsubbed',
  },
  {
    id: 'hardsub',
    label: 'Hardsub (embutida)',
    source:
      'hardsub|hard[\\s-]?sub(?:bed)?|legendas?\\s+(?:fixa|embutida|queimada)|内嵌|內嵌|硬字幕',
  },
  {
    id: 'softsub',
    label: 'Softsub (solta)',
    source:
      'softsub|soft[\\s-]?sub(?:bed)?|legendas?\\s+(?:solta|externa|avulsa|separada)|外挂|外掛|软字幕',
  },
] as const;

/** One built-in description token, as the screen lists it. */
export type DescriptionTokenDefinition = (typeof DESCRIPTION_TOKEN_DEFINITIONS)[number];
/** Id of a built-in description token (`ptbr`, `hardsub`, …). */
export type DescriptionToken = DescriptionTokenDefinition['id'];

/** Every token id, in catalog order. */
export const DESCRIPTION_TOKENS: readonly DescriptionToken[] = DESCRIPTION_TOKEN_DEFINITIONS.map(
  (definition) => definition.id,
);

const descriptionTokenCache = new Map<string, RegExp>();

function compiledDescriptionToken(token: string): RegExp | null {
  const cached = descriptionTokenCache.get(token);
  if (cached !== undefined) return cached;
  const definition = DESCRIPTION_TOKEN_DEFINITIONS.find((candidate) => candidate.id === token);
  if (definition === undefined) return null;
  const compiled = new RegExp(definition.source, 'i');
  descriptionTokenCache.set(token, compiled);
  return compiled;
}

/** `true` when the id is one of the built-in description tokens. */
export function isDescriptionToken(value: unknown): value is DescriptionToken {
  return typeof value === 'string' && DESCRIPTION_TOKENS.includes(value as DescriptionToken);
}

/** `true` when the normalised description text states this token. */
export function descriptionTokenMatches(token: DescriptionToken, text: string): boolean {
  const compiled = compiledDescriptionToken(token);
  return compiled !== null && compiled.test(text);
}

/** The set's source, with the historical `title` default made explicit. */
export function attributeSource(set: AttributeSet): AttributeSource {
  return set.source ?? 'title';
}

/** `true` when the value is the set's fallback: no patterns and no tokens. */
export function isFallbackRule(rule: AttributeRule): boolean {
  return rule.patterns.length === 0 && (rule.tokens === undefined || rule.tokens.length === 0);
}

/** `true` when the rule (title patterns, or description tokens) matches `text`. */
export function matchesAttributeRule(rule: AttributeRule, text: string): boolean {
  if (rule.tokens !== undefined && rule.tokens.length > 0) {
    for (const token of rule.tokens) {
      if (descriptionTokenMatches(token, text)) return true;
    }
  }
  if (rule.patterns.length === 0) return rule.tokens === undefined || rule.tokens.length === 0;
  for (const pattern of rule.patterns) {
    if (compiledPattern(pattern)(text)) return true;
  }
  return false;
}

/**
 * The value a criterion carries for `text` — the title of a `title` criterion, the normalised
 * description of a `description` one. First match wins; the fallback fills the answer only when
 * nothing matched, which is what makes a description criterion say "not stated" instead of lying.
 */
export function matchAttributeSet(set: AttributeSet, text: string): AttributeRule | null {
  for (const rule of set.values) {
    if (isFallbackRule(rule)) continue;
    if (matchesAttributeRule(rule, text)) return rule;
  }
  return fallbackValue(set);
}

/**
 * The other rules read **torrent metadata**, not the title: one numeric band over the seeder count
 * the indexer reported. A band is `minSeeders … maxSeeders` (both inclusive) and the first band that
 * contains the count wins, exactly like `firstMatchingRule` does for titles — so the ordered list is
 * behaviour here too. `maxSeeders` absent means "and above" (the shipped `50+` band).
 */
export interface SeederTierRule {
  /** Lowest seeder count the band contains. */
  minSeeders: number;
  /** Highest seeder count the band contains; absent means open-ended. */
  maxSeeders?: number;
  weight: number;
}

/**
 * The criteria the parser detects and the scorer prices.
 *
 * `sets` is the source of truth. The four legacy arrays below are a **read-only bridge** kept for
 * `apps/api` (T12.2 adapts it) and for stored `releases.parsed` rows written before T12.1: they
 * always mirror `sets` by id (`subs`, `resolution`, `codec`, `source`), and a criterion added later
 * only appears in `sets`.
 */
export interface ScoringValueSets {
  /** Ordered criteria; detection and reason order follow this array. */
  sets: AttributeSet[];
  seederTiers: SeederTierRule[];
  /** @deprecated T12.1 bridge: `sets` entry with id `subs`. */
  subtitles: AttributeRule[];
  /** @deprecated T12.1 bridge: `sets` entry with id `resolution`. */
  resolutions: AttributeRule[];
  /** @deprecated T12.1 bridge: `sets` entry with id `codec`. */
  codecs: AttributeRule[];
  /** @deprecated T12.1 bridge: `sets` entry with id `source`. */
  sources: AttributeRule[];
}

/** The legacy array each of the four pre-T12.1 set ids mirrors. */
export const LEGACY_VALUE_SET_IDS = {
  subtitles: 'subs',
  resolutions: 'resolution',
  codecs: 'codec',
  sources: 'source',
} as const;

export type LegacyValueSetName = keyof typeof LEGACY_VALUE_SET_IDS;

/** `true` when `name` is one of the four legacy array names. */
export function isLegacyValueSetName(name: string): name is LegacyValueSetName {
  return Object.prototype.hasOwnProperty.call(LEGACY_VALUE_SET_IDS, name);
}

/**
 * Build a complete {@link ScoringValueSets} from named sets, filling the four legacy aliases.
 *
 * Every producer inside the package goes through here, so `values.subtitles` can never drift from
 * `values.sets`. The aliases alias the **same arrays** (no copies).
 */
export function createScoringValueSets(
  sets: AttributeSet[],
  seederTiers: SeederTierRule[],
): ScoringValueSets {
  const valuesOf = (id: string): AttributeRule[] => sets.find((set) => set.id === id)?.values ?? [];
  return {
    sets,
    seederTiers,
    subtitles: valuesOf(LEGACY_VALUE_SET_IDS.subtitles),
    resolutions: valuesOf(LEGACY_VALUE_SET_IDS.resolutions),
    codecs: valuesOf(LEGACY_VALUE_SET_IDS.codecs),
    sources: valuesOf(LEGACY_VALUE_SET_IDS.sources),
  };
}

/**
 * The non-value signals the scorer reads (task T9.11 kept them configurable, T11.1 keeps them
 * outside the value sets because no release attribute names them).
 */
export const FIXED_WEIGHT_KEYS = [
  'trusted',
  'categoryEnglish',
  'categoryNonEnglish',
  'preferredGroup',
  'preferredTerm',
  'sizeWithinLimit',
  'sizeOverLimit',
  'titleMatch',
  'episodeMatch',
  'seasonMatch',
  'seasonMismatch',
] as const;

const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

function escapeRegExp(value: string): string {
  return value.replace(REGEX_META_RE, '\\$&');
}

function splitRegexLiteral(term: string): { body: string; flags: string } | null {
  if (!term.startsWith('/')) return null;
  const lastSlash = term.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const body = term.slice(1, lastSlash);
  if (body === '') return null;
  return { body, flags: term.slice(lastSlash + 1) };
}

/**
 * Compile one pattern term into a predicate over a raw release title.
 *
 * @throws {InvalidTitlePatternError} when a `/body/flags` term is not a valid JavaScript regex.
 */
export function compileValuePattern(term: string): (title: string) => boolean {
  const trimmed = term.trim();
  if (trimmed === '') return () => false;

  const regexLiteral = splitRegexLiteral(trimmed);
  if (regexLiteral !== null) {
    const flags = regexLiteral.flags.includes('i') ? regexLiteral.flags : `${regexLiteral.flags}i`;
    let compiled: RegExp;
    try {
      compiled = new RegExp(regexLiteral.body, flags);
    } catch (error) {
      throw new InvalidTitlePatternError(trimmed, error);
    }
    return (title) => compiled.test(title);
  }

  if (trimmed.includes('*') || trimmed.includes('?')) {
    let source = '';
    for (const char of trimmed) {
      if (char === '*') source += '.*';
      else if (char === '?') source += '.';
      else source += escapeRegExp(char);
    }
    const compiled = new RegExp(`^${source}$`, 'i');
    return (title) => compiled.test(title);
  }

  const needle = trimmed.toLowerCase();
  return (title) => title.toLowerCase().includes(needle);
}

const patternCache = new Map<string, (title: string) => boolean>();

function compiledPattern(term: string): (title: string) => boolean {
  const cached = patternCache.get(term);
  if (cached !== undefined) return cached;
  const compiled = compileValuePattern(term);
  patternCache.set(term, compiled);
  return compiled;
}

/** `true` when any of the rule's patterns matches the raw title (an empty list is the fallback). */
/** First rule matching the title, or `null` when nothing does. */
export function firstMatchingRule(
  rules: readonly AttributeRule[],
  title: string,
): AttributeRule | null {
  for (const rule of rules) {
    if (matchesAttributeRule(rule, title)) return rule;
  }
  return null;
}

/** First character upper-cased, the rest lower-cased (`ptbr` → `Ptbr`, `H265` → `H265`). */
function capitalize(value: string): string {
  if (value === '') return '';
  return value.slice(0, 1).toUpperCase() + value.slice(1).toLowerCase();
}

/** The set's fallback: its last value when that value has no patterns and no tokens, else `null`. */
export function fallbackValue(set: AttributeSet): AttributeRule | null {
  const last = set.values[set.values.length - 1];
  if (last === undefined || !isFallbackRule(last)) return null;
  return last;
}

/** The value of the set with this id, or `undefined` when the set is absent. */
export function attributeSetById(values: ScoringValueSets, id: string): AttributeSet | undefined {
  return values.sets.find((set) => set.id === id);
}

/**
 * The one weight key per value, shared by the scorer, the API DTO and the screen:
 * `subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `codec/h265 → codecH265`,
 * `source/BD → sourceBd`, `source/WEB → sourceWeb`, `source/TV → sourceTv`, `source/DVD → sourceDvd`.
 *
 * `keyPrefix ?? id` names the criterion, so a custom `audio` set derives `audioJpn`/`audioEng`.
 */
export function attributeWeightKey(set: AttributeSet, value: string): string {
  return `${set.keyPrefix ?? set.id}${capitalize(value)}`;
}

/** @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `attributeWeightKey`). */
export type AttributeKind = 'subs' | 'resolution' | 'codec' | 'source';

/** @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `values.sets`). */
export const ATTRIBUTE_KINDS = ['subs', 'resolution', 'codec', 'source'] as const;

/**
 * @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `attributeWeightKey`).
 *
 * Derives the key through the **default** set of that kind, so it keeps today's prefixes
 * (`resolution → res`, `source → source`) for the four historical criteria only.
 */
export function signalWeightKey(kind: AttributeKind, value: string): string {
  const id = isLegacyValueSetName(kind) ? LEGACY_VALUE_SET_IDS[kind] : kind;
  const set = attributeSetById(DEFAULT_VALUE_SETS, id);
  return attributeWeightKey(set ?? { id, label: id, values: [] }, value);
}

/** `50` → `seeders50`. */
export function seederWeightKey(minSeeders: number): string {
  return `seeders${minSeeders}`;
}

/**
 * `true` when the band contains the count. Both bounds are inclusive and an absent `maxSeeders`
 * means "and above", so a stored tier written before bands existed (`{minSeeders: 10}`) keeps
 * meaning "10 or more" and no profile needs a migration.
 */
export function seederTierMatches(tier: SeederTierRule, seeders: number): boolean {
  if (seeders < tier.minSeeders) return false;
  return tier.maxSeeders === undefined || seeders <= tier.maxSeeders;
}

/** The first band that contains the count (the list order is the rule), or `null`. */
export function firstMatchingSeederTier(
  tiers: readonly SeederTierRule[],
  seeders: number,
): SeederTierRule | null {
  for (const tier of tiers) {
    if (seederTierMatches(tier, seeders)) return tier;
  }
  return null;
}

/** The band as the screen says it: `50+` for an open band, `10–49` for a closed one. */
export function seederTierLabel(tier: SeederTierRule): string {
  return tier.maxSeeders === undefined
    ? `${tier.minSeeders}+`
    : `${tier.minSeeders}–${tier.maxSeeders}`;
}

/** Every value key in set order, followed by the seeder tiers and the fixed signals. */
export function scoringWeightKeys(values: ScoringValueSets): string[] {
  const keys: string[] = [];
  for (const set of values.sets) {
    for (const rule of set.values) keys.push(attributeWeightKey(set, rule.id));
  }
  for (const tier of values.seederTiers) keys.push(seederWeightKey(tier.minSeeders));
  keys.push(...FIXED_WEIGHT_KEYS);
  return keys;
}

/**
 * Today's detection **and** numbers exactly (T11.1/T12.1 requirement: no score or parse changes on
 * upgrade — retired by T13.3, which re-priced the subtitle values and the seeder tiers on purpose).
 * Order is behaviour: first match wins, and the sets are in reason order.
 */
const DEFAULT_SUBS_VALUES: AttributeRule[] = [
  {
    id: 'ptbr',
    label: 'PT-BR',
    patterns: ['/\\b(?:pt[- ]?br|ptbr|portugu[eê]s|portuguese|brazilian)\\b/i'],
    weight: 30,
  },
  {
    id: 'multi',
    label: 'Multi',
    // A **subtitle** claim only (T15.1): `MULTi`, `MULTi-Audio`, `Dual-Audio` and `Multi-Audio` are
    // scene tags for the *audio* tracks and say nothing about subtitles, so a title that carries
    // only those falls through to `unknown` and the page pass is asked to settle it.
    patterns: [
      '/\\berai-raws\\b/i',
      '/\\b(?:multi[- ]?subs?|multisubs?|multi[- ]?subtitle[sd]?|multi[- ]?legendas?)\\b/i',
    ],
    weight: 26,
  },
  {
    id: 'raw',
    label: 'Raw',
    patterns: ['/\\[raw\\]|\\braw\\b/i'],
    weight: -100,
    // No subtitle track at all: nothing to translate, so the shipped profile prices it out of reach
    // of the four criteria's best case (+78) and of the fixed signals the defaults switch on
    // (trusted +5, category +3, episode +8, season +3): -100 + 97 stays under zero, so the release is
    // `unsure` and never downloaded. A profile that also turns on a preferred group/term or a size
    // ceiling can reach +40 with `raw` and accept it (T13.8 records the bound).
  },
  {
    id: 'eng',
    label: 'Inglês',
    patterns: [
      '/\\beng(?:lish)?\\s*(?:sub(?:s|bed|title[sd]?)?)\\b|\\bsubbed\\b/i',
      '/\\b(?:cr|crunchyroll)\\b/i',
    ],
    weight: 6,
  },
  {
    id: 'unknown',
    label: 'Sem sinal',
    patterns: [],
    weight: 0,
  },
];

const DEFAULT_RESOLUTION_VALUES: AttributeRule[] = [
  {
    id: '2160p',
    label: '2160p',
    patterns: ['/(?<!\\d)2160[pi]\\b|\\b4k\\b|\\buhd\\b/i'],
    weight: 12,
  },
  {
    id: '1080p',
    label: '1080p',
    patterns: ['/(?<!\\d)1080[pi]\\b|(?<!\\d)1920\\s*[x×]\\s*1080\\b|\\bfhd\\b/i'],
    weight: 10,
  },
  {
    id: '720p',
    label: '720p',
    patterns: ['/(?<!\\d)720[pi]\\b|(?<!\\d)1280\\s*[x×]\\s*720\\b/i'],
    weight: 5,
  },
  {
    id: '480p',
    label: '480p',
    patterns: ['/(?<!\\d)480[pi]\\b|(?<!\\d)(?:854|640|720|852)\\s*[x×]\\s*480\\b/i'],
    weight: -5,
  },
];

const DEFAULT_CODEC_VALUES: AttributeRule[] = [
  { id: 'av1', label: 'AV1', patterns: ['/\\bav1\\b/i'], weight: 6 },
  {
    id: 'h265',
    label: 'H.265',
    patterns: ['/\\b(?:h\\.?\\s?265|hevc\\d*|x265)\\b/i'],
    weight: 6,
  },
  { id: 'h264', label: 'H.264', patterns: ['/\\b(?:h\\.?\\s?264|avc|x264)\\b/i'], weight: 3 },
];

const DEFAULT_SOURCE_VALUES: AttributeRule[] = [
  {
    id: 'BD',
    label: 'Blu-ray',
    patterns: ['/\\b(?:bd|bdrip|bdremux|blu-?ray|bdmv)(?![a-z])/i'],
    weight: 8,
  },
  {
    id: 'WEB',
    label: 'WEB',
    patterns: ['/\\b(?:web|webrip|web-?dl|webdl|cr|crunchyroll)(?![a-z])/i'],
    weight: 5,
  },
  {
    id: 'DVD',
    label: 'DVD',
    patterns: ['/\\b(?:dvd|dvdrip|dvd5|dvd9)(?![a-z])/i'],
    weight: 0,
  },
  {
    id: 'TV',
    label: 'TV',
    patterns: ['/\\b(?:tv|tvrip|hdtv)(?![a-z])/i'],
    weight: 2,
  },
];

/**
 * The shipped seeder bands, in match order: `50+`, `10–49`, `1–9`. A release with no seeder count
 * (`0`) matches nothing and earns nothing — same numbers as the pre-band `>= min` list, now stated
 * as the ranges the screen edits.
 */
export const DEFAULT_SEEDER_TIERS: SeederTierRule[] = [
  { minSeeders: 50, weight: 22 },
  { minSeeders: 10, maxSeeders: 49, weight: 12 },
  { minSeeders: 1, maxSeeders: 9, weight: 4 },
];

export const DEFAULT_VALUE_SETS: ScoringValueSets = createScoringValueSets(
  [
    { id: 'subs', label: 'Legendas', keyPrefix: 'subs', values: DEFAULT_SUBS_VALUES },
    {
      id: 'resolution',
      label: 'Resolução',
      keyPrefix: 'res',
      values: DEFAULT_RESOLUTION_VALUES,
    },
    { id: 'codec', label: 'Codec', keyPrefix: 'codec', values: DEFAULT_CODEC_VALUES },
    { id: 'source', label: 'Fonte', keyPrefix: 'source', values: DEFAULT_SOURCE_VALUES },
  ],
  DEFAULT_SEEDER_TIERS,
);

/** The Nyaa category ids a search may use by default (`1_3` English, `1_2` non-English). */
export const DEFAULT_SCORING_CATEGORIES: readonly string[] = ['1_3', '1_2'];
