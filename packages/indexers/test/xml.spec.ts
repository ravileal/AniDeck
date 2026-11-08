import { describe, expect, it } from 'vitest';

import { readFixture } from './helpers.js';

import {
  MalformedXmlError,
  decodeBtih,
  decodeEntities,
  localName,
  normaliseInfoHash,
  parseFeed,
  parseFeedDate,
  parseHumanSize,
  parseXml,
  toIntOrNull,
} from '../src/xml.js';

describe('parseXml', () => {
  it('reads elements, attributes and nested text', () => {
    const root = parseXml('<rss version="2.0"><channel><title>a &amp; b</title></channel></rss>');
    expect(root.name).toBe('rss');
    expect(root.attrs['version']).toBe('2.0');
    const channel = root.children[0];
    expect(channel?.name).toBe('channel');
    expect(channel?.children[0]?.text).toBe('a & b');
  });

  it('keeps CDATA verbatim and decodes entities in normal text', () => {
    const root = parseXml('<a><x><![CDATA[1 &amp; 2 <b>]]></x><y>1 &amp; 2</y></a>');
    expect(root.children[0]?.text).toBe('1 &amp; 2 <b>');
    expect(root.children[1]?.text).toBe('1 & 2');
  });

  it('handles self-closing tags, comments, prolog and doctype', () => {
    const xml =
      '<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY x "y">]><!-- c --><rss><link href="u" rel="self"/></rss>';
    const root = parseXml(xml);
    expect(root.children[0]?.attrs['href']).toBe('u');
    expect(root.children[0]?.text).toBe('');
  });

  it('ignores the XML declaration and surrounding whitespace', () => {
    expect(parseXml('\n  <?xml version="1.0"?>\n  <a> </a>\n').name).toBe('a');
  });

  it.each([
    ['mismatched closing tag', '<a><b></c></a>'],
    ['unclosed element', '<a><b></b>'],
    ['no root element', '<?xml version="1.0"?>'],
    ['text outside the root', 'oops<a></a>'],
    ['unterminated comment', '<a><!-- x</a>'],
    ['unclosed CDATA', '<a><![CDATA[x</a>'],
    ['unquoted attribute', '<a b=c></a>'],
    ['second root element', '<a></a><b></b>'],
    ['empty document', ''],
  ])('throws MalformedXmlError on %s', (_label, xml) => {
    expect(() => parseXml(xml)).toThrow(MalformedXmlError);
  });

  it('throws on a real capture truncated mid-tag', () => {
    expect(() => parseXml(readFixture('nyaa-malformed-truncated.xml'))).toThrow(MalformedXmlError);
  });
});

describe('parseFeed', () => {
  it('reads the real Nyaa channel and its 12 kept items', () => {
    const feed = parseFeed(readFixture('nyaa-1_2-yagate-kimi-ni-naru.xml'));
    expect(feed.title).toBe('Nyaa - "Yagate Kimi ni Naru" - Torrent File RSS');
    expect(feed.entries).toHaveLength(12);

    const first = feed.entries[0];
    expect(first?.guid).toBe('https://nyaa.si/view/1998395');
    expect(first?.link).toBe('https://nyaa.si/download/1998395.torrent');
    expect(first?.fields['nyaa:infoHash']).toBe('41b07537d65d727884d940efbe108f9873f286f3');
    expect(first?.fields['nyaa:seeders']).toBe('28');
    expect(first?.fields['nyaa:size']).toBe('2.7 GiB');
    expect(first?.fields['nyaa:category']).toBe('Anime - English-translated');
    expect(first?.fields['nyaa:trusted']).toBe('No');
    expect(first?.category).toBe('Anime - English-translated');
    expect(first?.pubDate).toBe('Sat, 26 Jul 2025 20:18:52 -0000');
  });

  it('reads the real TokyoTosho channel and its 12 kept items', () => {
    const feed = parseFeed(readFixture('tokyotosho-yagate-kimi-ni-naru.xml'));
    expect(feed.title).toBe('Yagate Kimi ni Naru - Tokyo Toshokan');
    expect(feed.entries).toHaveLength(12);
    expect(feed.entries[0]?.category).toBe('Anime');
    expect(feed.entries[0]?.guid).toBe('https://www.tokyotosho.info/details.php?id=1370193');
    expect(feed.entries[0]?.fields['description']).toContain('Size: 553.05KB');
  });

  it('returns zero entries for a real empty search without throwing', () => {
    const feed = parseFeed(readFixture('nyaa-empty-search.xml'));
    expect(feed.entries).toEqual([]);
    expect(feed.title).toContain('zzqqxvjkw');
  });

  it('supports Atom feeds (entry/id/href link)', () => {
    const feed = parseFeed(
      '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title>' +
        '<entry><title>E1</title><id>urn:1</id><link rel="alternate" href="https://e/1"/>' +
        '<updated>2026-10-30T03:00:00.000Z</updated><category term="Anime"/></entry></feed>',
    );
    expect(feed.entries).toHaveLength(1);
    expect(feed.entries[0]?.guid).toBe('urn:1');
    expect(feed.entries[0]?.link).toBe('https://e/1');
    expect(feed.entries[0]?.category).toBe('Anime');
    expect(feed.entries[0]?.pubDate).toBe('2026-10-30T03:00:00.000Z');
  });

  it('rejects a document that is XML but not a feed', () => {
    expect(() => parseFeed('<html><body/></html>')).toThrow(MalformedXmlError);
  });
});

