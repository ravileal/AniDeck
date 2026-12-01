/**
 * Value coercion for feed fields: sizes, dates, integers, infohashes and `btih` magnets.
 *
 * Every function is total — it answers a number, a `Date`, a string or `null`, never `undefined`
 * and never a silent `0` where "absent" is a different fact from "zero". The adapters rely on
 * that: a missing seeder count must stay `null` so the scorer does not read it as a dead torrent.
 */

const SIZE_FACTORS: Readonly<Record<string, number>> = {
  '': 1,
  b: 1,
  byte: 1,
  bytes: 1,
  k: 1_000,
  kb: 1_000,
  kbyte: 1_000,
  m: 1_000_000,
  mb: 1_000_000,
  g: 1_000_000_000,
  gb: 1_000_000_000,
  t: 1_000_000_000_000,
  tb: 1_000_000_000_000,
  kib: 1_024,
  mib: 1_048_576,
  gib: 1_073_741_824,
  tib: 1_099_511_627_776,
};

const HEX_INFOHASH = /^[0-9a-f]{40}$/;
const BASE32_INFOHASH = /^[A-Z2-7]{32}$/;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const INFOHASH_BYTES = 20;

/** `"2.7 GiB"` / `"553.05KB"` → bytes. Unparseable or missing input → `0`. */
export function parseHumanSize(input: string): number {
  const text = input.trim();
  if (text === '') return 0;

  const digitsEnd = scanNumber(text);
  if (digitsEnd === 0) return 0;

  const value = Number.parseFloat(text.slice(0, digitsEnd));
  if (!Number.isFinite(value) || value <= 0) return 0;

  const factor = SIZE_FACTORS[text.slice(digitsEnd).trim().toLowerCase()];
  if (factor === undefined) return 0;
  return Math.round(value * factor);
}

/** Index just past the leading `[0-9.]` run. */
function scanNumber(text: string): number {
  let index = 0;
  while (index < text.length) {
    const ch = text.charAt(index);
    if ((ch >= '0' && ch <= '9') || ch === '.') index += 1;
    else break;
  }
  return index;
}

/** RFC-822/ISO date from a feed → `Date`, or `null` when absent/unparseable. */
export function parseFeedDate(input: string): Date | null {
  const text = input.trim();
  if (text === '') return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/** `"28"` → `28`, missing/garbage → `null` (never silently `0`). */
export function toIntOrNull(input: string | undefined): number | null {
  if (input === undefined) return null;
  const text = input.trim();
  if (text === '') return null;
  const value = Number(text);
  return Number.isInteger(value) ? value : null;
}

/** Lowercase 40-char hex, or `null` when the feed's hash is absent/malformed. */
export function normaliseInfoHash(input: string | undefined): string | null {
  if (input === undefined) return null;
  const text = input.trim().toLowerCase();
  return HEX_INFOHASH.test(text) ? text : null;
}

/** Decode a `btih` value — 32-char base32 (RFC 4648, no padding) or 40 hex — to lowercase hex. */
export function decodeBtih(input: string | undefined): string | null {
  if (input === undefined) return null;

  const hex = normaliseInfoHash(input);
  if (hex !== null) return hex;

  const text = input.trim().toUpperCase();
  if (!BASE32_INFOHASH.test(text)) return null;

  const bytes = base32ToBytes(text);
  if (bytes.length !== INFOHASH_BYTES) return null;
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** RFC 4648 base32 (no padding) → one byte per 8 bits, partial trailing bits dropped. */
function base32ToBytes(text: string): number[] {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return bytes;
}

/** Trimmed value or `null` when empty. */
export function nonEmpty(input: string | undefined): string | null {
  if (input === undefined) return null;
  const text = input.trim();
  return text === '' ? null : text;
}
