/**
 * Dependency-free RSS 2.0 / Atom reader.
 *
 * Why hand-rolled: the feeds we need are flat (channel → item → leaf elements), so a full XML
 * parser would be a dependency for ~200 lines of scanning. This is a single-pass tokenizer that
 * builds a tiny element tree: tags, attributes, text, CDATA, comments, prolog and DOCTYPE are
 * handled; DTDs, processing instructions beyond `<?xml ?>`, entities beyond the five predefined
 * ones plus numeric references, and mixed-content ordering are not.
 *
 * Anything structurally wrong throws `MalformedXmlError` — callers must surface that as
 * `IndexerUnavailableError`, never as an empty result.
 */

export class MalformedXmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedXmlError';
  }
}

export interface XmlElement {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Own text, CDATA included, entity-decoded. */
  readonly text: string;
}

interface MutableElement {
  name: string;
  attrs: Record<string, string>;
  children: MutableElement[];
  text: string[];
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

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

/** Parse a document and return its root element. Throws `MalformedXmlError`. */
export function parseXml(source: string): XmlElement {
  const stack: MutableElement[] = [];
  let root: MutableElement | null = null;
  let index = 0;

  const appendText = (raw: string, decode: boolean): void => {
    if (raw === '') return;
    const current = stack[stack.length - 1];
    if (current === undefined) {
      if (raw.trim() !== '') throw new MalformedXmlError('text outside the root element');
      return;
    }
    current.text.push(decode ? decodeEntities(raw) : raw);
  };

  while (index < source.length) {
    const lt = source.indexOf('<', index);
    if (lt === -1) {
      appendText(source.slice(index), true);
      index = source.length;
      break;
    }
    appendText(source.slice(index, lt), true);

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      if (end === -1) throw new MalformedXmlError('unterminated comment');
      index = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      if (end === -1) throw new MalformedXmlError('unterminated CDATA section');
      if (stack.length === 0) throw new MalformedXmlError('CDATA outside the root element');
      appendText(source.slice(lt + 9, end), false);
      index = end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      if (end === -1) throw new MalformedXmlError('unterminated processing instruction');
      index = end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      const end = findDoctypeEnd(source, lt + 2);
      index = end;
      continue;
    }
    if (source.startsWith('</', lt)) {
      const end = source.indexOf('>', lt + 2);
      if (end === -1) throw new MalformedXmlError('unterminated closing tag');
      const name = source.slice(lt + 2, end).trim();
      const current = stack.pop();
      if (current === undefined) throw new MalformedXmlError(`unexpected closing tag </${name}>`);
      if (current.name !== name) {
        throw new MalformedXmlError(`closing tag </${name}> does not match <${current.name}>`);
      }
      index = end + 1;
      continue;
    }

    const tag = readStartTag(source, lt + 1);
    const element: MutableElement = { name: tag.name, attrs: tag.attrs, children: [], text: [] };
    const parent = stack[stack.length - 1];
    if (parent !== undefined) parent.children.push(element);
    else if (root === null) root = element;
    else throw new MalformedXmlError(`second root element <${tag.name}>`);

    if (!tag.selfClosing) stack.push(element);
    index = tag.end;
  }

  const unclosed = stack[stack.length - 1];
  if (unclosed !== undefined) throw new MalformedXmlError(`unclosed element <${unclosed.name}>`);
  if (root === null) throw new MalformedXmlError('no root element');
  return freeze(root);
}

interface StartTag {
  name: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
  end: number;
}

function readStartTag(source: string, start: number): StartTag {
  let index = start;
  const nameStart = index;
  while (index < source.length && !isNameTerminator(source.charAt(index))) index += 1;
  const name = source.slice(nameStart, index);
  if (name === '') throw new MalformedXmlError('element without a name');

  const attrs: Record<string, string> = {};
  for (;;) {
    while (index < source.length && isWhitespace(source.charAt(index))) index += 1;
    if (index >= source.length) throw new MalformedXmlError(`unterminated <${name}>`);
    if (source.charAt(index) === '>') return { name, attrs, selfClosing: false, end: index + 1 };
    if (source.startsWith('/>', index)) return { name, attrs, selfClosing: true, end: index + 2 };

    const attrStart = index;
    while (index < source.length && !isAttrTerminator(source.charAt(index))) index += 1;
    const attrName = source.slice(attrStart, index);
    if (attrName === '') throw new MalformedXmlError(`malformed attribute in <${name}>`);
    while (index < source.length && isWhitespace(source.charAt(index))) index += 1;
    if (source.charAt(index) !== '=') {
      throw new MalformedXmlError(`attribute "${attrName}" in <${name}> has no value`);
    }
    index += 1;
    while (index < source.length && isWhitespace(source.charAt(index))) index += 1;
    const quote = source.charAt(index);
    if (quote !== '"' && quote !== "'") {
      throw new MalformedXmlError(`attribute "${attrName}" in <${name}> is not quoted`);
    }
    const valueStart = index + 1;
    const valueEnd = source.indexOf(quote, valueStart);
    if (valueEnd === -1) throw new MalformedXmlError(`unterminated attribute "${attrName}"`);
    attrs[attrName] = decodeEntities(source.slice(valueStart, valueEnd));
    index = valueEnd + 1;
  }
}

function findDoctypeEnd(source: string, start: number): number {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const ch = source.charAt(index);
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    else if (ch === '>' && depth <= 0) return index + 1;
  }
  throw new MalformedXmlError('unterminated declaration');
}

