/**
 * Episode numbers of a release title: the scrub that removes the tokens which *look* like episode
 * numbers (years, resolutions, bit depths, codecs, channel notation, volume labels) and the ordered
 * pattern cascade that then reads the real candidate.
 *
 * Each pattern of the cascade is its own function so the order stays visible in one list
 * (`EPISODE_PATTERNS`) instead of nested inside one long body; the first pattern that finds a
 * positive episode wins, exactly as the historical single-function version did.
 */

import { EXTENSION_RE } from './tokens.js';

export interface EpisodeResult {
  readonly episodes: number[];
  readonly version: number | null;
}

/** Digits of a regex capture as a number; `0` when the group holds no digits. */
export function captureNumber(match: RegExpExecArray, index: number): number {
  return Number.parseInt(match[index]!, 10) || 0;
}

/** `01-13` → `[1…13]`; a missing/reversed/absurd end collapses to the start (a single episode). */
export function expandRange(start: number, end: number | undefined): number[] {
  if (end === undefined) return [start];
  if (end < start || end - start > 1500) return [start];
  const episodes: number[] = [];
  for (let episode = start; episode <= end; episode += 1) episodes.push(episode);
  return episodes;
}

/**
 * Remove tokens that look like episode numbers but are not, before episode extraction: years,
 * resolutions (`1080p`, `1920x1080`), bit depth/channel counts (`10-bit`, `2ch`), codecs (`x265`),
 * audio channel notation (`AAC 2.0/5.1`, `DDP 5.1`, bare `5.1`), volume/season labels and the
 * number a film marker carries (`Movie 01`). Episode patterns then only see real candidates.
 */
export function scrubForEpisodes(title: string): string {
  return (
    title
      .replace(EXTENSION_RE, ' ')
      // A codec/format token glued to its channel count: `AAC 2.0/5.1`, `AAC2.0`, `DDP 5.1`,
      // `TrueHD 7.1`, `FLAC 2ch`. The decimal is a channel count, never an episode number (T15.1).
      .replace(
        /\b(?:aac|dd\+?p?|e-?ac-?3|dts(?:[- ]?hd)?|flac|opus|truehd|mp3|l?pcm|atmos)\s*\d(?:\.\d)?(?:\s*\/\s*\d(?:\.\d)?)*(?:\s*ch(?:annels?)?)?\b/gi,
        ' ',
      )
      // Channel notation on its own or slash-joined — `2.0`, `5.1`, `7.1`, `2.0/5.1`. A token glued
      // to a letter (`H.264`, `S01.5`) is left alone: `(?<![\w.])` keeps codecs out of it.
      .replace(
        /(?<![\w.])\d{1,2}(?:\.\d)+(?:\s*\/\s*\d{1,2}(?:\.\d)+)*(?:\s*ch(?:annels?)?)?(?![\w.])/g,
        ' ',
      )
      // `AAC2.0`, `DDP5.1`, `DD+5.1`: codec+channel notation whose trailing `0`/`1` is not an episode.
      .replace(/\b(?:aac|ddp|dd|e?ac3|dts|flac|opus|truehd|mp3)\s*\d+(?:[ .]\d+)?\b/gi, ' ')
      .replace(/[_.]/g, ' ')
      .replace(/×/g, 'x')
      .replace(/\b(?:19|20)\d{2}\b/g, ' ')
      .replace(/\b\d{3,4}[pi]\b/gi, ' ')
      .replace(/\b\d+\s*x\s*\d+\b/gi, ' ')
      .replace(/\b\d+\s*[- ]?\s*(?:bit|bits|ch|kbps|mbps|fps)\b/gi, ' ')
      .replace(/\b(?:h\s*\.?\s*26[45]|x\s*26[45]|avc|hevc\d*|av1)\b/gi, ' ')
      // A volume/part/cour label's number names that segment, never an episode (SC-D2).
      .replace(/\b(?:volume|vol\.?|part|cour)\s*\d+\b/gi, ' ')
      // A film's own number (`Movie 01`, `Movie 1`, `Filme 2`) names the film, not TV episode 1
      // (SC-D1 measured titles). The lookahead keeps `Movie 10bit` intact: there the digits belong
      // to the bit depth, and a film word with no number (`01 ~ 26 + Movie`) removes nothing.
      .replace(
        /\b(?:movies?|films?|filmes?|pel[ií]culas?)\b[\s:#-]*(?:no\.?\s*)?\d{1,4}(?![\w])/gi,
        ' ',
      )
      .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season)\b/gi, ' ')
  );
}

