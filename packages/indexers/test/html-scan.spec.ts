import { describe, expect, it } from 'vitest';

import { htmlText, readAnchors, readCells, readHtmlAttributes } from '../src/html-scan.js';

/**
 * The HTML primitives the browse reader composes, each on a small inline fragment. These are the
 * tolerant scans: an anchor without `href` or a cell with nested markup must degrade, not throw.
 */
describe('readHtmlAttributes', () => {
  it('lowercases names, decodes entities and keeps the first occurrence', () => {
    const attrs = readHtmlAttributes(' HREF="/x?a=1&amp;b=2" class="a" Class="b" data-id=\'7\' ');

    expect(attrs).toEqual({ href: '/x?a=1&b=2', class: 'a', 'data-id': '7' });
  });

  it('ignores attributes that carry no value', () => {
    expect(readHtmlAttributes(' disabled checked="yes"')).toEqual({ checked: 'yes' });
  });
});

describe('htmlText', () => {
  it('strips nested markup, collapses whitespace and decodes entities', () => {
    expect(htmlText(' <b>2.7</b>   GiB\n&amp; more ')).toBe('2.7 GiB & more');
  });
});

describe('readAnchors', () => {
  it('keeps every anchor with a non-empty href and its title', () => {
    const anchors = readAnchors(
      '<a href="/view/1" title="Seeders &amp; co">x</a><a name="top">y</a><a href="">z</a>',
    );

    expect(anchors).toEqual([{ href: '/view/1', title: 'Seeders & co' }]);
  });

  it('answers a null title when the anchor has none', () => {
    expect(readAnchors('<a href="/download/2.torrent"></a>')).toEqual([
      { href: '/download/2.torrent', title: null },
    ]);
  });
});

describe('readCells', () => {
  it('reads each cell’s attributes and its markup-free text', () => {
    const cells = readCells(
      '<td class="text-center">1.5 GiB</td><td data-timestamp="1700000000"><a href="/x">a b</a></td>',
    );

    expect(cells).toEqual([
      { attrs: { class: 'text-center' }, text: '1.5 GiB' },
      { attrs: { 'data-timestamp': '1700000000' }, text: 'a b' },
    ]);
  });

  it('answers [] for a fragment without cells', () => {
    expect(readCells('<tr><th>Category</th></tr>')).toEqual([]);
  });
});
