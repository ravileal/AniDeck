/**
 * Normalisation, the first half of every comparison: fold diacritics, drop bracketed tags and the
 * media extension, then turn punctuation into spaces. Two release titles only ever compare through
 * this pass, so the order of the steps is behaviour, not style.
 */

const EXTENSION_RE = /\.(?:mkv|mp4|m4v|avi|mov|webm|ts|zip|rar|7z|torrent)$/i;
const BRACKET_BLOCK_RE = /\[[^\]]*\]|\([^)]*\)|【[^】]*】/g;
const COMBINING_MARKS_RE = /\p{M}+/gu;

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
export function normalizeGlob(value: string): string {
  const stripped = fold(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd} *?]+/gu, ' ');
  return collapse(stripped);
}
