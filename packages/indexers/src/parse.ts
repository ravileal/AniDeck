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
 * The patterns in the sets are tested against the raw title (brackets intact); only the normalised
 * `title-match.ts` view drops `[CR]`/`[Raw]`.
 *
 * Group detection is deliberately conservative: only a leading `[Group]` / `【Group】` token or a
 * trailing `-GROUP` suffix can name a group. A title word is never promoted to a group, and known
 * technical tokens (`[1080p]`, `[BD]`, `[Multi-Subs]`, …) are skipped.
 */

import {
  DEFAULT_VALUE_SETS,
  attributeSetById,
  attributeSource,
  firstMatchingRule,
  matchAttributeSet,
  type ScoringValueSets,
} from './values.js';
import type { ReleaseDescription } from './description.js';

/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type VideoResolution = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type ReleaseSource = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type VideoCodec = string;
/** @deprecated Attribute ids are data now; kept as a string alias for existing imports. */
export type SubtitleVerdict = string;
export type AudioTrack = 'jpn' | 'eng' | 'ptbr' | 'multi';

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

const EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|webm|ts|zip|rar|7z|torrent)$/i;

/** Technical tokens that must never become a group name. */
const TECHNICAL_TOKEN_RE =
  /^(?:s\d{1,2}(?:e\d{1,4})?|\d{1,4}v\d{1,2}|\d{3,4}[pi]|\d+(?:bit|bits|ch)|hi10p?|av1|h\.?26[45]|hevc\d*|x26[45]|avc|aac\d*|flac|opus|ac3|eac3|dts|mp3|truehd|ddp?\d*|bd|bdrip|bdremux|blu-?ray|bdmv|web|webrip|web-?dl|webdl|tv|tvrip|hdtv|dvd|dvdrip|dvd5|dvd9|pt-?br|ptbr|multi(?:-?(?:subs?|audio))?|dual(?:-?audio)?|audio|eng(?:lish)?|jpn|japanese|raw|sub(?:s|bed)?|dub(?:bed)?)$/i;

function isTechnicalToken(token: string): boolean {
  const trimmed = token.trim();
  if (trimmed === '' || /^\d+$/.test(trimmed)) return true;
  return TECHNICAL_TOKEN_RE.test(trimmed);
}

/**
 * Leading `[Group]`/`【Group】`, else a conservative `-GROUP` suffix. A leading technical bracket
 * (`[1080p]`, `[BD]`, …) is skipped instead of being mistaken for a group.
 */
export function detectGroup(title: string): string | null {
  const leading = /^\s*(?:\[|【)([^\]】]+)(?:\]|】)/.exec(title);
  if (leading !== null) {
    const token = leading[1]!.trim();
    if (!isTechnicalToken(token)) return token;
  }

  const stem = title.replace(EXTENSION_RE, '').trim();
  // A suffix may be preceded by whitespace/bracket, or glued to a codec token (`x265-KAF`) — the
  // digit guard keeps `WEB-DL` and `Dual-Audio` out of group detection.
  const suffix = /(?:^|[\s\])】]|\d)\s?-\s?([A-Za-z0-9][A-Za-z0-9._+-]*)\s*$/.exec(stem);
  if (suffix === null) return null;

  const token = suffix[1]!;
  // A group suffix carries a shape a plain title word does not: an upper-case run, a digit or a
  // separator (`Erai-raws`, `SubsPlease`, `DBD-Raws`). Lower-case dictionary words are rejected.
  const looksLikeGroup = /[A-Z0-9+_-]/.test(token) && !/^v\d+$/i.test(token);
  if (token.length < 2 || isTechnicalToken(token) || !looksLikeGroup) return null;
  return token;
}

/**
 * The text a description criterion is matched against: the page's description plus the names of the
 * files it lists, because `[Group] Show - 01.ptbr.ass` states the language as plainly as the prose.
 */
export function descriptionSearchText(description: ReleaseDescription | null): string | null {
  if (description === null) return null;
  const parts = [description.text, ...description.files];
  return parts.join('\n').trim();
}

/**
 * A parenthetical list of **dub** tracks: `(English, 汉语, … Tiếng Việt Dubs)`. It names the audio
 * tracks a release carries, so it is not evidence about subtitles — reading `Português` out of it
 * would price a Portuguese *dub* as a Portuguese *subtitle* (the AUTISM remux of T15.1's
 * measurement).
 */
const DUB_LIST_RE = /[（(][^()（）]*\b(?:dubs?|doblajes?|dublagem)\s*[)）]/gi;

/** The title with its dub lists removed, for the subtitle class only. */
export function stripDubLists(title: string): string {
  return title.replace(DUB_LIST_RE, ' ');
}

/**
 * One entry per set: the id of the value the criterion carries.
 *
 * A `title` criterion reads the raw feed title; a `description` criterion reads the page text and
 * stays `null` when no page was read — an unread description must never look like a description that
 * said "nothing", or the fallback would silently price every release. A patternless (and tokenless)
 * last value is the set's fallback, so it fills the entry when nothing matched.
 */
