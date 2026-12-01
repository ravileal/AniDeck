/**
 * One browse-page `<tr>` → one `RawRelease`.
 *
 * The row is Nyaa's flat shape: a category anchor, the `/view/<id>` anchor carrying the title, a
 * download anchor, a magnet link, and cells whose classes carry the numbers. Every lookup is
 * tolerant — a row without a view link or a title is skipped by the caller, a row without a
 * download or magnet simply answers `null` for it — because a single broken row must not cost the
 * page. The page-level walk lives in `nyaa-browse`.
 */
import type { HtmlAnchor, HtmlCell } from './html-scan.js';
import { readAnchors, readCells, readHtmlAttributes } from './html-scan.js';
import type { RawRelease } from './port.js';
import { decodeBtih, nonEmpty, parseHumanSize } from './xml.js';

const NYAA_ORIGIN = 'https://nyaa.si';

const VIEW_HREF = /^(?:https?:\/\/[^/]+)?\/view\/(\d+)$/i;
const DOWNLOAD_HREF = /^(?:https?:\/\/[^/]+)?\/download\/(\d+)\.torrent$/i;
const CATEGORY_HREF = /[?&]c=\d/;
const MAGNET_PREFIX = 'magnet:';
const MAGNET_URN = /urn:btih:([^&]+)/i;
const TIMESTAMP = /\bdata-timestamp\s*=\s*["']?(\d+)/i;
const TRUSTED_ROW = /\bsuccess\b/i;
const TEXT_CENTER = /\btext-center\b/;
const NUMERIC_TEXT = /^\d+$/;
const SIZE_TEXT = /^\d+(?:\.\d+)?\s*[A-Za-z]+$/;

/** One `<tr>` after the scans: what identifies the release and what it carries. */
interface BrowseRow {
  readonly title: string;
  readonly viewId: string;
  readonly downloadHref: string;
  readonly torrentUrl: string | null;
  readonly infoHash: string | null;
  readonly category: string | null;
  readonly cells: readonly HtmlCell[];
  readonly timestamp: string | undefined;
  readonly publishedAt: Date | null;
  readonly trusted: boolean;
}

/**
 * Map one row (`rowAttrsSource` is the `<tr>`'s own attributes, `inner` its markup) onto the
 * release shape; `null` when the row has no usable `/view/<id>` link with a title.
 */
export function toBrowseRelease(rowAttrsSource: string, inner: string): RawRelease | null {
  const row = readBrowseRow(rowAttrsSource, inner);
  if (row === null) return null;

  const stats = browseStats(row.cells);
  return {
    indexer: 'nyaa',
    title: row.title,
    guid: `${NYAA_ORIGIN}/view/${row.viewId}`,
    link: row.torrentUrl ?? '',
    torrentUrl: row.torrentUrl,
    infoHash: row.infoHash,
    size: parseHumanSize(findSizeText(row.cells)),
    seeders: stats[0] ?? null,
    leechers: stats[1] ?? null,
    category: row.category,
    trusted: row.trusted,
    publishedAt: row.publishedAt,
    raw: {
      'nyaa:download': row.downloadHref,
      'nyaa:timestamp': row.timestamp ?? '',
    },
  };
}

/** Read the row's anchors, cells and row attributes; `null` when it has no usable view link. */
function readBrowseRow(rowAttrsSource: string, inner: string): BrowseRow | null {
  const anchors = readAnchors(inner);
  const view = findView(anchors);
  if (view === null) return null;

  const links = rowLinks(anchors);
  const timestampMatch = TIMESTAMP.exec(inner);
  const timestamp = timestampMatch === null ? undefined : timestampMatch[1];
  const publishedMs = timestamp === undefined ? Number.NaN : Number(timestamp) * 1000;

  return {
    title: view.title,
    viewId: view.id,
    downloadHref: links.download?.href ?? '',
    torrentUrl: links.download === undefined ? null : absoluteNyaaUrl(links.download.href),
    infoHash: links.magnet === undefined ? null : infohashFromMagnet(links.magnet.href),
    category: nonEmpty(links.category?.title ?? undefined),
    cells: readCells(inner),
    timestamp,
    publishedAt: toDateOrNull(publishedMs),
    trusted: isTrustedRow(rowAttrsSource),
  };
}

interface RowIdentity {
  readonly id: string;
  readonly title: string;
}

/** The `/view/<id>` anchor: the row's identity and the title the page gives it. */
function findView(anchors: readonly HtmlAnchor[]): RowIdentity | null {
  const anchor = anchors.find((candidate) => VIEW_HREF.test(candidate.href));
  if (anchor === undefined || anchor.title === null || anchor.title === '') return null;
  const id = VIEW_HREF.exec(anchor.href)?.[1];
  if (id === undefined) return null;
  return { id, title: anchor.title };
}

interface RowLinks {
  readonly download: HtmlAnchor | undefined;
  readonly magnet: HtmlAnchor | undefined;
  readonly category: HtmlAnchor | undefined;
}

/** The three anchors a row may carry beyond its title: torrent, magnet and category. */
function rowLinks(anchors: readonly HtmlAnchor[]): RowLinks {
  return {
    download: anchors.find((anchor) => DOWNLOAD_HREF.test(anchor.href)),
    magnet: anchors.find((anchor) => anchor.href.toLowerCase().startsWith(MAGNET_PREFIX)),
    category: anchors.find((anchor) => anchor.title !== null && CATEGORY_HREF.test(anchor.href)),
  };
}

/**
 * Seeders and leechers from the numeric `text-center` cells. The last three of them are seeders,
 * leechers and completed downloads; a row with fewer than three keeps its numbers as they are.
 */
function browseStats(cells: readonly HtmlCell[]): readonly number[] {
  const numbers = cells
    .filter((cell) => isCentered(cell) && NUMERIC_TEXT.test(cell.text))
    .map((cell) => Number(cell.text));
  return numbers.length >= 3 ? numbers.slice(-3) : numbers;
}

/** The size cell: the text-center cell Nyaa uses, else the documented fourth `<td>`. */
function findSizeText(cells: readonly HtmlCell[]): string {
  const centered = cells.find((cell) => isCentered(cell) && SIZE_TEXT.test(cell.text));
  if (centered !== undefined) return centered.text;

  const positional = cells[3];
  if (positional !== undefined && SIZE_TEXT.test(positional.text)) return positional.text;

  return cells.find((cell) => SIZE_TEXT.test(cell.text))?.text ?? '';
}

function isCentered(cell: HtmlCell): boolean {
  return TEXT_CENTER.test(cell.attrs['class'] ?? '');
}

/** Nyaa marks a trusted release with `success` on the row. */
function isTrustedRow(attrsSource: string): boolean {
  return TRUSTED_ROW.test(readHtmlAttributes(attrsSource)['class'] ?? '');
}

/** A finite timestamp in milliseconds → `Date`; `NaN` (no `data-timestamp`) → `null`. */
function toDateOrNull(ms: number): Date | null {
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function infohashFromMagnet(href: string): string | null {
  const match = MAGNET_URN.exec(href);
  return match === null ? null : decodeBtih(match[1]);
}

function absoluteNyaaUrl(href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  return `${NYAA_ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
}
