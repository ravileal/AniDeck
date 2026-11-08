/**
 * Nyaa browse-page reader — the seeder-ordered catalog, parsed without a DOM library.
 *
 * Nyaa answers two catalogs for the same term: the RSS endpoint answers the **newest 75** rows and
 * ignores `s`, `o` and `p`, while the browse page answers the same search ordered by seeders and
 * paged (75 rows per page). For a finished show the strongest packs are years old, so the RSS window
 * is the wrong window (measured 31 Oct 2026: series 7's browse page 1 carries a 142-seeder batch the
 * RSS never returns). This reader turns one browse page into the same `RawRelease` the RSS path
 * produces, so nothing downstream can tell the two apart.
 *
 * Deliberately dependency free: the page's `torrent-list` table is flat (one `<tr>` per release),
 * so a few anchored regexes are enough. A body without that table is not an empty page — it is a
 * broken answer and raises `IndexerUnavailableError`, exactly like an unparseable RSS body.
 */
import type { RawRelease } from './port.js';
import { IndexerUnavailableError } from './port.js';
import { decodeBtih, decodeEntities, nonEmpty, parseHumanSize } from './xml.js';

/** Nyaa's browse page answers 75 rows per page; a shorter page is the last one. */
export const NYAA_BROWSE_PAGE_SIZE = 75;

const NYAA_ORIGIN = 'https://nyaa.si';

/** `https://nyaa.si/?f=0&c=<category>&q=<title>&s=seeders&o=desc&p=<page>`. */
export function buildNyaaBrowseUrl(title: string, category: string, page: number): string {
  const query = encodeURIComponent(title);
  return `${NYAA_ORIGIN}/?f=0&c=${encodeURIComponent(category)}&q=${query}&s=seeders&o=desc&p=${page}`;
}

/** The rows of one browse page, in page order. `[]` for a page with no rows. */
export function parseNyaaBrowsePage(html: string): RawRelease[] {
  const table = findTorrentListTable(html);
  if (table === null) {
    throw new IndexerUnavailableError('nyaa: browse page without a torrent-list table', {
      indexer: 'nyaa',
    });
  }

  const releases: RawRelease[] = [];
  for (const row of table.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
    const release = toBrowseRelease(row[1] ?? '', row[2] ?? '');
    if (release !== null) releases.push(release);
  }
  return releases;
}

/** The body of the page's `torrent-list` table, or `null` when the page carries no such table. */
function findTorrentListTable(html: string): string | null {
  for (const match of html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)) {
    const attrs = readAttributes(match[1] ?? '');
    if (/\btorrent-list\b/.test(attrs['class'] ?? '')) return match[2] ?? '';
  }
  return null;
}

interface Anchor {
  readonly href: string;
  readonly title: string | null;
}

function readAnchors(html: string): Anchor[] {
  const anchors: Anchor[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = readAttributes(match[1] ?? '');
    const href = attrs['href'];
    if (href === undefined || href === '') continue;
    anchors.push({ href, title: nonEmpty(attrs['title']) });
  }
  return anchors;
}

interface Cell {
  readonly attrs: Readonly<Record<string, string>>;
  readonly text: string;
}

function readCells(html: string): Cell[] {
  const cells: Cell[] = [];
  for (const match of html.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)) {
    cells.push({
      attrs: readAttributes(match[1] ?? ''),
      text: textOf(match[2] ?? ''),
    });
  }
  return cells;
}

function readAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
  )) {
    const name = (match[1] ?? '').toLowerCase();
    if (name === '' || attrs[name] !== undefined) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function toBrowseRelease(rowAttrsSource: string, inner: string): RawRelease | null {
  const anchors = readAnchors(inner);

  const view = anchors.find((anchor) => VIEW_HREF.test(anchor.href));
  if (view === undefined) return null;
  const viewId = VIEW_HREF.exec(view.href)?.[1];
  const title = view.title ?? '';
  if (viewId === undefined || title === '') return null;

  const download = anchors.find((anchor) => DOWNLOAD_HREF.test(anchor.href));
  const torrentUrl = download === undefined ? null : absoluteNyaaUrl(download.href);
  const magnet = anchors.find((anchor) => anchor.href.toLowerCase().startsWith('magnet:'));
  const infoHash = magnet === undefined ? null : infohashFromMagnet(magnet.href);
  const categoryAnchor = anchors.find(
    (anchor) => anchor.title !== null && /[?&]c=\d/.test(anchor.href),
  );

  const cells = readCells(inner);
  const numbers = cells
    .filter((cell) => /\btext-center\b/.test(cell.attrs['class'] ?? '') && /^\d+$/.test(cell.text))
    .map((cell) => Number(cell.text));
  // The last three numeric text-center cells are seeders, leechers and completed downloads.
  const stats = numbers.length >= 3 ? numbers.slice(-3) : numbers;
  const sizeText = findSizeText(cells);

  const timestampMatch = /\bdata-timestamp\s*=\s*["']?(\d+)/i.exec(inner);
  const timestamp = timestampMatch?.[1];
  const rowAttrs = readAttributes(rowAttrsSource);
  const publishedMs = timestamp === undefined ? Number.NaN : Number(timestamp) * 1000;

  return {
    indexer: 'nyaa',
    title,
    guid: `${NYAA_ORIGIN}/view/${viewId}`,
    link: torrentUrl ?? '',
    torrentUrl,
    infoHash,
    size: parseHumanSize(sizeText),
    seeders: stats[0] ?? null,
    leechers: stats[1] ?? null,
    category: nonEmpty(categoryAnchor?.title ?? undefined),
    trusted: /\bsuccess\b/i.test(rowAttrs['class'] ?? ''),
    publishedAt: Number.isFinite(publishedMs) ? new Date(publishedMs) : null,
    raw: {
      'nyaa:download': download?.href ?? '',
      'nyaa:timestamp': timestamp ?? '',
    },
  };
}

const VIEW_HREF = /^(?:https?:\/\/[^/]+)?\/view\/(\d+)$/i;
const DOWNLOAD_HREF = /^(?:https?:\/\/[^/]+)?\/download\/(\d+)\.torrent$/i;
const SIZE_TEXT = /^\d+(?:\.\d+)?\s*[A-Za-z]+$/;

/** The size cell: the text-center cell Nyaa uses, else the documented fourth `<td>`. */
function findSizeText(cells: readonly Cell[]): string {
  const centered = cells.find(
    (cell) => /\btext-center\b/.test(cell.attrs['class'] ?? '') && SIZE_TEXT.test(cell.text),
  );
  if (centered !== undefined) return centered.text;

  const positional = cells[3];
  if (positional !== undefined && SIZE_TEXT.test(positional.text)) return positional.text;

  return cells.find((cell) => SIZE_TEXT.test(cell.text))?.text ?? '';
}

function infohashFromMagnet(href: string): string | null {
  const match = /urn:btih:([^&]+)/i.exec(href);
  return match === null ? null : decodeBtih(match[1]);
}

function absoluteNyaaUrl(href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  return `${NYAA_ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
}