function detectAttributes(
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

function detectAudio(title: string, saysPtbr: boolean): AudioTrack[] {
  const tracks = new Set<AudioTrack>();
  const dual = /\bdual\s*[- ]?\s*(?:a|á)udio\b/i.test(title);
  const multi = /\bmulti\s*[- ]?\s*(?:a|á)udio\b/i.test(title);

  if (multi) {
    tracks.add('multi');
  } else if (dual) {
    tracks.add('jpn');
    tracks.add(saysPtbr ? 'ptbr' : 'eng');
  }

  if (/\b(?:jpn|japanese|jap)\b/i.test(title)) tracks.add('jpn');
  if (/\bdublado\b|\bdublagem\b|[aáAÁ]udio\s*pt[- ]?br\b|\bpt[- ]?br\s*dub/i.test(title)) {
    tracks.add('ptbr');
  }
  if (/\beng(?:lish)?\s*dub\b|\beng(?:lish)?\s*[- ]?\s*(?:audio)\b/i.test(title)) tracks.add('eng');
  if (
    !dual &&
    /\beng(?:lish)?\b(?!\s*[- ]?\s*sub)/i.test(title) &&
    !/\beng(?:lish)?\s*sub/i.test(title)
  ) {
    tracks.add('eng');
  }

  const order: readonly AudioTrack[] = ['jpn', 'eng', 'ptbr', 'multi'];
  return order.filter((track) => tracks.has(track));
}

/** First matching subtitle rule, or `unknown` when the set has no fallback (or is absent). */
export function detectSubs(
  title: string,
  values: ScoringValueSets = DEFAULT_VALUE_SETS,
): SubtitleVerdict {
  const set = attributeSetById(values, 'subs');
  if (set === undefined) return 'unknown';
  return firstMatchingRule(set.values, title)?.id ?? 'unknown';
}

function detectSeason(title: string): number | null {
  const seasonEpisode = /\bS(\d{1,2})\s*E(?:P)?\s*\d{1,4}/i.exec(title);
  if (seasonEpisode !== null) return count(seasonEpisode, 1);
  // `S01` and the versioned `S01v2` (a re-upload of the whole cour) both name a season.
  const short = /\bS(\d{1,2})(?:v\d{1,2})?(?![\dA-Za-z])/i.exec(title);
  if (short !== null) return count(short, 1);
  const word = /\bseason\s*(\d{1,2})\b/i.exec(title);
  if (word !== null) return count(word, 1);
  const ordinal = /\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i.exec(title);
  if (ordinal !== null) return count(ordinal, 1);
  return null;
}

/** Digits of a regex capture as a number; `0` when the group holds no digits. */
function count(match: RegExpExecArray, index: number): number {
  return Number.parseInt(match[index]!, 10) || 0;
}

/**
 * Remove tokens that look like episode numbers but are not, before episode extraction: years,
 * resolutions (`1080p`, `1920x1080`), bit depth/channel counts (`10-bit`, `2ch`), codecs (`x265`),
 * audio channel notation (`AAC 2.0/5.1`, `DDP 5.1`, bare `5.1`) and volume/season labels. Episode
 * patterns then only see real candidates.
 */
function scrubForEpisodes(title: string): string {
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
      .replace(/\b(?:volume|vol\.?)\s*\d+\b/gi, ' ')
      .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season)\b/gi, ' ')
  );
}

interface EpisodeResult {
  readonly episodes: number[];
  readonly version: number | null;
}

function expandRange(start: number, end: number | undefined): number[] {
  if (end === undefined) return [start];
  if (end < start || end - start > 1500) return [start];
  const episodes: number[] = [];
  for (let episode = start; episode <= end; episode += 1) episodes.push(episode);
  return episodes;
}

