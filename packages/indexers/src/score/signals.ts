/**
 * Reading the release and the profile as plain signals: the attribute map of a stored row, the
 * feed's category language, and the case-insensitive substring/whole-token matches the profile
 * arrays ask for.
 */

import type { ParsedRelease } from '../parse.js';

/** Pre-T12.1 `releases.parsed` rows carry only these aliases; `attributes` is the new map. */
const LEGACY_ATTRIBUTE_IDS = ['subs', 'resolution', 'codec', 'source'] as const;

/**
 * The attribute map of a parsed release. A row stored before T12.1 has no `attributes`, so its four
 * aliases are lifted into the same shape instead of being skipped.
 */
export function attributeMap(parsed: ParsedRelease): Readonly<Record<string, string | null>> {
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

/** Which way the feed's category label says the release is translated. */
export function categoryLanguage(category: string | null): 'english' | 'non_english' | null {
  if (category === null) return null;
  if (/non[-_ ]?english/i.test(category)) return 'non_english';
  if (/english/i.test(category)) return 'english';
  return null;
}

export function matches(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/** The first `rejected` term the title contains, or `null`. */
export function findMatch(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && matches(title, trimmed)) return trimmed;
  }
  return null;
}

/** The first `required` term the title does NOT contain, or `null`. */
export function findMissing(title: string, terms: readonly string[]): string | null {
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed !== '' && !matches(title, trimmed)) return trimmed;
  }
  return null;
}

/** The preferred group the release carries (whole token, case-insensitive), or `null`. */
export function findPreferredGroup(group: string | null, groups: readonly string[]): string | null {
  if (group === null) return null;
  const needle = group.toLowerCase();
  for (const candidate of groups) {
    const trimmed = candidate.trim();
    if (trimmed !== '' && trimmed.toLowerCase() === needle) return trimmed;
  }
  return null;
}
