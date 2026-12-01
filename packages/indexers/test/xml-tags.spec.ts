import { describe, expect, it } from 'vitest';

import { MalformedXmlError } from '../src/xml-errors.js';
import { findDoctypeEnd, readStartTag } from '../src/xml-tags.js';

/**
 * The tag scanner on its own, with inline fragments. `parseXml`'s spec covers the document walk;
 * these cases pin the attribute coercion (quoting, `=` spacing, entity decoding) and the ending
 * the caller resumes from, which the walk depends on.
 */
describe('readStartTag', () => {
  it('reads the name, quoted attributes and the ordinary tag end', () => {
    const source = '<item id="1" rel=\'self\'>';
    const tag = readStartTag(source, 1);

    expect(tag.name).toBe('item');
    expect(tag.attrs).toEqual({ id: '1', rel: 'self' });
    expect(tag.selfClosing).toBe(false);
    expect(source.slice(tag.end)).toBe('');
  });

  it('accepts whitespace around the equals sign and decodes entities in values', () => {
    const tag = readStartTag('<a href = "x?a=1&amp;b=2" />', 1);

    expect(tag.attrs).toEqual({ href: 'x?a=1&b=2' });
    expect(tag.selfClosing).toBe(true);
  });

  it('reads a self-closing tag without attributes', () => {
    const source = '<br/>';
    const tag = readStartTag(source, 1);

    expect(tag).toMatchObject({ name: 'br', attrs: {}, selfClosing: true });
    expect(source.slice(tag.end)).toBe('');
  });

  it.each([
    ['a tag without a name', '<>', 'element without a name'],
    ['an unquoted value', '<a b=c>', 'is not quoted'],
    ['an attribute without a value', '<a b>', 'has no value'],
    ['an unterminated value', '<a b="x>', 'unterminated attribute'],
  ])('rejects %s', (_label, source, message) => {
    expect(() => readStartTag(source, 1)).toThrow(MalformedXmlError);
    expect(() => readStartTag(source, 1)).toThrow(message);
  });
});

describe('findDoctypeEnd', () => {
  it('stops at the closing angle bracket of a plain declaration', () => {
    const source = '<!DOCTYPE rss>';
    expect(findDoctypeEnd(source, 2)).toBe(source.length);
  });

  it('skips angle brackets inside the internal subset', () => {
    const source = '<!DOCTYPE rss [<!ENTITY x "a>b">]>';
    expect(findDoctypeEnd(source, 2)).toBe(source.length);
  });

  it('rejects a declaration with no end', () => {
    expect(() => findDoctypeEnd('<!DOCTYPE rss [', 2)).toThrow(MalformedXmlError);
  });
});