function detectEpisodes(title: string): EpisodeResult {
  const text = scrubForEpisodes(title);

  // `01v2` / `E01v2`: the version suffix is glued to the episode, so it needs its own pattern.
  const attached = /(?:[^\w]|^|E)(\d{1,4})\s*v\s*(\d{1,2})(?![\w])/i.exec(text);
  if (attached !== null) {
    const episode = count(attached, 1);
    if (episode > 0) return { episodes: [episode], version: count(attached, 2) };
  }

  const seasonEpisode = /\bS\d{1,2}\s*E(?:P)?\s*(\d{1,4})(?:\s*[-~]\s*E?(\d{1,4}))?/i.exec(text);
  if (seasonEpisode !== null) {
    const start = count(seasonEpisode, 1);
    if (start > 0) {
      const end = seasonEpisode[2] === undefined ? undefined : count(seasonEpisode, 2);
      return { episodes: expandRange(start, end), version: null };
    }
  }

  const word = /\b(?:episode|ep)\.?\s*(\d{1,4})(?:\s*[-~]\s*(\d{1,4}))?/i.exec(text);
  if (word !== null) {
    const start = count(word, 1);
    if (start > 0) {
      const end = word[2] === undefined ? undefined : count(word, 2);
      return { episodes: expandRange(start, end), version: null };
    }
  }

  const eOnly = /\bE(?:P)?\s*(\d{1,4})(?:\s*[-~]\s*E?(\d{1,4}))?/i.exec(text);
  if (eOnly !== null) {
    const start = count(eOnly, 1);
    if (start > 0) {
      const end = eOnly[2] === undefined ? undefined : count(eOnly, 2);
      return { episodes: expandRange(start, end), version: null };
    }
  }

  // `01-13`, `01~13`. The start may not follow a word character (`S1 - 03` must not read as 1–3)
  // and the end may not be followed by a digit (`01-13TV全集` is still 01–13).
  const range = /(?<![\w])(\d{1,4})\s*[-~]\s*(\d{1,4})(?!\d)/.exec(text);
  if (range !== null) {
    const start = count(range, 1);
    const end = count(range, 2);
    if (start > 0 && start < 1900 && end >= start) {
      return { episodes: expandRange(start, end), version: null };
    }
  }

  const single = /(?<![\w])(\d{1,4})(?![\w])/.exec(text);
  if (single !== null) {
    const episode = count(single, 1);
    if (episode > 0) return { episodes: [episode], version: null };
  }

  return { episodes: [], version: null };
}

function detectVersion(title: string): number {
  const attached = /(?<=\d)v(\d{1,2})(?![\w])/i.exec(title);
  if (attached !== null) return count(attached, 1) || 1;
  const prefixed = /(?<![A-Za-z0-9])v(\d{1,2})(?![\w])/i.exec(title);
  if (prefixed !== null) return count(prefixed, 1) || 1;
  const word = /\b(?:ver(?:sion)?\.?\s*)(\d{1,2})(?![\w])/i.exec(title);
  if (word !== null) return count(word, 1) || 1;
  return 1;
}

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

/** The id of the subtitle set's fallback value (the last, patternless one): `unknown` by default. */
const subsFallbackId = (values: ScoringValueSets): string => {
  const set = attributeSetById(values, 'subs');
  const last = set?.values[set.values.length - 1];
  return last !== undefined && last.patterns.length === 0 ? last.id : 'unknown';
};

/**
 * The subtitle class a **feed category** states, when the title says nothing better.
 *
 * Nyaa's `1_4` (and its `Anime - Raw` label) exists for releases that ship no subtitle track at all,
 * so the category is the release's own statement about subtitles — not an inference from the title.
 * Only the fallback class is upgraded: a title that says `PT-BR` or `Multi-Subs` keeps saying it.
 */
const categorySubs = (
  category: string | null | undefined,
  values: ScoringValueSets,
): string | null => {
  if (category === null || category === undefined) return null;
  if (!/\braw\b/i.test(category)) return null;
  const raw = attributeSetById(values, 'subs')?.values.find((rule) => rule.id === 'raw');
  return raw?.id ?? null;
};

/**
 * A language a release page can name, in prose and — for a `*.ptbr.ass` file name — as a token.
 *
 * `prose` holds the words a release note uses for the language; `file` holds the short markers scene
 * releases put in a subtitle file's stem (`01.ptbr.ass`, `01.en.srt`). They are separate on purpose:
 * `de`, `es` and `it` are ordinary words in Portuguese/French prose, so a two-letter marker is only
 * read out of a *file name*, never out of a sentence. Both are compiled once, at module load.
 * `token` is the `file` vocabulary as a whole word, for a bracketed separator (`[POR-BR]`, `[ENG]`).
 */
interface SubtitleLanguageMark {
  readonly code: string;
  /** A language word standing alone in a sentence (`Français`, `português`, `VOSTFR`). */
  readonly prose: RegExp;
  /** A marker between the separators of a file stem (`01.ptbr.ass`). */
  readonly file: RegExp;
  /** The whole `file` vocabulary, anchored: one bracketed token (`[POR-BR]`, `[ENG]`). */
  readonly token: RegExp;
}

const LANGUAGE_BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}])';
const LANGUAGE_BOUNDARY_AFTER = '(?![\\p{L}\\p{N}])';

function languageMark(
  code: string,
  prose: readonly string[],
  file: readonly string[],
): SubtitleLanguageMark {
  return {
    code,
    // Unicode-aware boundaries: `pt` must not match inside `script`, and `Русский` must still match
    // after a space (an ASCII `\\b` sees a non-word character on both sides and never matches).
    prose: new RegExp(
      `${LANGUAGE_BOUNDARY_BEFORE}(?:${prose.join('|')})${LANGUAGE_BOUNDARY_AFTER}`,
      'iu',
    ),
    file: new RegExp(`(?:^|[._-])(?:${file.join('|')})(?:[._-]|$)`, 'i'),
    token: new RegExp(`^(?:${file.join('|')})$`, 'i'),
  };
}

