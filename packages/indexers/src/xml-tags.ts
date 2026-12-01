/**
 * Opening-tag scanner for the feed reader: name, attributes and where the tag ends.
 *
 * Attributes must be quoted and carry a `=`, exactly like a real XML parser demands; a feed that
 * breaks that rule throws `MalformedXmlError` instead of being silently repaired. The scanner is
 * pure — it reads from the source string and returns the position the caller resumes at.
 */
import { decodeEntities } from './xml-entities.js';
import { MalformedXmlError } from './xml-errors.js';

export interface StartTag {
  readonly name: string;
  readonly attrs: Record<string, string>;
  readonly selfClosing: boolean;
  readonly end: number;
}

interface Attribute {
  readonly name: string;
  readonly value: string;
  readonly end: number;
}

interface TagEnd {
  readonly selfClosing: boolean;
  readonly end: number;
}

/** Read the tag that starts after `<` at `start` (the `<` itself is not included). */
export function readStartTag(source: string, start: number): StartTag {
  const nameEnd = scanName(source, start);
  const name = source.slice(start, nameEnd);
  if (name === '') throw new MalformedXmlError('element without a name');

  const attrs: Record<string, string> = {};
  let index = nameEnd;
  for (;;) {
    index = skipWhitespace(source, index);
    if (index >= source.length) throw new MalformedXmlError(`unterminated <${name}>`);
    const tagEnd = readTagEnd(source, index);
    if (tagEnd !== null) return { name, attrs, ...tagEnd };
    const attribute = readAttribute(source, index, name);
    attrs[attribute.name] = attribute.value;
    index = attribute.end;
  }
}

/** `>` or `/>` at `index`, or `null` when an attribute comes next. */
function readTagEnd(source: string, index: number): TagEnd | null {
  if (source.charAt(index) === '>') return { selfClosing: false, end: index + 1 };
  if (source.startsWith('/>', index)) return { selfClosing: true, end: index + 2 };
  return null;
}

/** One `name="value"` pair, with `index` at the first character of the name. */
function readAttribute(source: string, start: number, elementName: string): Attribute {
  const nameEnd = scanAttributeName(source, start);
  const name = source.slice(start, nameEnd);
  if (name === '') throw new MalformedXmlError(`malformed attribute in <${elementName}>`);

  const equals = skipWhitespace(source, nameEnd);
  if (source.charAt(equals) !== '=') {
    throw new MalformedXmlError(`attribute "${name}" in <${elementName}> has no value`);
  }
  const quoteIndex = skipWhitespace(source, equals + 1);
  const quote = source.charAt(quoteIndex);
  if (quote !== '"' && quote !== "'") {
    throw new MalformedXmlError(`attribute "${name}" in <${elementName}> is not quoted`);
  }

  const valueStart = quoteIndex + 1;
  const valueEnd = source.indexOf(quote, valueStart);
  if (valueEnd === -1) throw new MalformedXmlError(`unterminated attribute "${name}"`);
  return { name, value: decodeEntities(source.slice(valueStart, valueEnd)), end: valueEnd + 1 };
}

/** End of a `<!DOCTYPE ...>` declaration, honouring the bracketed internal subset. */
export function findDoctypeEnd(source: string, start: number): number {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const ch = source.charAt(index);
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    else if (ch === '>' && depth <= 0) return index + 1;
  }
  throw new MalformedXmlError('unterminated declaration');
}

function scanName(source: string, start: number): number {
  let index = start;
  while (index < source.length && !isNameTerminator(source.charAt(index))) index += 1;
  return index;
}

function scanAttributeName(source: string, start: number): number {
  let index = start;
  while (index < source.length && !isAttrTerminator(source.charAt(index))) index += 1;
  return index;
}

function skipWhitespace(source: string, start: number): number {
  let index = start;
  while (index < source.length && isWhitespace(source.charAt(index))) index += 1;
  return index;
}

export function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isNameTerminator(ch: string): boolean {
  return isWhitespace(ch) || ch === '/' || ch === '>' || ch === '=';
}

function isAttrTerminator(ch: string): boolean {
  return isWhitespace(ch) || ch === '=' || ch === '>' || ch === '/';
}
