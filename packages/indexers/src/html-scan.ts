/**
 * The HTML primitives the browse-page reader is built from — attribute coercion, text extraction,
 * anchors and table cells.
 *
 * Nyaa's browse page is not XML: attributes may be unquoted-free, markup is nested, and the reader
 * only needs a handful of anchored scans. Everything here is tolerant by design — a fragment that
 * does not match simply yields fewer attributes, anchors or cells — because a page with one broken
 * row must still answer its other rows. Structural failure (no table at all) is the caller's
 * decision, not this module's.
 */
import { decodeEntities } from './xml-entities.js';
import { nonEmpty } from './xml-coerce.js';

export interface HtmlAnchor {
  readonly href: string;
  readonly title: string | null;
}

export interface HtmlCell {
  readonly attrs: Readonly<Record<string, string>>;
  readonly text: string;
}

const ATTRIBUTE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ANCHOR = /<a\b([^>]*)>/gi;
const CELL = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
const TAG = /<[^>]*>/g;
const RUN_OF_SPACES = /\s+/g;

/** Attribute source → lowercase name/value map; the first occurrence of a name wins. */
export function readHtmlAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = (match[1] ?? '').toLowerCase();
    if (name === '' || attrs[name] !== undefined) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/** Markup → single-spaced, entity-decoded text. */
export function htmlText(html: string): string {
  return decodeEntities(html.replace(TAG, ' ')).replace(RUN_OF_SPACES, ' ').trim();
}

/** Every `<a>` that carries a non-empty `href`, in document order. */
export function readAnchors(html: string): HtmlAnchor[] {
  const anchors: HtmlAnchor[] = [];
  for (const match of html.matchAll(ANCHOR)) {
    const attrs = readHtmlAttributes(match[1] ?? '');
    const href = attrs['href'];
    if (href === undefined || href === '') continue;
    anchors.push({ href, title: nonEmpty(attrs['title']) });
  }
  return anchors;
}

/** Every `<td>` with its attributes and its text, in document order. */
export function readCells(html: string): HtmlCell[] {
  const cells: HtmlCell[] = [];
  for (const match of html.matchAll(CELL)) {
    cells.push({ attrs: readHtmlAttributes(match[1] ?? ''), text: htmlText(match[2] ?? '') });
  }
  return cells;
}
