/**
 * The parsed-title shape every consumer shares, kept apart from the parser that fills it.
 *
 * `parse/attributes.ts` needs to name a `ParsedRelease` and `parse.ts` needs to call it, so the type
 * lives here — a leaf that imports only the audio-track type — and the parser re-exports it. No
 * module has to import `../parse.js` back to name the shape it produces.
 */

import type { AudioTrack } from './subs.js';

/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type VideoResolution = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type ReleaseSource = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type VideoCodec = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type SubtitleVerdict = string;

/** Everything the scorer and the UI need to know about one title. */
export interface ParsedRelease {
  /**
   * One entry per set of the value sets the title was parsed with: the id of the first matching
   * rule, the set's fallback value when nothing matched, or `null` when the set has no fallback.
   * A criterion added after T12.1 appears **only** here.
   *
   * Optional only because a `releases.parsed` row stored before T12.1 does not carry it: the
   * scorer then lifts the four aliases into the same shape. `parseRelease` always fills it.
   */
  readonly attributes?: Readonly<Record<string, string | null>>;
  /**
   * @deprecated T12.1 alias of `attributes['resolution']`.
   *
   * The four aliases below exist for the `releases.parsed` JSON rows already stored and for
   * consumers written before T12.1 (`apps/api`, `apps/web`; T12.2/T12.3 migrate them). They mirror
   * the four default sets by id, so a criterion added later never shows up here.
   */
  readonly resolution: VideoResolution | null;
  /** @deprecated T12.1 alias of `attributes['source']`. */
  readonly source: ReleaseSource | null;
  /** @deprecated T12.1 alias of `attributes['codec']`. */
  readonly codec: VideoCodec | null;
  readonly audio: AudioTrack[];
  readonly group: string | null;
  readonly season: number | null;
  readonly episodes: number[];
  readonly isSeasonPack: boolean;
  readonly isBatch: boolean;
  /** `v2` → `2`; absent version → `1`. */
  readonly version: number;
  /** @deprecated T12.1 alias of `attributes['subs']`, with `unknown` when the set is absent. */
  readonly subs: SubtitleVerdict;
  /**
   * `true` when the parse was handed the release page (T14.1), so a `description` criterion could
   * be read at all. Absent on rows stored before T14.1 and on every title-only parse.
   */
  readonly described?: boolean;
  /**
   * What the **release page** stated about subtitles (T15.1), in the same `kind:value` dialect the
   * scorer's `reasons` use: `page_subs:ptbr` (a PT-BR track), `page_subs:multi:fr+es` (two or more
   * languages, no PT-BR) or `page_subs:fr` (a single foreign track, which settles `unknown`).
   *
   * Absent on a title-only parse and on a page that names no subtitle language at all — an unread
   * page and a silent page must not look alike, the same rule `described` already states.
   */
  readonly reasons?: readonly string[];
  /** Deterministic 0..1 heuristic: more parsed fields, higher confidence. */
  readonly confidence: number;
}
