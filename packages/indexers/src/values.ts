/**
 * Scoring value sets as data (T11.1).
 *
 * The parser used to derive the four release attributes from module regexes and the scorer turned
 * each result into points through static key maps, so a new codec, resolution, subtitle token or
 * seeder threshold needed a code change. This module owns the values instead: one ordered list per
 * attribute kind, each entry carrying its id, its patterns and the points it is worth.
 *
 * A pattern is matched against the **raw feed title** — never the normalised title
 * `title-match.ts` builds, which drops bracketed blocks; `[CR]` and `[Raw]` only exist before
 * folding:
 *
 * - `/body/flags` → a JavaScript regex over the raw title, `i` added when absent;
 * - a term containing `*` or `?` → an anchored, case-insensitive glob over the raw title;
 * - anything else → a case-insensitive substring of the raw title.
 *
 * First match wins in every set, so the order is behaviour. An entry with no patterns is the
 * fallback value (the reserved `unknown` subtitle rule is the only default one).
 */

import { InvalidTitlePatternError } from './title-match.js';

export type AttributeKind = 'subs' | 'resolution' | 'codec' | 'source';
export const ATTRIBUTE_KINDS = ['subs', 'resolution', 'codec', 'source'] as const;

export interface AttributeRule {
  /** Stable id, used verbatim in `ParsedRelease` and in the reason strings (`subs:ptbr`). */
  id: string;
  /** PT-BR label for the screen; `id` when omitted. */
  label?: string;
  /** Title patterns (see the dialect above). Empty means "the fallback value". */
  patterns: string[];
  /** Points this value adds (or removes). */
  weight: number;
}

export interface SeederTierRule {
  /** A release with at least this many seeders earns `weight`. */
  minSeeders: number;
  weight: number;
}

export interface ScoringValueSets {
  subtitles: AttributeRule[];
  resolutions: AttributeRule[];
  codecs: AttributeRule[];
  sources: AttributeRule[];
  seederTiers: SeederTierRule[];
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
  'episodePack',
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
export function matchesAttributeRule(rule: AttributeRule, title: string): boolean {
  if (rule.patterns.length === 0) return true;
  for (const pattern of rule.patterns) {
    if (compiledPattern(pattern)(title)) return true;
  }
  return false;
}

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

/**
 * The one weight key per value, shared by the scorer, the API DTO and the screen:
 * `subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `codec/h265 → codecH265`,
 * `source/BD → sourceBd`, `source/WEB → sourceWeb`, `source/TV → sourceTv`, `source/DVD → sourceDvd`.
 */
export function signalWeightKey(kind: AttributeKind, value: string): string {
  switch (kind) {
    case 'subs':
      return `subs${capitalize(value)}`;
    case 'resolution':
      return `res${value}`;
    case 'codec':
      return `codec${capitalize(value)}`;
    case 'source':
      return `source${capitalize(value)}`;
  }
}

/** `50` → `seeders50`. */
export function seederWeightKey(minSeeders: number): string {
  return `seeders${minSeeders}`;
}

/** Every value key in set order, followed by the fixed signals. */
export function scoringWeightKeys(values: ScoringValueSets): string[] {
  const keys: string[] = [];
  for (const rule of values.subtitles) keys.push(signalWeightKey('subs', rule.id));
  for (const rule of values.resolutions) keys.push(signalWeightKey('resolution', rule.id));
  for (const rule of values.codecs) keys.push(signalWeightKey('codec', rule.id));
  for (const rule of values.sources) keys.push(signalWeightKey('source', rule.id));
  for (const tier of values.seederTiers) keys.push(seederWeightKey(tier.minSeeders));
  keys.push(...FIXED_WEIGHT_KEYS);
  return keys;
}

/**
 * Today's detection **and** numbers exactly (T11.1 requirement: no score or parse changes on
 * upgrade). Order is behaviour: first match wins.
 */
export const DEFAULT_VALUE_SETS: ScoringValueSets = {
  subtitles: [
    {
      id: 'ptbr',
      label: 'PT-BR',
      patterns: ['/\\b(?:pt[- ]?br|ptbr|portugu[eê]s|portuguese|brazilian)\\b/i'],
      weight: 30,
    },
    {
      id: 'multi',
      label: 'Multi',
      patterns: [
        '/\\berai-raws\\b/i',
        '/\\b(?:multi[- ]?subs?|multisubs?|multi)\\b(?!\\s*[- ]?\\s*[aá]udio)/i',
      ],
      weight: 15,
    },
    {
      id: 'raw',
      label: 'Raw',
      patterns: ['/\\[raw\\]|\\braw\\b/i'],
      weight: 0,
    },
    {
      id: 'eng',
      label: 'Inglês',
      patterns: [
        '/\\beng(?:lish)?\\s*(?:sub(?:s|bed|title[sd]?)?)\\b|\\bsubbed\\b/i',
        '/\\b(?:cr|crunchyroll)\\b/i',
      ],
      weight: -10,
    },
    {
      id: 'unknown',
      label: 'Sem sinal',
      patterns: [],
      weight: 0,
    },
  ],
  resolutions: [
    {
      id: '2160p',
      label: '2160p',
      patterns: ['/\\b2160[pi]\\b|\\b4k\\b|\\buhd\\b/i'],
      weight: 12,
    },
    {
      id: '1080p',
      label: '1080p',
      patterns: ['/\\b1080[pi]\\b|\\b1920\\s*[x×]\\s*1080\\b|\\bfhd\\b/i'],
      weight: 10,
    },
    {
      id: '720p',
      label: '720p',
      patterns: ['/\\b720[pi]\\b|\\b1280\\s*[x×]\\s*720\\b/i'],
      weight: 5,
    },
    {
      id: '480p',
      label: '480p',
      patterns: ['/\\b480[pi]\\b|\\b(?:854|640|720|852)\\s*[x×]\\s*480\\b/i'],
      weight: -5,
    },
  ],
  codecs: [
    { id: 'av1', label: 'AV1', patterns: ['/\\bav1\\b/i'], weight: 6 },
    {
      id: 'h265',
      label: 'H.265',
      patterns: ['/\\b(?:h\\.?\\s?265|hevc\\d*|x265)\\b/i'],
      weight: 6,
    },
    { id: 'h264', label: 'H.264', patterns: ['/\\b(?:h\\.?\\s?264|avc|x264)\\b/i'], weight: 3 },
  ],
  sources: [
    {
      id: 'BD',
      label: 'Blu-ray',
      patterns: ['/\\b(?:bd|bdrip|bdremux|blu-?ray|bdmv)\\b/i'],
      weight: 8,
    },
    {
      id: 'WEB',
      label: 'WEB',
      patterns: ['/\\b(?:web|webrip|web-?dl|webdl|cr|crunchyroll)\\b/i'],
      weight: 5,
    },
    {
      id: 'DVD',
      label: 'DVD',
      patterns: ['/\\b(?:dvd|dvdrip|dvd5|dvd9)\\b/i'],
      weight: 0,
    },
    {
      id: 'TV',
      label: 'TV',
      patterns: ['/\\b(?:tv|tvrip|hdtv)\\b/i'],
      weight: 2,
    },
  ],
  seederTiers: [
    { minSeeders: 50, weight: 9 },
    { minSeeders: 10, weight: 6 },
    { minSeeders: 1, weight: 2 },
  ],
};

/** The Nyaa category ids a search may use by default (`1_3` English, `1_2` non-English). */
export const DEFAULT_SCORING_CATEGORIES: readonly string[] = ['1_3', '1_2'];
