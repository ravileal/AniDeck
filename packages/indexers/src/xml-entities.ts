/**
 * Entity references for the hand-rolled feed reader.
 *
 * Only the five predefined XML entities and numeric references are decoded; anything else is left
 * verbatim, which is what a feed carrying raw `&` (instead of `&amp;`) needs in order not to lose
 * text. The reference is abandoned — the `&` is emitted and scanning resumes one character later —
 * when it has no terminating `;`, is implausibly long, or names something unknown.
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Longest `&...;` run we are willing to consider a reference. */
const MAX_ENTITY_LENGTH = 12;

/** Decode `&amp;`-style references; unknown references are left verbatim. */
export function decodeEntities(input: string): string {
  if (!input.includes('&')) return input;

  let out = '';
  let index = 0;
  while (index < input.length) {
    const amp = input.indexOf('&', index);
    if (amp === -1) {
      out += input.slice(index);
      break;
    }
    out += input.slice(index, amp);
    const semi = input.indexOf(';', amp + 1);
    const decoded =
      semi === -1 || semi - amp > MAX_ENTITY_LENGTH
        ? null
        : decodeEntityBody(input.slice(amp + 1, semi));
    if (decoded === null) {
      out += '&';
      index = amp + 1;
      continue;
    }
    out += decoded;
    index = semi + 1;
  }
  return out;
}

/** The expansion of one reference body (`amp`, `#39`, `#x27`), or `null` when it is not one. */
export function decodeEntityBody(body: string): string | null {
  if (!body.startsWith('#')) return NAMED_ENTITIES[body] ?? null;
  return decodeNumericEntity(body);
}

/** `#39` / `#x27` → the character, or `null` for an empty, non-numeric or out-of-range code. */
function decodeNumericEntity(body: string): string | null {
  const isHex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
  const digits = isHex ? body.slice(2) : body.slice(1);
  if (digits === '' || !/^[0-9a-fA-F]+$/.test(digits)) return null;

  const code = Number.parseInt(digits, isHex ? 16 : 10);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return null;
  return String.fromCodePoint(code);
}
