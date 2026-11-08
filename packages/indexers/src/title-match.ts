/**
 * Title matching for release scoring (T9.2). Pure predicates: no clock, no randomness, no IO.
 *
 * Feeds name one show in many ways — `[Group] Shingeki no Kyojin - 01 [1080p]`,
 * `Shingeki.no.Kyojin.S01E01.1080p`, `Attack on Titan - 01` — so nothing here compares raw
 * strings. Every comparison happens on a **normalised** title: lowercase, diacritics folded,
 * bracketed group/quality tags dropped, file extension dropped, punctuation turned into spaces.
 *
 * Three kinds of term are accepted, and the shape decides the meaning:
 *
 * | Term                    | Meaning                                            |
 * |-------------------------|----------------------------------------------------|
 * | `/body/flags`           | JavaScript regex (with `i` added when absent)       |
 * | `yagate*kimi`, `a?t`    | glob, anchored, tested against the normalised title |
 * | `Attack on Titan`       | literal: whole title, head, or tokens in order      |
 *
 * A `/regex/` is tested against the normalised title too, so it is accent-, case- and
 * bracket-insensitive by default; anchors keep their meaning (`^`/`$` see the normalised text).
 *
 * A literal is scored against the stored table, but a **one-word** literal is special (T18.1): it
 * names the show only as the whole title, as the head, or after a native-script name. Partial and
 * mid-title Latin matches are not reachable — that is what the pattern escape hatch is for.
 */

/** Raised when a `/body/flags` term is not a valid JavaScript regular expression. */
export class InvalidTitlePatternError extends Error {
  /** The offending term, verbatim. */
  readonly pattern: string;

  constructor(pattern: string, cause?: unknown) {
    super(`invalid title pattern: ${pattern}`, cause === undefined ? undefined : { cause });
    this.name = 'InvalidTitlePatternError';
    this.pattern = pattern;
  }
}

const EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|webm|ts|zip|rar|7z|torrent)$/i;
const BRACKET_BLOCK_RE = /\[[^\]]*\]|\([^)]*\)|【[^】]*】/g;
const COMBINING_MARKS_RE = /\p{M}+/gu;
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

/**
 * Non-Latin scripts that never make a usable search alias for a Latin-titled series: the feeds
 * are searched by romaji/english, so a Han, kana, Hangul, Cyrillic, Arabic, Hebrew, Thai or Greek
 * synonym would only ever match a release the rest of the pipeline cannot parse.
 */
const NON_LATIN_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Greek}]/u;

/** A synonym up to this many characters with no whitespace is treated as an abbreviation. */
const ABBREVIATION_MAX_LENGTH = 12;

/** Share of a synonym's tokens that must occur in the titles for it to be a near-variant. */
const NEAR_VARIANT_THRESHOLD = 0.6;

function escapeRegExp(value: string): string {
  return value.replace(REGEX_META_RE, '\\$&');
}

/** Drop tags, extension and diacritics before the punctuation pass. */
function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(BRACKET_BLOCK_RE, ' ')
    .replace(EXTENSION_RE, ' ');
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Lowercase, strip diacritics, drop bracketed tags and a trailing media extension, then turn every
 * character that is not a letter, digit or space into a space. `[SubsPlease] Yagate Kimi ni Naru -
 * 01 (1080p) [ABCD1234].mkv` → `yagate kimi ni naru 01`.
 */
export function normalizeTitle(value: string): string {
  const stripped = fold(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd} ]+/gu, ' ');
  return collapse(stripped);
}

/** Same pass as {@link normalizeTitle}, but `*` and `?` survive so a glob stays a glob. */
function normalizeGlob(value: string): string {
  const stripped = fold(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd} *?]+/gu, ' ');
  return collapse(stripped);
}

/** `/body/flags` → its parts, or `null` when the term is not shaped like a regex literal. */
function splitRegexLiteral(term: string): { body: string; flags: string } | null {
  if (!term.startsWith('/')) return null;
  const lastSlash = term.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const body = term.slice(1, lastSlash);
  if (body === '') return null;
  return { body, flags: term.slice(lastSlash + 1) };
}

function hasGlob(term: string): boolean {
  return term.includes('*') || term.includes('?');
}

/** `true` for a `/regex/` or a glob term; literal terms get the graduated scoring table. */
export function isTitlePattern(term: string): boolean {
  const trimmed = term.trim();
  return splitRegexLiteral(trimmed) !== null || hasGlob(trimmed);
}