function freeze(element: MutableElement): XmlElement {
  return {
    name: element.name,
    attrs: Object.freeze({ ...element.attrs }),
    children: element.children.map(freeze),
    text: element.text.join(''),
  };
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isNameTerminator(ch: string): boolean {
  return isWhitespace(ch) || ch === '/' || ch === '>' || ch === '=';
}

function isAttrTerminator(ch: string): boolean {
  return isWhitespace(ch) || ch === '=' || ch === '>' || ch === '/';
}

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
    if (semi === -1 || semi - amp > 12) {
      out += '&';
      index = amp + 1;
      continue;
    }
    const decoded = decodeEntityBody(input.slice(amp + 1, semi));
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

function decodeEntityBody(body: string): string | null {
  if (body.startsWith('#')) {
    const isHex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
    const digits = isHex ? body.slice(2) : body.slice(1);
    if (digits === '' || !/^[0-9a-fA-F]+$/.test(digits)) return null;
    const code = Number.parseInt(digits, isHex ? 16 : 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return null;
    return String.fromCodePoint(code);
  }
  return NAMED_ENTITIES[body] ?? null;
}

// ---------------------------------------------------------------- feed level

export interface FeedEntry {
  readonly title: string;
  readonly link: string;
  readonly guid: string;
  readonly pubDate: string;
  readonly category: string;
  /** Leaf child elements of the entry, `name -> text`, plus `name@attr` for attributes. */
  readonly fields: Readonly<Record<string, string>>;
}

export interface Feed {
  readonly title: string;
  /** `<item>` (RSS) or `<entry>` (Atom), in feed order. */
  readonly entries: readonly FeedEntry[];
}

/** Parse an RSS 2.0 `<rss><channel>` or Atom `<feed>` document. */
export function parseFeed(source: string): Feed {
  const root = parseXml(source);
  const rootName = localName(root.name);

  let channel: XmlElement | undefined;
  if (rootName === 'rss')
    channel = root.children.find((child) => localName(child.name) === 'channel');
  else if (rootName === 'feed') channel = root;
  if (channel === undefined) {
    throw new MalformedXmlError(`expected <rss><channel> or <feed>, found <${root.name}>`);
  }

  const entries = channel.children
    .filter((child) => {
      const name = localName(child.name);
      return name === 'item' || name === 'entry';
    })
    .map(toEntry);

  return { title: childText(channel, 'title'), entries };
}

function toEntry(element: XmlElement): FeedEntry {
  const fields: Record<string, string> = {};
  for (const child of element.children) {
    const value = allText(child).trim();
    if (value !== '' && fields[child.name] === undefined) fields[child.name] = value;
    for (const [key, attr] of Object.entries(child.attrs)) {
      const composite = `${child.name}@${key}`;
      if (fields[composite] === undefined) fields[composite] = attr;
    }
  }

  const link = firstNonEmpty(fields['link'], fields['link@href'], fields['guid'] ?? '');
  const guid = firstNonEmpty(fields['guid'] ?? '', fields['id'] ?? '', link, fields['title'] ?? '');
  const pubDate = firstNonEmpty(
    fields['pubDate'] ?? '',
    fields['published'] ?? '',
    fields['updated'] ?? '',
  );
  const category = firstNonEmpty(
    fields['category'] ?? '',
    fields['category@term'] ?? '',
    fields['nyaa:category'] ?? '',
    fields['nyaa:categoryId'] ?? '',
  );

  return {
    title: fields['title'] ?? '',
    link,
    guid,
    pubDate,
    category,
    fields: Object.freeze(fields),
  };
}

function childText(element: XmlElement, name: string): string {
  const child = element.children.find((candidate) => localName(candidate.name) === name);
  return child === undefined ? '' : allText(child).trim();
}

function allText(element: XmlElement): string {
  return element.text + element.children.map(allText).join('');
}

/** Strip a namespace prefix: `nyaa:seeders` → `seeders`. */
export function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (value !== undefined && value.trim() !== '') return value.trim();
  }
  return '';
}

// ---------------------------------------------------------------- coercions

/** `"2.7 GiB"` / `"553.05KB"` → bytes. Unparseable or missing input → `0`. */
export function parseHumanSize(input: string): number {
  const text = input.trim();
  if (text === '') return 0;

  let index = 0;
  while (index < text.length) {
    const ch = text.charAt(index);
    if ((ch >= '0' && ch <= '9') || ch === '.') index += 1;
    else break;
  }
  if (index === 0) return 0;

  const value = Number.parseFloat(text.slice(0, index));
  if (!Number.isFinite(value) || value <= 0) return 0;

  const unit = text.slice(index).trim().toLowerCase();
  const factor = SIZE_FACTORS[unit];
  if (factor === undefined) return 0;
  return Math.round(value * factor);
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
  if (!/^[0-9a-f]{40}$/.test(text)) return null;
  return text;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Decode a `btih` value — 32-char base32 (RFC 4648, no padding) or 40 hex — to lowercase hex. */
export function decodeBtih(input: string | undefined): string | null {
  if (input === undefined) return null;

  const hex = normaliseInfoHash(input);
  if (hex !== null) return hex;

  const text = input.trim().toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(text)) return null;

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

  if (bytes.length !== 20) return null;
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Trimmed value or `null` when empty. */
export function nonEmpty(input: string | undefined): string | null {
  if (input === undefined) return null;
  const text = input.trim();
  return text === '' ? null : text;
}
