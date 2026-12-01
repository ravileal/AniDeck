/**
 * The `/body/flags` term syntax, shared by the two dialect compilers in this package: the title
 * matcher and the value-set patterns read a term the same way and raise the same error when it does
 * not compile, so the reading lives here once.
 *
 * A term is shaped like a regex literal when it opens with `/` and has a closing `/` after a
 * non-empty body; the body is compiled with `extractRegExp`, which adds the `i` flag when absent.
 * Everything else is escaped into a pattern, and `globSource` is the one translation of `*`/`?`
 * into `.*`/`.`.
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

/** Every character `new RegExp` reads as syntax, for escaping a literal into a pattern. */
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;

/** Escape a literal string so it matches itself inside a regular expression. */
export function escapeRegExp(value: string): string {
  return value.replace(REGEX_META_RE, '\\$&');
}

/** `/body/flags` → its parts, or `null` when the term is not shaped like a regex literal. */
export function splitRegexLiteral(term: string): { body: string; flags: string } | null {
  if (!term.startsWith('/')) return null;
  const lastSlash = term.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const body = term.slice(1, lastSlash);
  if (body === '') return null;
  return { body, flags: term.slice(lastSlash + 1) };
}

/**
 * Compile a `/body/flags` literal, adding the `i` flag when the term omits it.
 *
 * @throws {InvalidTitlePatternError} when the body is not a valid JavaScript regular expression.
 */
export function compileRegexLiteral(
  trimmed: string,
  literal: { body: string; flags: string },
): RegExp {
  const flags = literal.flags.includes('i') ? literal.flags : `${literal.flags}i`;
  try {
    return new RegExp(literal.body, flags);
  } catch (error) {
    throw new InvalidTitlePatternError(trimmed, error);
  }
}

/** A glob as an anchored regex source: `*` → `.*`, `?` → `.`, everything else escaped. */
export function globSource(glob: string): string {
  let source = '';
  for (const char of glob) {
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else source += escapeRegExp(char);
  }
  return source;
}