describe('coercions', () => {
  it('decodes named and numeric entities', () => {
    expect(decodeEntities('&#34;q&#34; &amp; &lt;x&gt; &apos;')).toBe('"q" & <x> \'');
    expect(decodeEntities('&#x41;&#66;')).toBe('AB');
    expect(decodeEntities('&unknown; &')).toBe('&unknown; &');
  });

  it('parses feed sizes into bytes', () => {
    expect(parseHumanSize('2.7 GiB')).toBe(2_899_102_925);
    expect(parseHumanSize('553.05KB')).toBe(553_050);
    expect(parseHumanSize('14.5 GiB')).toBe(15_569_256_448);
    expect(parseHumanSize('1.4 GB')).toBe(1_400_000_000);
    expect(parseHumanSize('295.0 MiB')).toBe(309_329_920);
    expect(parseHumanSize('N/A')).toBe(0);
    expect(parseHumanSize('')).toBe(0);
  });

  it('parses feed dates and rejects garbage', () => {
    expect(parseFeedDate('Sat, 26 Jul 2025 20:18:52 -0000')?.toISOString()).toBe(
      '2025-07-26T20:18:52.000Z',
    );
    expect(parseFeedDate('Sun, 22 Sep 2019 22:26:04 GMT')?.toISOString()).toBe(
      '2019-09-22T22:26:04.000Z',
    );
    expect(parseFeedDate('garbage')).toBeNull();
    expect(parseFeedDate('')).toBeNull();
  });

  it('keeps missing integers as null instead of zero', () => {
    expect(toIntOrNull('28')).toBe(28);
    expect(toIntOrNull(' 0 ')).toBe(0);
    expect(toIntOrNull('')).toBeNull();
    expect(toIntOrNull(undefined)).toBeNull();
    expect(toIntOrNull('3.5')).toBeNull();
  });

  it('normalises infohashes and rejects base32', () => {
    expect(normaliseInfoHash('41B07537D65D727884D940EFBE108F9873F286F3')).toBe(
      '41b07537d65d727884d940efbe108f9873f286f3',
    );
    expect(normaliseInfoHash('U5XJEJ5UEQ3E4E6HQX6INGFS7ZDHH3P5')).toBeNull();
    expect(normaliseInfoHash(undefined)).toBeNull();
  });

  it('decodes a base32 btih to hex', () => {
    expect(decodeBtih('U5XJEJ5UEQ3E4E6HQX6INGFS7ZDHH3P5')).toBe(
      'a76e9227b424364e13c785fc8698b2fe4673edfd',
    );
    expect(decodeBtih('u5xjej5ueq3e4e6hqx6ingfs7zdhh3p5')).toBe(
      'a76e9227b424364e13c785fc8698b2fe4673edfd',
    );
    expect(decodeBtih('41B07537D65D727884D940EFBE108F9873F286F3')).toBe(
      '41b07537d65d727884d940efbe108f9873f286f3',
    );
    expect(decodeBtih('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBe('0'.repeat(40));
    expect(decodeBtih('not-a-hash')).toBeNull();
    expect(decodeBtih(undefined)).toBeNull();
    expect(decodeBtih('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBeNull();
    expect(decodeBtih('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBeNull();
  });

  it('strips namespace prefixes', () => {
    expect(localName('nyaa:seeders')).toBe('seeders');
    expect(localName('title')).toBe('title');
  });
});