/** `01v2` / `E01v2`: the version suffix is glued to the episode, so it needs its own pattern. */
function fromAttachedVersion(text: string): EpisodeResult | null {
  const match = /(?:[^\w]|^|E)(\d{1,4})\s*v\s*(\d{1,2})(?![\w])/i.exec(text);
  if (match === null) return null;
  const episode = captureNumber(match, 1);
  if (episode === 0) return null;
  return { episodes: [episode], version: captureNumber(match, 2) };
}

/** A `start[-end]` capture pair as an episode list, or `null` when the start is not a number. */
function rangeFromMatch(match: RegExpExecArray): EpisodeResult | null {
  const start = captureNumber(match, 1);
  if (start === 0) return null;
  const end = match[2] === undefined ? undefined : captureNumber(match, 2);
  return { episodes: expandRange(start, end), version: null };
}

/** `Show S01E05`, `Show S01E01-E03`. */
function fromSeasonEpisode(text: string): EpisodeResult | null {
  const match = /\bS\d{1,2}\s*E(?:P)?\s*(\d{1,4})(?:\s*[-~]\s*E?(\d{1,4}))?/i.exec(text);
  return match === null ? null : rangeFromMatch(match);
}

/** `Episode 5`, `Ep. 5-6`. */
function fromEpisodeWord(text: string): EpisodeResult | null {
  const match = /\b(?:episode|ep)\.?\s*(\d{1,4})(?:\s*[-~]\s*(\d{1,4}))?/i.exec(text);
  return match === null ? null : rangeFromMatch(match);
}

/** `E05`, `EP05-E06`. */
function fromEpisodeOnly(text: string): EpisodeResult | null {
  const match = /\bE(?:P)?\s*(\d{1,4})(?:\s*[-~]\s*E?(\d{1,4}))?/i.exec(text);
  return match === null ? null : rangeFromMatch(match);
}

/**
 * `01-13`, `01~13`. The start may not follow a word character (`S1 - 03` must not read as 1–3)
 * and the end may not be followed by a digit (`01-13TV全集` is still 01–13).
 */
function fromRange(text: string): EpisodeResult | null {
  const match = /(?<![\w])(\d{1,4})\s*[-~]\s*(\d{1,4})(?!\d)/.exec(text);
  if (match === null) return null;
  const start = captureNumber(match, 1);
  const end = captureNumber(match, 2);
  if (start === 0 || start >= 1900 || end < start) return null;
  return { episodes: expandRange(start, end), version: null };
}

/** A lone `07` — the last resort, after every structured form missed. */
function fromSingle(text: string): EpisodeResult | null {
  const match = /(?<![\w])(\d{1,4})(?![\w])/.exec(text);
  if (match === null) return null;
  const episode = captureNumber(match, 1);
  if (episode === 0) return null;
  return { episodes: [episode], version: null };
}

/** The cascade, in the order the historical single function tried them. */
const EPISODE_PATTERNS: readonly ((text: string) => EpisodeResult | null)[] = [
  fromAttachedVersion,
  fromSeasonEpisode,
  fromEpisodeWord,
  fromEpisodeOnly,
  fromRange,
  fromSingle,
];

export function detectEpisodes(title: string): EpisodeResult {
  const text = scrubForEpisodes(title);
  for (const pattern of EPISODE_PATTERNS) {
    const result = pattern(text);
    if (result !== null) return result;
  }
  return { episodes: [], version: null };
}
