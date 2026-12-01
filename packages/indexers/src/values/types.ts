/**
 * The shapes the value sets are made of (T11.1, T12.1): a criterion ({@link AttributeSet}), the
 * ordered values it can take ({@link AttributeRule}), where it reads from and the seeder bands the
 * scorer prices. Data only — no matching, no keys, no defaults.
 */

import type { DescriptionToken } from './description-tokens.js';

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

/** The set's source, with the historical `title` default made explicit. */
export function attributeSource(set: AttributeSet): AttributeSource {
  return set.source ?? 'title';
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

/** @deprecated T12.1 bridge for `apps/api` (T12.2 replaces it with `attributeWeightKey`). */
export type AttributeKind = 'subs' | 'resolution' | 'codec' | 'source';
