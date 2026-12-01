/**
 * Feed mapping for the hand-rolled reader: RSS 2.0 `<rss><channel>` and Atom `<feed>` onto the
 * flat `Feed`/`FeedEntry` shape the indexers consume.
 *
 * `fields` keeps every leaf child of an entry as `name -> text` plus `name@attr` for its
 * attributes, so an adapter reads a namespace element (`nyaa:seeders`) without the reader having
 * to know the namespace. The entry-level `link`, `guid`, `pubDate` and `category` are the
 * documented fallback ladders; the first non-empty term wins.
 */
import { MalformedXmlError } from './xml-errors.js';
import type { XmlElement } from './xml-tree.js';
import { parseXml } from './xml-tree.js';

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
  const channel = findChannel(root);
  if (channel === undefined) {
    throw new MalformedXmlError(`expected <rss><channel> or <feed>, found <${root.name}>`);
  }

  const entries = channel.children.filter(isEntryElement).map(toEntry);
  return { title: childText(channel, 'title'), entries };
}

/** `<rss><channel>` answers its channel child; `<feed>` is the channel itself. */
function findChannel(root: XmlElement): XmlElement | undefined {
  const rootName = localName(root.name);
  if (rootName === 'feed') return root;
  if (rootName === 'rss') {
    return root.children.find((child) => localName(child.name) === 'channel');
  }
  return undefined;
}

function isEntryElement(child: XmlElement): boolean {
  const name = localName(child.name);
  return name === 'item' || name === 'entry';
}

function toEntry(element: XmlElement): FeedEntry {
  const fields = collectFields(element);
  return {
    title: fields['title'] ?? '',
    link: firstNonEmpty(fields['link'], fields['link@href'], fields['guid'] ?? ''),
    guid: entryGuid(fields),
    pubDate: firstNonEmpty(
      fields['pubDate'] ?? '',
      fields['published'] ?? '',
      fields['updated'] ?? '',
    ),
    category: entryCategory(fields),
    fields: Object.freeze(fields),
  };
}

/** Every leaf child as `name -> text`, plus `name@attr`; the first occurrence of a key wins. */
function collectFields(element: XmlElement): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const child of element.children) {
    const value = allText(child).trim();
    if (value !== '' && fields[child.name] === undefined) fields[child.name] = value;
    for (const [key, attr] of Object.entries(child.attrs)) {
      const composite = `${child.name}@${key}`;
      if (fields[composite] === undefined) fields[composite] = attr;
    }
  }
  return fields;
}

/** `<guid>` first, then Atom's `<id>`, then the link, then the title. */
function entryGuid(fields: Readonly<Record<string, string>>): string {
  return firstNonEmpty(
    fields['guid'] ?? '',
    fields['id'] ?? '',
    fields['link'],
    fields['link@href'],
    fields['title'] ?? '',
  );
}

/** `<category>`, then Atom's `term` attribute, then Nyaa's namespaced elements. */
function entryCategory(fields: Readonly<Record<string, string>>): string {
  return firstNonEmpty(
    fields['category'] ?? '',
    fields['category@term'] ?? '',
    fields['nyaa:category'] ?? '',
    fields['nyaa:categoryId'] ?? '',
  );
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
