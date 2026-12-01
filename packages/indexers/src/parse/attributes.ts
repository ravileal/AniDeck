/**
 * Turns a title (and, when the caller read the release page, its description) into the attribute
 * map of `ParsedRelease`: one entry per set of the value sets, in set order.
 *
 * A `title` criterion reads the raw title; a `description` criterion reads the page text and stays
 * `null` when no page was read — an unread description must never look like a description that
 * said "nothing", or the fallback would silently price every release. The subtitle class also
 * honours the feed category (a `Raw` category says "no subtitle track") and the release page
 * (T13.5/T15.1), which is what {@link resolveSubsClass} assembles.
 */

import type { ReleaseDescription } from '../description.js';
import {
  DEFAULT_VALUE_SETS,
  attributeSetById,
  attributeSource,
  firstMatchingRule,
  matchAttributeSet,
  type ScoringValueSets,
} from '../values.js';
import type { ParsedRelease } from './types.js';
import type { DescriptionSubtitleVerdict } from './description-subs.js';
import { detectSubs, stripDubLists } from './subs.js';

/**
 * The text a description criterion is matched against: the page's description plus the names of the
 * files it lists, because `[Group] Show - 01.ptbr.ass` states the language as plainly as the prose.
 */
export function descriptionSearchText(description: ReleaseDescription | null): string | null {
  if (description === null) return null;
  const parts = [description.text, ...description.files];
  return parts.join('\n').trim();
}

/** One entry per set: the id of the value the criterion carries. */
export function detectAttributes(
  values: ScoringValueSets,
  title: string,
  descriptionText: string | null,
): Record<string, string | null> {
  const attributes: Record<string, string | null> = {};
  for (const set of values.sets) {
    if (attributeSource(set) === 'description') {
      attributes[set.id] =
        descriptionText === null ? null : (matchAttributeSet(set, descriptionText)?.id ?? null);
      continue;
    }
    // The subtitle class ignores dub lists; every other set reads the title as it is.
    const text = set.id === 'subs' ? stripDubLists(title) : title;
    attributes[set.id] = firstMatchingRule(set.values, text)?.id ?? null;
  }
  return attributes;
}

/** `true` when the profile has at least one criterion that needs the release page (T14.1). */
export function hasDescriptionCriteria(values: ScoringValueSets): boolean {
  return values.sets.some((set) => attributeSource(set) === 'description');
}

/** The id of the subtitle set's fallback value (the last, patternless one): `unknown` by default. */
export function subsFallbackId(values: ScoringValueSets): string {
  const set = attributeSetById(values, 'subs');
  const last = set?.values[set.values.length - 1];
  return last !== undefined && last.patterns.length === 0 ? last.id : 'unknown';
}

/**
 * The subtitle class a **feed category** states, when the title says nothing better.
 *
 * Nyaa's `1_4` (and its `Anime - Raw` label) exists for releases that ship no subtitle track at all,
 * so the category is the release's own statement about subtitles — not an inference from the title.
 * Only the fallback class is upgraded: a title that says `PT-BR` or `Multi-Subs` keeps saying it.
 */
export function categorySubs(
  category: string | null | undefined,
  values: ScoringValueSets,
): string | null {
  if (category === null || category === undefined) return null;
  if (!/\braw\b/i.test(category)) return null;
  return attributeSetById(values, 'subs')?.values.find((rule) => rule.id === 'raw')?.id ?? null;
}

/**
 * `true` when this release is worth one extra request: the cheap title pass left the subtitle class
 * at its fallback ("the title never says"), and the profile has a description criterion to settle it.
 *
 * A title that already says `ptbr`/`multi`/`raw` is not re-read: the description could only confirm
 * what the feed already stated, at one request per row.
 */
export function needsDescription(
  parsed: ParsedRelease,
  values: ScoringValueSets = DEFAULT_VALUE_SETS,
): boolean {
  if (!hasDescriptionCriteria(values)) return false;
  const set = attributeSetById(values, 'subs');
  if (set === undefined) return false;
  const fallback = set.values[set.values.length - 1];
  if (fallback === undefined || fallback.patterns.length > 0) return false;
  return (parsed.attributes?.['subs'] ?? parsed.subs) === fallback.id;
}

/** Both sides of the subtitle-class decision, so the caller can write the settled value back. */
export interface SubsResolution {
  /** The class the title itself stated (before category and page). */
  readonly detected: string;
  /** The class after the category and page rules. */
  readonly subs: string;
}

export interface SubsClassInput {
  readonly attributes: Readonly<Record<string, string | null>>;
  readonly title: string;
  readonly category: string | null;
  readonly page: DescriptionSubtitleVerdict;
  readonly values: ScoringValueSets;
}

/**
 * Settle the subtitle class: the title's own statement first (its dub lists removed), then the feed
 * category (a `Raw` category upgrades only the fallback), then the release page — and the page only
 * when the profile has no description criterion of its own, or the same fact would be priced twice
 * (T15.1).
 */
export function resolveSubsClass(input: SubsClassInput): SubsResolution {
  const fallback = subsFallbackId(input.values);
  const detected = input.attributes['subs'] ?? detectSubs(stripDubLists(input.title), input.values);
  const fromCategory = categorySubs(input.category, input.values);
  const titleSubs = fromCategory !== null && detected === fallback ? fromCategory : detected;
  const subs =
    input.page.subs !== null && titleSubs === fallback && !hasDescriptionCriteria(input.values)
      ? input.page.subs
      : titleSubs;
  return { detected, subs };
}