const SUBTITLE_LANGUAGE_MARKS: readonly SubtitleLanguageMark[] = [
  languageMark(
    'pt',
    ['por[- ]?br', 'pt[- ]?br', 'ptbr', 'pt', 'portugu[eê]s', 'portuguese', 'brazilian'],
    ['por[- ]?br', 'pt[- ]?br', 'ptbr', 'pt', 'pob', 'por'],
  ),
  languageMark('en', ['english', 'ingl[eê]s'], ['eng', 'en', 'enus', 'engus']),
  languageMark('fr', ['fran[cç]ais', 'french', 'vostfr', 'vff?'], ['fr', 'fre', 'fra']),
  languageMark(
    'es',
    ['espa[ñn]ol', 'spanish', 'castellano', 'latino'],
    ['es', 'spa', 'esp', 'lat'],
  ),
  languageMark('de', ['deutsch', 'german', 'alem[ãa]o'], ['de', 'ger', 'deu']),
  languageMark('it', ['italiano', 'italian'], ['it', 'ita']),
  languageMark('ja', ['japanese', 'japon[eê]s', '日本語'], ['ja', 'jp', 'jpn']),
  languageMark(
    'zh',
    ['chinese', 'chin[eê]s', '中文', '简', '繁'],
    ['zh', 'chi', 'chs', 'cht', 'zho'],
  ),
  languageMark('ko', ['korean', 'coreano', '한국어'], ['ko', 'kor']),
  languageMark('ru', ['russian', 'russo', 'русский'], ['ru', 'rus']),
  languageMark('th', ['thai', 'tailand[eê]s', 'ภาษาไทย'], ['th', 'tha']),
  languageMark('hi', ['hindi', 'हिंदी'], ['hi', 'hin']),
  languageMark('id', ['indonesian', 'indon[eé]sio', 'bahasa indonesia'], ['id', 'ind']),
  languageMark('vi', ['vietnamese', 'vietnamita', 'tiếng việt'], ['vi', 'vie']),
];

/** A line of prose that is talking about subtitle tracks (`Sous-titres :`, `Legendas:`, `字幕`). */
const SUBTITLE_CONTEXT_RE =
  /sous[- ]?titres?|sous[- ]?titr|subt[ií]tulos?|subtitul|legendas?|subtitles?|\bsubs?\b|\bvostfr\b|softsub|hardsub|субтитр|untertitel|sottotitoli|字幕/i;

/** A file name that carries a subtitle track (`… - 01.ptbr.ass`, `… .srt`). */
const SUBTITLE_FILE_RE = /\.(?:ass|ssa|srt|sup|vtt)$/i;

/**
 * A MediaInfo track header, alone on its line: `Text`, `Text #1`, `Video`, `Audio #2`, `Menu`.
 *
 * MediaInfo prints one block per stream, each introduced by its kind (`Video`, `Audio`, `Text`) and
 * an optional `#<n>`. A `Text` block is a subtitle track; the other kinds must not contribute a
 * language, because `Language : Japanese` under `Audio` names the audio track.
 */
