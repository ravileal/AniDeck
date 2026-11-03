/**
 * The torrent's own page as a scoring input (T14.1).
 *
 * A feed title is short on purpose; the release page is where a group states *which* subtitle
 * tracks it ships ("Legendas: PT-BR / Inglês", "Softsub", "内嵌简繁"). Reading it costs one request
 * per release, so it is not part of the title pass: `parse.ts` only consults a description when one
 * is handed to it, and the api decides *when* to fetch (see `release-descriptions` on the api side).
 *
 * Extraction is per site and deliberately narrow: only the description container is read, never the
 * whole page, because Nyaa's chrome already says "English-translated" and would price every release
 * as `eng`. TokyoTosho keeps the release note in its details table's `Comment:` cell; the neighbouring
 * `Torrent Name:` row would read every Erai-raws pack as `[Multiple Subtitle]`, which is exactly the
 * class the page is read to correct. An unknown site says "no support" instead of guessing.
 *
 * Nothing here reads the clock and nothing caches: the api owns the cache, this module owns the
 * HTML → text rule.
 */
import { fetchText, type FetchOptions } from './http.js';
import type { IndexerId } from './port.js';
import { decodeEntities } from './xml.js';

/** What a release page states, normalised. */
export interface ReleaseDescription {
  /** Page URL the text came from (the cache key on the api side). */
  readonly url: string;
  /** Whitespace-collapsed text of the description container, capped at {@link MAX_DESCRIPTION_CHARS}. */
  readonly text: string;
  /** File names listed by the page (`[Group] Show - 01.ptbr.ass`), used as extra subtitle evidence. */
  readonly files: readonly string[];
}

/** Cap on the text kept (and cached): a release note is a paragraph, not a blog post. */
export const MAX_DESCRIPTION_CHARS = 4000;

/** Sites this module knows how to read, and which container each one keeps its release note in. */
type DescriptionSite = 'nyaa' | 'tokyotosho';

const SUPPORTED_HOSTS: Readonly<Record<string, DescriptionSite>> = {
  'nyaa.si': 'nyaa',
  'www.nyaa.si': 'nyaa',
  'tokyotosho.info': 'tokyotosho',
  'www.tokyotosho.info': 'tokyotosho',
};

/** `true` when `url` is a page this module can extract a description from. */
export function supportsDescription(url: string): boolean {
  return siteOf(url) !== null;
}

function siteOf(url: string): DescriptionSite | null {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url.trim());
  if (match === null) return null;
  return SUPPORTED_HOSTS[match[1]!.toLowerCase()] ?? null;
}

/** Strip tags, decode entities and collapse whitespace; `<br>` and `</p>` become line breaks. */
export function htmlToText(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const withBreaks = withoutScripts.replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, '\n');
  const text = decodeEntities(withBreaks.replace(/<[^>]*>/g, ' '));
  return text
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/**
 * The inner HTML of the element whose opening tag carries `marker` (`id="torrent-description"`).
 *
 * A plain non-greedy `[\s\S]*?</div>` stops at the first nested `</div>`, which is exactly where a
 * release note usually puts its list, so the scanner counts `div` open/close pairs.
 */
export function innerBlock(html: string, marker: string): string {
  const markerAt = html.indexOf(marker);
  if (markerAt < 0) return '';
  const tagEnd = html.indexOf('>', markerAt);
  if (tagEnd < 0) return '';

  const openTag = /<\s*([a-z0-9]+)/gi;
  openTag.lastIndex = html.lastIndexOf('<', markerAt);
  const opening = openTag.exec(html);
  if (opening === null) return '';
  const tag = opening[1]!.toLowerCase();

  const scanner = new RegExp(`<\\s*(/?)${tag}\\b[^>]*>`, 'gi');
  scanner.lastIndex = tagEnd + 1;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(html)) !== null) {
    const closing = match[1] === '/';
    const selfClosing = /\/>$/.test(match[0]);
    if (closing) depth -= 1;
    else if (!selfClosing) depth += 1;
    if (depth === 0) return html.slice(tagEnd + 1, match.index);
  }
  return html.slice(tagEnd + 1);
}

/** File names Nyaa lists under "File list". */
export function extractFileNames(html: string): string[] {
  const names: string[] = [];
  const pattern = /<li>\s*<i class="fa fa-file"><\/i>\s*([^<]+?)\s*<span/gi;
  for (const match of html.matchAll(pattern)) {
    const name = decodeEntities(match[1]!).trim();
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * The **Comment** cell of a TokyoTosho details page.
 *
 * The page keeps its release note in a two-cell list: `<li class="detailsleft">Comment:</li>`
 * followed by the next `<li class="detailsright">` block. Only that pair is returned — the title
 * row (`… [Multiple Subtitle]`), `Filesize:`, `Website:` and the tracker list sit in the same table
 * and must never become evidence.
 */
function tokyotoshoComment(html: string): string {
  const label =
    /<li\b[^>]*\bclass=["'][^"']*\bdetailsleft\b[^"']*["'][^>]*>\s*Comment:\s*<\/li>/i.exec(html);
  if (label === null) return '';
  const after = html.slice(label.index + label[0].length);
  const cell = /<li\b[^>]*\bclass=["'][^"']*\bdetailsright\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/i.exec(
    after,
  );
  return cell?.[1] ?? '';
}

/**
 * Turn one release page into a {@link ReleaseDescription}.
 *
 * Returns `null` when the site is not supported or the page has no description container at all —
 * "this release states nothing" and "this module cannot read this site" must not look the same to
 * the caller, so the second case never reaches the cache. An empty TokyoTosho `Comment:` cell is
 * the first case too: the page was readable and stated nothing.
 */
export function parseDescriptionPage(url: string, html: string): ReleaseDescription | null {
  const site = siteOf(url);
  if (site === null) return null;

  if (site === 'tokyotosho') {
    const text = htmlToText(tokyotoshoComment(html)).slice(0, MAX_DESCRIPTION_CHARS);
    if (text === '') return null;
    return { url: url.trim(), text, files: [] };
  }

  const block = innerBlock(html, 'id="torrent-description"');
  if (block === '') return null;
  const text = htmlToText(block).slice(0, MAX_DESCRIPTION_CHARS);
  const files = extractFileNames(html);
  return { url: url.trim(), text, files };
}

/**
 * Fetch and extract one release page.
 *
 * Throws `IndexerUnavailableError` (through `fetchText`) on a network/HTTP failure so the caller can
 * tell "the site is down" from "the release says nothing"; scoring treats both as neutral.
 */
export async function fetchReleaseDescription(
  url: string,
  options: FetchOptions = {},
): Promise<ReleaseDescription | null> {
  if (!supportsDescription(url)) return null;
  const html = await fetchText(url, options);
  return parseDescriptionPage(url, html);
}

/** Indexers whose feeds carry a page URL this module understands (for the api's gate). */
export const DESCRIPTION_INDEXERS: readonly IndexerId[] = ['nyaa', 'tokyotosho'];
