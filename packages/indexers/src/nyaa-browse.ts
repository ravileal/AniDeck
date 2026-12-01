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
 *
 * This module owns the page: the URL shape, the table lookup and the row walk. Turning one `<tr>`
 * into a release is `nyaa-browse-row`; the attribute, anchor and cell scans are `html-scan`.
 */
import { readHtmlAttributes } from './html-scan.js';
import { toBrowseRelease } from './nyaa-browse-row.js';
import type { RawRelease } from './port.js';
import { IndexerUnavailableError } from './port.js';

/** Nyaa's browse page answers 75 rows per page; a shorter page is the last one. */
export const NYAA_BROWSE_PAGE_SIZE = 75;

const NYAA_ORIGIN = 'https://nyaa.si';

const TABLE = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
const ROW = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
const TORRENT_LIST_CLASS = /\btorrent-list\b/;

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
  for (const row of table.matchAll(ROW)) {
    const release = toBrowseRelease(row[1] ?? '', row[2] ?? '');
    if (release !== null) releases.push(release);
  }
  return releases;
}

/** The body of the page's `torrent-list` table, or `null` when the page carries no such table. */
function findTorrentListTable(html: string): string | null {
  for (const match of html.matchAll(TABLE)) {
    const attrs = readHtmlAttributes(match[1] ?? '');
    if (TORRENT_LIST_CLASS.test(attrs['class'] ?? '')) return match[2] ?? '';
  }
  return null;
}
