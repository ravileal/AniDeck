/**
 * The vocabulary the comparison tiers read: the scripts that never make a search alias, the words
 * and shapes that only qualify an alias, and the markers that turn the remainder into a film.
 *
 * Pure data — no function in this file decides whether a title matches, only what a token is.
 */

/**
 * Non-Latin scripts that never make a usable search alias for a Latin-titled series: the feeds
 * are searched by romaji/english, so a Han, kana, Hangul, Cyrillic, Arabic, Hebrew, Thai or Greek
 * synonym would only ever match a release the rest of the pipeline cannot parse.
 */
export const NON_LATIN_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Greek}]/u;

/** A synonym up to this many characters with no whitespace is treated as an abbreviation. */
export const ABBREVIATION_MAX_LENGTH = 12;

/** Share of a synonym's tokens that must occur in the titles for it to be a near-variant. */
export const NEAR_VARIANT_THRESHOLD = 0.6;

/**
 * Edition qualifiers (T35.1): words that name the edition of the same release. They are filler in
 * the remainder, but they are **not** a technical tail, so they never license an unknown trailing
 * name as a release group — `NANA Original Soundtrack` still names another release.
 */
export const EDITION_QUALIFIERS: ReadonlySet<string> = new Set([
  'original',
  'edition',
  'editions',
  'eds',
  'opening',
  'openings',
  'ending',
  'endings',
  'remaster',
  'remastered',
]);

/**
 * Words that may follow a series alias without naming something else (T15.1): episode/season
 * markers, quality, codec, audio, source, subtitle tags and batch labels. `Sousou no Frieren
 * - Marumaru no Mahou (Mini Anime) - 01` has `marumaru`, `mahou` and `mini` here and is not the
 * series; `… S01 MULTi 1080p BluRay x265-KAF` is only filler plus a group suffix.
 */
const FILLER_WORDS: ReadonlySet<string> = new Set([
  's',
  'e',
  'ep',
  'eps',
  'episode',
  'episodes',
  'season',
  'part',
  'pt',
  'vol',
  'volume',
  'v',
  'ver',
  'version',
  'ova',
  'ona',
  'sp',
  'special',
  'multi',
  'multisub',
  'multisubs',
  'sub',
  'subs',
  'subtitle',
  'subtitles',
  'subbed',
  'dual',
  'audio',
  'dub',
  'dubs',
  'dubbed',
  'raw',
  'softsub',
  'hardsub',
  'ptbr',
  'pt',
  'br',
  'jap',
  'jpn',
  'jp',
  'japanese',
  'eng',
  'english',
  'spa',
  'espa',
  'vostfr',
  'vosfr',
  'vos',
  'bd',
  'bdrip',
  'bdremux',
  'bluray',
  'blu',
  'ray',
  'bdmv',
  'remux',
  'web',
  'webdl',
  'webrip',
  'dl',
  'rip',
  'hdtv',
  'tv',
  'dvd',
  'dvdrip',
  'iso',
  'nf',
  'cr',
  'amzn',
  'dsnp',
  'hulu',
  'yt',
  'hevc',
  'avc',
  'av1',
  'vp9',
  'vvc',
  'xvid',
  'divx',
  'mpeg',
  'h',
  'x',
  'aac',
  'ddp',
  'dd',
  'eac3',
  'ac3',
  'dts',
  'flac',
  'opus',
  'truehd',
  'mp3',
  'pcm',
  'lpcm',
  'atmos',
  'ch',
  'bit',
  'bits',
  'hi10p',
  '4k',
  'uhd',
  'hd',
  'fhd',
  'sd',
  'batch',
  'complete',
  'collection',
  'uncensored',
  'repack',
  'proper',
  // Edition qualifiers (T35.1): `DVD Original EDs edition v2` names the edition, not another show.
  // They qualify only in the remainder — `NANA Original Soundtrack` still dies on `soundtrack`.
  ...EDITION_QUALIFIERS,
  // Film markers: a movie entry is released as `<alias> the Movie`, and the marker names the
  // format, not another show. A TV alias carrying one still fails the episode criterion.
  'movie',
  'film',
  'gekijouban',
]);

/** A leading article that only introduces a film marker (`the Movie`, `the Film`). */
export const ARTICLE_TOKEN = 'the';

/** The markers that turn the rest of the title into a film, not another show. */
export const FRAMES_AS_FILM = new Set(['movie', 'film', 'gekijouban']);

/** Shapes that are filler without being words: `01`, `S01`, `S02E10`, `S01v2`, `1080p`, `10bit`. */
const FILLER_SHAPES: readonly RegExp[] = [
  /^\d{1,4}$/,
  /^s\d{1,2}$/,
  /^s\d{1,2}e\d{1,4}$/,
  /^s\d{1,2}v\d{1,2}$/,
  /^e\d{1,4}$/,
  // A bare version tag (`v2`, `v10`) qualifies an edition (T35.1).
  /^v\d{1,2}$/,
  /^\d{1,4}v\d{1,2}$/,
  /^\d{3,4}[pi]$/,
  /^\d{1,2}bit$/,
  /^\d{1,2}ch$/,
  /^(?:1st|2nd|3rd|\dth)$/,
  // Codecs and audio formats glued to a digit or a suffix: `x265`, `h264`, `hevc10`, `aac2`, `ddp5`.
  /^(?:x|h)\.?26[45]$/,
  /^hevc\d*$/,
  /^av1$/,
  /^(?:aac|ddp?|e?ac-?3|ac3|dts|flac|opus|truehd|mp3|l?pcm)\d*(?:ch)?$/,
];

export function isFillerToken(token: string): boolean {
  if (FILLER_WORDS.has(token)) return true;
  return FILLER_SHAPES.some((shape) => shape.test(token));
}