const MEDIAINFO_TRACK_HEADER_RE = /^\s*(Video|Audio|Text|Menu)(?:\s*#\s*\d+)?\s*$/i;

/** A line that closes a MediaInfo dump (`[Mediainfo]`, `Chapters:`). */
const MEDIAINFO_END_RE = /^\s*(?:\[\s*media\s*info\s*\]|chapters?)\b/i;

/** The `Language : <name>` field inside a MediaInfo track block. */
const MEDIAINFO_LANGUAGE_RE = /^\s*Language\s*:\s*(.+?)\s*$/i;

/**
 * A line that names another **field** of the release page: `Video Info:`, `Audio Info:`, `Chapters:`,
 * `Duration:`, `Codec Audio :`. Such a line ends a subtitle section (T18.4) — the language lines
 * under `Audio Info:` are audio tracks, never subtitle claims.
 *
 * The label is short and colon-terminated, so a prose sentence is not a header. Brackets, parentheses
 * and slashes are excluded from the label on purpose: a markdown link (`[English](https://…)`) is a
 * language line, not a field, and `🎧 MULTi VF/VOSTFR` is a tag line.
 */
const SECTION_HEADER_RE =
  /^\s*(?:[-*+•>]\s*)?[*`_~]*\s*[^\s:()[\]{}/*_`~][^:()[\]{}/*_`\n]{0,38}?\s*[*`_~]*\s*:/u;

/**
 * What ends a clause: a subtitle claim is read per **clause**, not per line (T17.3). ` and ` joins a
 * list (`Portuguese and Spanish subtitles`), so each half stays its own clause.
 */
const SUBTITLE_CLAUSE_SPLIT_RE = /\s*\|\s*|[,;.]|\s+and\s+/i;

/**
 * A bracketed group a release page uses as a language separator (`[ENG][POR-BR]`). The brackets are
 * a separator, not a word: only a group that is *entirely* a language marker counts (T18.5).
 */
const BRACKET_GROUP_RE = /\[([^[\]]{1,40})\]/g;

/** A region suffix a bracketed language token may carry (`POR-BR`, `SPA-LA`, `ENG-US`). */
const LANGUAGE_REGION_SUFFIX_RE = /[-_ ](?:br|la|us|es)$/i;

/** A word a page uses for an audio track (`English audio`, `dual-audio`, `dublado`). */
const AUDIO_TRACK_RE = new RegExp(
  `${LANGUAGE_BOUNDARY_BEFORE}(?:[aá]udios?|dublado|dublagem)${LANGUAGE_BOUNDARY_AFTER}`,
  'iu',
);

/** How close a language must sit to the audio word that qualifies it (`English 5.1 audio`). */
const AUDIO_TRACK_GAP = 5;

/** How far back an audio word governs a language it introduces (`audio … Japanese`). */
const AUDIO_TRACK_WINDOW = 28;

/** What the page said about subtitles: a class to apply, plus the evidence lines naming it. */
export interface DescriptionSubtitleVerdict {
  /** `ptbr`, `multi` (two or more languages, no PT), `unknown` (one foreign track) or `null`. */
  readonly subs: string | null;
  /** `page_subs:…` lines; empty when the page names no subtitle language. */
  readonly reasons: string[];
}

/**
 * Read the subtitle languages a release page declares (T15.1).
 *
 * Only **subtitle context** counts: a line that mentions subtitles at all — or a line that sits under
 * a line mentioning them (T18.4) — and file names with a subtitle extension. That split is the whole
 * point of the rule — the measured KAF page says `🎧 MULTi VF/VOSTFR` and `💬 Sous-titres :
 * Français`, and a release that only lists its *audio* languages must not be priced as a subtitle
 * claim. The claim is read per **clause** (T17.3): a dual-audio sentence that ends in `… an
 * accompanying signs & songs subtitle track` names its audio tracks in English and Japanese, and the
 * only subtitle track it mentions is the one it does not name a language for.
 *
 * The page is read as a **section** too (T18.4): a header such as `Subtitles Info:` or `Legendas:`
 * governs the language-only lines under it, so one language per line still lists every track; the
 * section ends at the next field header (`Audio Info:`, `Video Info:`, `Chapters:`, `Duration:`) and
 * at the end of the description. A bracketed group *inside* such a clause is a language separator,
 * not a word (T18.5): `Subtitles: [ENG][POR-BR]` lists English and Portuguese, while `[1080p]` and
 * `[Multi-Sub]` are not languages.
 *
 * **A Portuguese audio track is a language signal too.** The subtitle rule above keeps an audio
 * language out of the *subtitle* claim, and that part stands: `English audio, Portuguese subtitles`
 * is one subtitle language. But a page that lists `Portuguese (Brazilian)` under `Audios:` names
 * Portuguese all the same — the track exists, it is just dubbed — and for a PT-BR viewer that is a
 * better release, not a worse one. So an audio language counts **only when it is Portuguese**: it
 * answers `ptbr` with a `page_audio:ptbr` reason and never adds a foreign code, so
 * `Subtitles: ES/EN` + `Audios: … Portuguese` no longer reads as a page without Portuguese, while
 * `Audios: Japanese, English` alone still answers `null` (measured: Nyaa 1699773, `[Multi-Dub]`).
 *
 * Deterministic and pure; `null` when the page names no language at all (an unread page and a silent
 * page stay distinguishable: the first has no description, the second has an empty `reasons`).
 */
export function descriptionSubtitleVerdict(
  description: ReleaseDescription | null,
): DescriptionSubtitleVerdict {
  if (description === null) return { subs: null, reasons: [] };

  /** One place a language mark stands in a clause, with the span it occupies. */
  type Occurrence = { readonly code: string; readonly from: number; readonly to: number };

  const codes: string[] = [];
  /** `true` once an audio track (or an audio section) names Portuguese. */
  let audioPtbr = false;
  /** `true` once a MediaInfo `Text` block names English, so the reason names the class. */
  let mediainfoEnglish = false;
  const add = (code: string): void => {
    if (!codes.includes(code)) codes.push(code);
  };

  /**
   * The language a MediaInfo track block states on its own `Language :` line. The field's value is
   * read through the same {@link SUBTITLE_LANGUAGE_MARKS} vocabulary as every other claim, so
   * `English` → `en` and `Japanese` → `ja`; a bare ISO marker (`en`, `pt-BR`) is the file-name
   * vocabulary, which is already anchored for exactly that shape.
   */
  const readTrackLanguage = (value: string): void => {
    const trimmed = value.trim();
    for (const mark of SUBTITLE_LANGUAGE_MARKS) {
      if (
        mark.prose.test(trimmed) ||
        mark.token.test(trimmed.replace(LANGUAGE_REGION_SUFFIX_RE, ''))
      ) {
        if (mark.code === 'en') mediainfoEnglish = true;
        add(mark.code);
      }
    }
  };

  /** Every language mark a clause states. */
  const occurrencesIn = (clause: string): Occurrence[] => {
    const occurrences: Occurrence[] = [];
    for (const mark of SUBTITLE_LANGUAGE_MARKS) {
      for (const match of clause.matchAll(new RegExp(mark.prose.source, `${mark.prose.flags}g`))) {
        const from = match.index ?? 0;
        occurrences.push({ code: mark.code, from, to: from + match[0].length });
      }
      // A bracketed token is a language only as a whole (`[POR-BR]` yes, `[Multi-Sub]` no), and
      // only inside a clause that claims (T18.5) — the caller consumes occurrences that way.
      for (const match of clause.matchAll(BRACKET_GROUP_RE)) {
        const token = match[1]!.trim().replace(LANGUAGE_REGION_SUFFIX_RE, '');
        if (!mark.token.test(token)) continue;
        const from = match.index ?? 0;
        occurrences.push({ code: mark.code, from, to: from + match[0].length });
      }
    }
    return occurrences;
  };

  /**
   * `true` when a mark names an **audio** track: right before the word that qualifies it (`English
   * audio`, `Português dublado`), or after an audio word that governs the phrase (`audio … Japanese`).
   * A mark that runs into a subtitle word stays a subtitle mark, even with audio mentioned nearby
   * (`Japanese audio with English subtitles`).
   */
  const namesAudio = (clause: string, occurrence: Occurrence): boolean => {
    const after = clause.slice(occurrence.to);
    const audio = AUDIO_TRACK_RE.exec(after);
    if (audio !== null && audio.index <= AUDIO_TRACK_GAP) return true;
    const subtitle = SUBTITLE_CONTEXT_RE.exec(after);
    if (subtitle !== null && subtitle.index <= AUDIO_TRACK_GAP) return false;
    return AUDIO_TRACK_RE.test(clause.slice(Math.max(0, occurrence.from - AUDIO_TRACK_WINDOW)));
  };

  /** `true` when a clause is nothing but a language (`Portuguese`, ` Portuguese (BR)`). */
  const bareLanguage = (clause: string, occurrences: readonly Occurrence[]): boolean => {
    if (occurrences.length === 0) return false;
    let rest = '';
    let cursor = 0;
    for (const occurrence of [...occurrences].sort((left, right) => left.from - right.from)) {
      rest += `${clause.slice(cursor, occurrence.from)} `;
      cursor = occurrence.to;
    }
    rest += clause.slice(cursor);
    return !/[\p{L}\p{N}]/u.test(rest.replace(/\([^)]*\)/g, ' '));
  };

  /**
   * Read one line as a claim. The clause split of T17.3 decides which half of the line owns a
   * language; `section` says the line sits under a subtitle header, so every clause of it claims
   * (T18.4) — the per-track annotations of `**English** (NF_English), ASS` included.
   */
  const readLine = (line: string, section: boolean): void => {
    let inherited = false;
    let previous: { clause: string; occurrences: Occurrence[]; audio: boolean } | undefined;
    for (const clause of line.split(SUBTITLE_CLAUSE_SPLIT_RE)) {
      const occurrences = occurrencesIn(clause);
      const audio = AUDIO_TRACK_RE.test(clause);
      const keyword = SUBTITLE_CONTEXT_RE.test(clause);
      // A list reads `Subtitles: English, Portuguese` with the keyword leading: a clause without one
      // continues the claim of the clause before it, until an audio clause ends the run.
      const claims: boolean = section || keyword || inherited;
      if (claims) {
        const sources = [{ clause, occurrences }];
        // …and `Portuguese and Spanish subtitles` with the keyword trailing: a bare language right
        // before a claiming clause shares that claim, unless the clause names an audio track.
        if (
          !section &&
          keyword &&
          previous !== undefined &&
          !previous.audio &&
          bareLanguage(previous.clause, previous.occurrences)
        ) {
          sources.unshift(previous);
        }
        for (const source of sources) {
          for (const occurrence of source.occurrences) {
            // An audio track never adds a subtitle language, but a Portuguese one still names the
            // language the release carries: a dubbed PT-BR track is a PT-BR release.
            if (namesAudio(source.clause, occurrence)) {
              if (occurrence.code === 'pt') audioPtbr = true;
              continue;
            }
            add(occurrence.code);
          }
        }
      }
      inherited = claims && !audio;
      previous = { clause, occurrences, audio };
    }
  };

  /**
   * `true` when a line names Portuguese in an audio position. Only a line that is a **list of
   * tracks** counts, so a Portuguese synopsis under an `Audios:` header stays prose, not a track.
   */
  const readAudioLine = (line: string): void => {
    const occurrences = occurrencesIn(line);
    if (!bareLanguage(line, occurrences)) return;
    if (occurrences.some((occurrence) => occurrence.code === 'pt')) audioPtbr = true;
  };

  /**
   * `true` when a mark is tied to an audio word outside any subtitle claim (`Português dublado`).
   * The qualification is the strict one `namesAudio` already applies, so a Portuguese sentence that
   * merely sits near the word "áudio" is not a track.
   */
  const readAudioProse = (line: string): void => {
    for (const clause of line.split(SUBTITLE_CLAUSE_SPLIT_RE)) {
      for (const occurrence of occurrencesIn(clause)) {
        if (occurrence.code === 'pt' && namesAudio(clause, occurrence)) audioPtbr = true;
      }
    }
  };

  let subtitleSection = false;
  let audioSection = false;
  /** The MediaInfo block the current line belongs to (`Text` is the only one read). */
  type MediaInfoBlock = 'video' | 'audio' | 'text' | 'menu';
  let trackBlock: MediaInfoBlock | null = null;
  for (const line of description.text.split('\n')) {
    // A MediaInfo dump is read as blocks, not as a subtitle section: only a `Text` block's own
    // `Language :` field is subtitle evidence. Track fields (`Title :`, `Format :`, `Default :`, …)
    // stay inside the block; the next track header or the dump's closing line ends it.
    const trackHeader = MEDIAINFO_TRACK_HEADER_RE.exec(line);
    if (trackHeader !== null) {
      trackBlock = trackHeader[1]!.toLowerCase() as MediaInfoBlock;
      subtitleSection = false;
      audioSection = false;
      continue;
    }
    if (MEDIAINFO_END_RE.test(line)) {
      trackBlock = null;
      subtitleSection = false;
      audioSection = false;
      continue;
    }
    if (trackBlock !== null) {
      if (trackBlock === 'text') {
        const language = MEDIAINFO_LANGUAGE_RE.exec(line);
        if (language !== null) readTrackLanguage(language[1]!);
      }
      continue;
    }

    const subtitleContext = SUBTITLE_CONTEXT_RE.test(line);
    // Another field's header closes the section. A header that names **audio** (`Audios:`,
    // `Audio Info:`) opens an audio section of its own: its language list names tracks, never
    // subtitle claims, and only Portuguese is read out of it.
    if (!subtitleContext && SECTION_HEADER_RE.test(line)) {
      subtitleSection = false;
      const colon = line.indexOf(':');
      audioSection = AUDIO_TRACK_RE.test(line.slice(0, colon));
      if (audioSection) readAudioLine(line.slice(colon + 1));
      continue;
    }
    if (subtitleContext) {
      readLine(line, subtitleSection);
      // The header itself governs the lines under it (T18.4), so `Subtitles Info:` alone followed by
      // one language per line names every track it lists.
      subtitleSection = true;
      audioSection = false;
      continue;
    }
    if (subtitleSection) {
      readLine(line, true);
      continue;
    }
    if (audioSection) {
      readAudioLine(line);
      continue;
    }
    readAudioProse(line);
  }

  for (const file of description.files) {
    if (!SUBTITLE_FILE_RE.test(file)) continue;
    const stem = file.replace(SUBTITLE_FILE_RE, '');
    for (const mark of SUBTITLE_LANGUAGE_MARKS) {
      if (mark.file.test(stem)) add(mark.code);
    }
  }

  const subtitleReasons: string[] =
    codes.length === 0
      ? []
      : codes.includes('pt')
        ? ['page_subs:ptbr']
        : codes.length > 1
          ? [`page_subs:multi:${codes.join('+')}`]
          : [`page_subs:${codes[0] === 'en' && mediainfoEnglish ? 'eng' : codes[0]!}`];

  // Portuguese audio answers the question the subtitle claim answers, so it settles the class as
  // `ptbr` on its own; the subtitle evidence, when the page also lists one, still rides in the
  // reasons. A page with no Portuguese at all keeps the subtitle rule exactly as it was.
  if (audioPtbr) return { subs: 'ptbr', reasons: [...subtitleReasons, 'page_audio:ptbr'] };
  if (codes.length === 0) return { subs: null, reasons: [] };
  if (codes.includes('pt')) return { subs: 'ptbr', reasons: subtitleReasons };
  if (codes.length > 1) return { subs: 'multi', reasons: subtitleReasons };
  // One foreign track is not a PT-BR track and not "multi". English is a class of its own: a page
  // that names exactly one English subtitle track settles `eng`; any other single language stays
  // `unknown`, with the reason naming the language that settled it.
  return { subs: codes[0] === 'en' ? 'eng' : 'unknown', reasons: subtitleReasons };
}

/**
 * Words that name something **shorter than a season**, so a title carrying one stays unnumbered
 * and non-pack even when it names no episode (T9.8):
 *
 * - a film: `Movie`, `Filme`/`Filmes`, `Le Film`, `Película`, the `劇場版`/`Gekijouban` prefix;
 * - an OVA/OAD/ONA, a special (`Special`, `Especial`, `特別編`, `番外編`, `SP`), a recap
 *   (`Recap`, `総集編`) — a handful of files at most, never a cour;
 * - a creditless opening/ending or a promo (`NCOP`, `NCED`, `Creditless`, `PV`, `Trailer`,
 *   `Teaser`) — minutes of video.
 *
 * Why each boundary looks the way it does:
 * - `movie`/`film` are matched as whole words, so `Movies` (the plural token) is listed instead of
 *   being read out of a longer word, and `[Multi-Sub]`'s `Sub` never matches anything here.
 * - `SP` is the dangerous one: as a plain substring it would fire on `Spy x Family`, `Spoilers`,
 *   `[SubsPlease]` and any code glued to it (`SP1`). The lookarounds demand a non-letter, non-digit
 *   on both sides, so `SP` only counts as its own token — and they are Unicode-aware on purpose,
 *   because a JS `\b` is ASCII-only and would mis-read a marker next to `é` or `総`.
 * - Japanese markers are matched by their own characters, so no word boundary is involved.
 *
 * Not in the set on purpose: `-hen`/`編` (an arc suffix, not a format: `Kanketsu-hen` is a film only
 * because the title also says `Movie`), and a `Picture Drama`/`Omake` bonus is too rare a spelling
 * to justify another token.
 */
const NON_SEASON_MARKER_RE = new RegExp(
  [
    // A film.
    '(?<![\\p{L}])(?:movies?|filmes?|films?|pel[ií]culas?|gekijouban|劇場版)(?![\\p{L}])',
    // A short-form release: OVA/OAD/ONA, a special, a recap.
    '(?<![\\p{L}])(?:ovas?|oads?|onas?|specials?|especiais?|especial|recaps?|総集編|特別編|番外編)(?![\\p{L}])',
    // `SP`/`SPs` only as its own token — see the `Spy`/`Spoilers` cases above.
    '(?<![\\p{L}\\p{N}])sps?(?![\\p{L}\\p{N}])',
    // A creditless OP/ED or a promo clip.
    '(?<![\\p{L}\\p{N}])(?:ncop|nced|creditless|pvs?|trailers?|teasers?)(?![\\p{L}\\p{N}])',
  ].join('|'),
  'iu',
);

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
  const season = detectSeason(text);
  const descriptionText = descriptionSearchText(description);
  const attributes = detectAttributes(values, text, descriptionText);
  const detectedSubs = attributes['subs'] ?? detectSubs(stripDubLists(text), values);
  // A raw feed says "no subtitles" where the title says nothing: let the gate see it (T13.5).
  const fromCategory = categorySubs(category, values);
  const titleSubs =
    fromCategory !== null && detectedSubs === subsFallbackId(values) ? fromCategory : detectedSubs;
  // The page settles the class only when the title left it at its fallback **and** the profile has
  // no description criterion of its own (T15.1): with one, the page's evidence is priced by that
  // criterion, and writing it into `subs` as well would count the same fact twice.
  const page = descriptionSubtitleVerdict(description);
  const subs =
    page.subs !== null && titleSubs === subsFallbackId(values) && !hasDescriptionCriteria(values)
      ? page.subs
      : titleSubs;
  if (subs !== detectedSubs) attributes['subs'] = subs;
  const saysPtbr = subs === attributeSetById(values, 'subs')?.values[0]?.id;
  const batchMarker = /\b(?:batch|complete|全集|全\d+集)\b/i.test(text);
  const multiEpisode = episodes.length > 1;

  // Three ways a release carries a whole season (T9.8):
  //   1. it names several episodes starting at 1 (`01-13`),
  //   2. it names a season and no episode (`Show S01 [1080p]`),
  //   3. it names neither (`[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru`).
  // Cases 2 and 3 are one test — "no episode number, and nothing that names a film/special" — because
  // the absence of an episode is the signal and a season marker only confirms it. Case 3 exists
  // because a feed's whole-season release often drops every number: without it the scorer called the
  // row `episode_missing`, and the tracker grabbed a numbered dual-audio pack that was worth fewer
  // points. The guard is what keeps a film (one file) from claiming every episode of a cour.
  const isSeasonPack =
    (multiEpisode && episodes[0] === 1) ||
    (episodes.length === 0 && !NON_SEASON_MARKER_RE.test(text));

  const base: Omit<ParsedRelease, 'confidence'> = {
    attributes,
    resolution: attributes['resolution'] ?? null,
    source: attributes['source'] ?? null,
    codec: attributes['codec'] ?? null,
    audio: detectAudio(text, saysPtbr),
    group: detectGroup(title),
    season,
    episodes,
    isSeasonPack,
    isBatch: batchMarker || multiEpisode,
    version: attachedVersion ?? detectVersion(text),
    subs,
    described: descriptionText !== null,
    ...(page.reasons.length === 0 ? {} : { reasons: page.reasons }),
  };

  return { ...base, confidence: computeConfidence(base) };
}
