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
 * | `Attack on Titan`       | literal, substring of the normalised title          |
 *
 * A `/regex/` is tested against the normalised title too, so it is accent-, case- and
 * bracket-insensitive by default; anchors keep their meaning (`^`/`$` see the normalised text).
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

/** Score one alias against the already-normalised release title, using the documented table. */
function scoreAlias(
  normalizedTitle: string,
  titleTokens: readonly string[],
  alias: string,
): number {
  const trimmed = alias.trim();
  if (trimmed === '') return 0;

  if (isTitlePattern(trimmed)) return matchesTitlePattern(normalizedTitle, trimmed) ? 0.7 : 0;

  const normalizedAlias = normalizeTitle(trimmed);
  if (normalizedAlias === '') return 0;
  if (normalizedTitle === normalizedAlias) return 1;
  if (normalizedTitle.startsWith(normalizedAlias)) return 0.9;
  if (containsTokenSequence(titleTokens, normalizedAlias.split(' '))) return 0.75;
  if (normalizedTitle.includes(normalizedAlias)) return 0.6;
  return 0;
}

/**
 * Best alias for a release title: exact 1.0, prefix 0.9, tokens-in-order 0.75, pattern 0.7,
 * substring 0.6, otherwise 0 (`matchedAlias` is then `null`). Ties keep the first alias.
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
  for (const alias of aliases) {
    const candidate = scoreAlias(normalizedTitle, titleTokens, alias);
    if (candidate > score) {
      score = candidate;
      matchedAlias = alias.trim();
    }
  }

  return { matchedAlias: score === 0 ? null : matchedAlias, score };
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
 * The aliases worth searching with: romaji, english, then the AniList synonyms that are either an
 * abbreviation (`SnK`, `AoT`) or a near-variant of a title. Translations and non-Latin scripts are
 * dropped — they never match a release named in romaji/english and only cost search requests.
 */
export function filterTitleAliases(
  titleRomaji: string,
  titleEnglish: string | null,
  synonyms: readonly string[],
): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | null): void => {
    const trimmed = value?.trim() ?? '';
    if (trimmed === '') return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    aliases.push(trimmed);
  };

  push(titleRomaji);
  push(titleEnglish);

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
