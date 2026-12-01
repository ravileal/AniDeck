/**
 * Release-title parser: feed title → `ParsedRelease`.
 *
 * The feeds are plain strings and every adapter keeps them verbatim (`RawRelease.title`), so this
 * module is the only place that interprets a title. Nothing here touches the network, the clock or
 * random state: the same title always yields the same object.
 *
 * The subtitle verdict, the resolution, the source and the codec are read from the ordered value
 * sets (`values.ts`, `DEFAULT_VALUE_SETS` by default), because a wrong PT-BR guess is worse than no
 * guess (user rule, plan §6). Since T12.1 every set of `values.sets` contributes one entry to
 * `ParsedRelease.attributes`, in set order; the four historical fields are aliases of that map.
 *
 * | Signal in the title                              | `subs`  |
 * |--------------------------------------------------|---------|
 * | `PT-BR`, `PTBR`, `Português`, `Portuguese`, `Brazilian` | `ptbr`  |
 * | `[Erai-raws]` / `-Erai-raws` (ships multi-subs)   | `multi` |
 * | `Multi-Sub`, `MultiSub`, `MultiSubs`, `SubsPlease`| `multi` |
 * | `[Raw]` / standalone `RAW`                        | `raw`   |
 * | `Eng Sub(s)`, `English Sub`, `[CR]`, `Crunchyroll`| `eng`   |
 * | anything else                                     | `unknown`|
 *
 * `MULTi`, `MULTi-Audio`, `Dual-Audio` and `Multi-Audio` are **audio** tags: they say nothing about
 * subtitles, so they land on `unknown` and `needsDescription` asks the release page (T15.1).
 *
 * `[ToonsHub]` and `[DSNP]` are **not** PT-BR signals on their own: they yield `ptbr` only when the
 * title also carries one of the PT-BR tokens above. `[CR]`/`Crunchyroll` alone is `eng` by design
 * (F2: CR carries no PT-BR track).
 *
 * This file is the assembly: the token, episode, marker, subtitle and description readers each live
 * in `parse/` and are re-exported here so the package's historical imports keep working.
 */

import { DEFAULT_VALUE_SETS, attributeSetById, type ScoringValueSets } from './values.js';
import type { ReleaseDescription } from './description.js';
import { descriptionSearchText, detectAttributes, resolveSubsClass } from './parse/attributes.js';
import {
  descriptionSubtitleVerdict,
  type DescriptionSubtitleVerdict,
} from './parse/description-subs.js';
import { detectEpisodes } from './parse/episodes.js';
import {
  detectSeason,
  detectVersion,
  isBatchRelease,
  isSeasonPack,
} from './parse/release-markers.js';
import { detectAudio } from './parse/subs.js';
import { detectGroup } from './parse/tokens.js';
import type { ParsedRelease } from './parse/types.js';

export { detectGroup } from './parse/tokens.js';
export { detectSubs } from './parse/subs.js';
export type { AudioTrack } from './parse/subs.js';
export type { DescriptionSubtitleVerdict } from './parse/description-subs.js';
export { descriptionSubtitleVerdict } from './parse/description-subs.js';
export {
  descriptionSearchText,
  hasDescriptionCriteria,
  needsDescription,
} from './parse/attributes.js';

export type {
  ParsedRelease,
  ReleaseSource,
  SubtitleVerdict,
  VideoCodec,
  VideoResolution,
} from './parse/types.js';

function computeConfidence(parsed: Omit<ParsedRelease, 'confidence'>): number {
  let confidence = 0.3;
  if (parsed.resolution !== null) confidence += 0.2;
  if (parsed.source !== null) confidence += 0.15;
  if (parsed.codec !== null) confidence += 0.1;
  if (parsed.group !== null) confidence += 0.1;
  if (parsed.episodes.length > 0) confidence += 0.1;
  if (parsed.subs !== 'unknown') confidence += 0.05;
  return Math.round(Math.min(1, confidence) * 100) / 100;
}

/** One of the four T12.1 aliases: `null` when the criterion matched nothing. */
function attributeAlias(
  attributes: Readonly<Record<string, string | null>>,
  id: string,
): string | null {
  return attributes[id] ?? null;
}

/** `v2` when the episode carried it, else the standalone version of the title. */
function resolveVersion(attachedVersion: number | null, title: string): number {
  return attachedVersion ?? detectVersion(title);
}

/** The optional `reasons` key, absent when the page named no subtitle language at all. */
function releaseReasons(page: DescriptionSubtitleVerdict): { reasons?: readonly string[] } {
  return page.reasons.length === 0 ? {} : { reasons: page.reasons };
}

/**
 * Parse one release title — and, when the caller read the release page, its description too.
 *
 * Pure and deterministic: the description is an argument, never a fetch. Without it a description
 * criterion stays `null` (unread), so a title-only parse scores exactly as it did before T14.1.
 */
export function parseRelease(
  title: string,
  values: ScoringValueSets = DEFAULT_VALUE_SETS,
  category: string | null = null,
  description: ReleaseDescription | null = null,
): ParsedRelease {
  const text = title.replace(/_/g, ' ').replace(/×/g, 'x');
  const { episodes, version: attachedVersion } = detectEpisodes(title);
  const attributes = detectAttributes(values, text, descriptionSearchText(description));
  const page = descriptionSubtitleVerdict(description);
  // A raw feed says "no subtitles" where the title says nothing: let the gate see it (T13.5).
  const { detected, subs } = resolveSubsClass({ attributes, title: text, category, page, values });
  if (subs !== detected) attributes['subs'] = subs;
  const saysPtbr = subs === attributeSetById(values, 'subs')?.values[0]?.id;

  const base: Omit<ParsedRelease, 'confidence'> = {
    attributes,
    resolution: attributeAlias(attributes, 'resolution'),
    source: attributeAlias(attributes, 'source'),
    codec: attributeAlias(attributes, 'codec'),
    audio: detectAudio(text, saysPtbr),
    group: detectGroup(title),
    season: detectSeason(text),
    episodes,
    isSeasonPack: isSeasonPack(episodes, text),
    isBatch: isBatchRelease(text, episodes),
    version: resolveVersion(attachedVersion, text),
    subs,
    described: descriptionSearchText(description) !== null,
    ...releaseReasons(page),
  };

  return { ...base, confidence: computeConfidence(base) };
}