/**
 * Compile one term to the predicate the matcher runs.
 *
 * - `/body/flags` → `new RegExp(body, flags)`, with `i` added when the flags omit it;
 * - a glob → anchored regex over the normalised title, `*` → `.*`, `?` → `.`;
 * - a literal → escaped, unanchored, accent- and case-insensitive.
 *
 * @throws {InvalidTitlePatternError} when a `/body/flags` term does not compile.
 */
export function compileTitlePattern(term: string): RegExp {
  const trimmed = term.trim();
  const regexLiteral = splitRegexLiteral(trimmed);
  if (regexLiteral !== null) {
    const flags = regexLiteral.flags.includes('i') ? regexLiteral.flags : `${regexLiteral.flags}i`;
    try {
      return new RegExp(regexLiteral.body, flags);
    } catch (error) {
      throw new InvalidTitlePatternError(trimmed, error);
    }
  }

  if (hasGlob(trimmed)) {
    let source = '';
    for (const char of normalizeGlob(trimmed)) {
      if (char === '*') source += '.*';
      else if (char === '?') source += '.';
      else source += escapeRegExp(char);
    }
    return new RegExp(`^${source}$`, 'i');
  }

  return new RegExp(escapeRegExp(normalizeTitle(trimmed)), 'i');
}

/**
 * Normalised literal/glob/regex test against one release title.
 *
 * @throws {InvalidTitlePatternError} when `term` is a `/body/flags` regex that does not compile.
 */
export function matchesTitlePattern(text: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed === '') return false;
  // A literal that normalises to nothing would compile to the empty regex and match everything.
  if (!isTitlePattern(trimmed) && normalizeTitle(trimmed) === '') return false;
  return compileTitlePattern(trimmed).test(normalizeTitle(text));
}

/** Every alias token, in order, somewhere in the title tokens (`Shingeki Kyojin` ⊂ `Shingeki no Kyojin`). */
function containsTokenSequence(
  titleTokens: readonly string[],
  aliasTokens: readonly string[],
): boolean {
  if (aliasTokens.length === 0) return false;
  let position = 0;
  for (const token of titleTokens) {
    if (token === aliasTokens[position]) {
      position += 1;
      if (position === aliasTokens.length) return true;
    }
  }
  return false;
}

/**
 * Edition qualifiers (T35.1): words that name the edition of the same release. They are filler in
 * the remainder, but they are **not** a technical tail, so they never license an unknown trailing
 * name as a release group — `NANA Original Soundtrack` still names another release.
 */
const EDITION_QUALIFIERS: ReadonlySet<string> = new Set([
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
const ARTICLE_TOKEN = 'the';

/** The markers that turn the rest of the title into a film, not another show. */
const FRAMES_AS_FILM = new Set(['movie', 'film', 'gekijouban']);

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

function isFillerToken(token: string): boolean {
  if (FILLER_WORDS.has(token)) return true;
  return FILLER_SHAPES.some((shape) => shape.test(token));
}

/**
 * `true` when the tokens after an alias only qualify it (T15.1).
 *
 * A run that spells **another alias of the same series** is allowed too: `[One Fansub] Sousou no
 * Frieren - S01 … | Frieren: Beyond Journey's End` names the show twice, which is nothing like
 * `… - Marumaru no Mahou (Mini Anime) - 01`, a different AniList entry. The last token is accepted
 * as a release-group suffix when it rides on a technical tail (`… x265-KAF`, `… 264-VARYG`).
 */
function remainderQualifiesAlias(tokens: readonly string[], aliases: readonly string[]): boolean {
  const aliasRuns = aliases
    .map((alias) =>
      normalizeTitle(alias)
        .split(' ')
        .filter((token) => token !== ''),
    )
    .filter((run) => run.length > 0);

  let index = 0;
  while (index < tokens.length) {
    const run = aliasRuns.find(
      (candidate) =>
        candidate.join(' ') === tokens.slice(index, index + candidate.length).join(' '),
    );
    if (run !== undefined) {
      index += run.length;
      continue;
    }

    const token = tokens[index]!;
    if (isFillerToken(token)) {
      index += 1;
      continue;
    }

    // `the Movie`: the article carries no meaning of its own, so it is read only as the front of a
    // film marker.
    if (
      token === ARTICLE_TOKEN &&
      index + 1 < tokens.length &&
      FRAMES_AS_FILM.has(tokens[index + 1]!)
    ) {
      index += 2;
      continue;
    }

    // A group suffix: an unknown word is accepted only as the very last token, right after a
    // technical token (`x265-KAF` → `x265 kaf`). An edition qualifier is not technical, so it never
    // licenses the trailing word (`NANA Original Soundtrack`, T35.1). Anything else is another show.
    const isGroupSuffix =
      index === tokens.length - 1 &&
      index > 0 &&
      isFillerToken(tokens[index - 1]!) &&
      !EDITION_QUALIFIERS.has(tokens[index - 1]!);
    return isGroupSuffix;
  }
  return true;
}

/**
 * Score one alias against the already-normalised release title, using the documented table.
 *
 * A literal that normalises to **one token** is usually an ordinary word, so a partial or mid-title
 * match names another show far more often than it names this one. Measured on the sandbox database
 * (main `dad68c3`), 1407 stored rows carry `title_match:<alias>`, and 299 of them owe the match to a
 * one-token literal matched below the head; 275 of those are `accepted` today. `MONSTER` alone holds
 * 277 such rows (270 accepted) because `monster` sits inside `Monsters`, `Monster Eater` and
 * `Monogatari … & Monster Season`; the real `Monster (2004) 01 ~ 74` upload scores only 0.75 below
 * the head of a Latin word. So a one-token literal is read in exactly three positions (T18.1):
 *
 * - the whole title is that token → 1.0;
 * - the token opens the title and the T15.1 remainder qualifies → 0.9 (0 when it names another show);
 * - the token occurs later, after a native-script name of the same show (`犬夜叉 Inuyasha`) → 0.75.
 *
 * Nothing else: the 0.6 substring branch (`monster` in `monsters`, `fma` in `fmab`) and the 0.75
 * whole-token branch after a Latin word (`S-Rank Monster`, `Tatami … FMA`) are unreachable for a
 * one-token literal. A multi-token literal keeps the whole table, and a pattern keeps its escape
 * hatch: `monster*` (at the head) or `/monster/` (anywhere) says a fuzzy match is wanted and still
 * prices 0.7.
 */
function scoreAlias(
  normalizedTitle: string,
  titleTokens: readonly string[],
  alias: string,
  aliases: readonly string[],
): number {
  const trimmed = alias.trim();
  if (trimmed === '') return 0;

  if (isTitlePattern(trimmed)) return matchesTitlePattern(normalizedTitle, trimmed) ? 0.7 : 0;

  const normalizedAlias = normalizeTitle(trimmed);
  if (normalizedAlias === '') return 0;
  if (normalizedTitle === normalizedAlias) return 1;

  const aliasTokens = normalizedAlias.split(' ').filter((token) => token !== '');
  // The alias opens the title: what follows must only qualify it (T15.1). A head match that turns
  // into another show (`… - Marumaru no Mahou (Mini Anime) - 01`) is **not** this series at all, so
  // it never falls through to the weaker token/substring scores.
  if (titleTokens.slice(0, aliasTokens.length).join(' ') === normalizedAlias) {
    const remainder = titleTokens.slice(aliasTokens.length);
    return remainderQualifiesAlias(remainder, aliases) ? 0.9 : 0;
  }

  // A one-word alias is an ordinary word far more often than a name (T18.1). Once it is not the
  // whole title or the head, it may still be the romaji name after the native one (`犬夜叉 Inuyasha`)
  // — and only then. A Latin word in front (`S-Rank Monster`, `Tatami … FMA`) is another show.
  if (aliasTokens.length === 1) {
    const position = titleTokens.indexOf(aliasTokens[0]!);
    const nativePrefix =
      position > 0 &&
      titleTokens.slice(0, position).every((token) => NON_LATIN_SCRIPT_RE.test(token));
    return nativePrefix ? 0.75 : 0;
  }

  if (containsTokenSequence(titleTokens, aliasTokens)) return 0.75;
  if (normalizedTitle.includes(normalizedAlias)) return 0.6;
  return 0;
}

/**
 * Best alias for a release title: exact 1.0, prefix 0.9, tokens-in-order 0.75, pattern 0.7,
 * substring 0.6 (the last only for a multi-token literal, T18.1), otherwise 0 (`matchedAlias` is then
 * `null`). Ties keep the first alias.
 *
 * A title that lists several names separated by `|` (`Frieren: Beyond Journey's End … |
 * Sousou no Frieren | Frieren at the Funeral`) is scored segment by segment, capped at the prefix
 * score: the whole title names more than the alias, so it is never an exact match (T15.1).
 *
 * @throws {InvalidTitlePatternError} when an alias is a `/body/flags` regex that does not compile.
 */
export function titleMatchScore(
  releaseTitle: string,
  aliases: readonly string[],
): { matchedAlias: string | null; score: number } {
  const normalizedTitle = normalizeTitle(releaseTitle);
  const titleTokens = normalizedTitle === '' ? [] : normalizedTitle.split(' ');

  let matchedAlias: string | null = null;
  let score = 0;
  const consider = (candidate: number, alias: string): void => {
    if (candidate > score) {
      score = candidate;
      matchedAlias = alias.trim();
    }
  };

  for (const alias of aliases) {
    consider(scoreAlias(normalizedTitle, titleTokens, alias, aliases), alias);
  }

  // `A | B | C`: every segment is a name of the same upload, so each one is scored on its own.
  const segments = releaseTitle
    .split(/\s*[|｜]\s*/)
    .map(normalizeTitle)
    .filter((segment) => segment !== '');
  if (segments.length > 1) {
    for (const segment of segments) {
      const segmentTokens = segment.split(' ');
      for (const alias of aliases) {
        consider(Math.min(scoreAlias(segment, segmentTokens, alias, aliases), 0.9), alias);
      }
    }
  }

  return { matchedAlias: score === 0 ? null : matchedAlias, score };
}

/**
 * `true` when `title` names the series at all — the identity gate the read path shares with the
 * scorer (T19.1).
 *
 * `scoreRelease` already rejects a release whose title scores zero on every alias with
 * `title_mismatch`, but only at scoring time: a row archived before that gate existed keeps the
 * verdict it earned, so the database can hold rows that name another show and still be served.
 * This predicate is that same rule, exposed so the list, the coverage summary and the scoring
 * previews can refuse those rows without re-scoring them — a re-score also drops preference
 * rejections, and a camrip or a wrong season is not an identity problem.
 *
 * No aliases is no gate, exactly like `scoreRelease`: a profile without aliases (pre-T9.2) scores
 * nothing against the title, so it cannot state that a release belongs to another series.
 */
export function namesSeries(title: string, aliases: readonly string[]): boolean {
  if (aliases.length === 0) return true;
  return titleMatchScore(title, aliases).score > 0;
}

function isAbbreviation(synonym: string): boolean {
  return !/\s/.test(synonym) && synonym.length <= ABBREVIATION_MAX_LENGTH;
}

function isNearVariant(synonym: string, titleTokens: ReadonlySet<string>): boolean {
  const tokens = normalizeTitle(synonym)
    .split(' ')
    .filter((token) => token !== '');
  if (tokens.length === 0) return false;
  const hits = tokens.filter((token) => titleTokens.has(token)).length;
  return hits / tokens.length >= NEAR_VARIANT_THRESHOLD;
}

/**
 * The aliases worth searching with: romaji, english, the series' own native title, then the AniList
 * synonyms that are either an abbreviation (`SnK`, `AoT`) or a near-variant of a title. Translations
 * and non-Latin **synonyms** are dropped — they never match a release named in romaji/english and
 * only cost search requests — but the native column is the show's own name, so it is kept even in a
 * non-Latin script (T35.1).
 */
export function filterTitleAliases(
  titleRomaji: string,
  titleEnglish: string | null,
  synonyms: readonly string[],
  titleNative?: string | null,
): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | null | undefined): void => {
    const trimmed = value?.trim() ?? '';
    if (trimmed === '') return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    aliases.push(trimmed);
  };

  push(titleRomaji);
  push(titleEnglish);
  push(titleNative);

  const titleTokens = new Set(
    [
      ...normalizeTitle(titleRomaji).split(' '),
      ...normalizeTitle(titleEnglish ?? '').split(' '),
    ].filter((token) => token !== ''),
  );

  for (const synonym of synonyms) {
    const trimmed = synonym.trim();
    if (trimmed === '') continue;
    if (NON_LATIN_SCRIPT_RE.test(trimmed)) continue;
    if (!isAbbreviation(trimmed) && !isNearVariant(trimmed, titleTokens)) continue;
    push(trimmed);
  }

  return aliases;
}
