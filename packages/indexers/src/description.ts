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

/** One file of the torrent, as the page lists it. `size` is bytes, `null` when unreadable. */
export interface ReleaseFile {
  readonly name: string;
  readonly size: number | null;
}

/** What a release page states, normalised. */
export interface ReleaseDescription {
  /** Page URL the text came from (the cache key on the api side). */
  readonly url: string;
  /** Whitespace-collapsed text of the description container, capped at {@link MAX_DESCRIPTION_CHARS}. */
  readonly text: string;
  /** File names listed by the page (`[Group] Show - 01.ptbr.ass`), used as extra subtitle evidence. */
  readonly files: readonly string[];
  /**
   * File name → size in bytes (T22.2). `{}` when the page lists no readable size; `null` only for a
   * cache row written before sizes were extracted.
   */
  readonly fileSizes?: Readonly<Record<string, number>> | null;
  /**
   * Absolute URLs the page itself points at, in page order and deduped (max 3), from its reference
   * rows only. A pointer, never evidence: nothing here is parsed for a language (T18.5).
   */
  readonly references?: readonly string[];
}

/**
 * Cap on the text kept (and cached): a release note is a paragraph, not a blog post.
 *
 * The window is **two-sided**: a MediaInfo dump states its stream list at the *end* of the release
 * note, so keeping only the prefix of a long description cuts the subtitle tracks off the page. A
 * text longer than the cap keeps its first half and its last half, joined by one elision line; a
 * text that fits is returned unchanged.
 */
export const MAX_DESCRIPTION_CHARS = 4000;

/** The line that marks the elided middle of a text longer than {@link MAX_DESCRIPTION_CHARS}. */
const DESCRIPTION_ELISION = '\n…\n';

/**
 * Keep at most {@link MAX_DESCRIPTION_CHARS} characters, preserving both ends of a long text.
 *
 * A MediaInfo dump grows downward (`General`, `Video`, `Audio`, then `Text`), so a prefix cut hides
 * exactly the subtitle evidence the page carries. The elision line is counted against the same cap,
 * so the cache row stays bounded by the constant.
 */
function windowDescriptionText(text: string): string {
  if (text.length <= MAX_DESCRIPTION_CHARS) return text;
  const half = Math.floor((MAX_DESCRIPTION_CHARS - DESCRIPTION_ELISION.length) / 2);
  const head = text.slice(0, half);
  const tail = text.slice(text.length - half);
  return `${head.trimEnd()}${DESCRIPTION_ELISION}${tail.trimStart()}`;
}

/** Cap on the pointers kept from one page: a release needs one readable page, not a link farm. */
const MAX_DESCRIPTION_REFERENCES = 3;

/** Sites this module knows how to read, and which container each one keeps its release note in. */
const SUPPORTED_HOSTS: Readonly<Record<string, IndexerId>> = {
  'nyaa.si': 'nyaa',
  'www.nyaa.si': 'nyaa',
  'tokyotosho.info': 'tokyotosho',
  'www.tokyotosho.info': 'tokyotosho',
};

/** `true` when `url` is a page this module can extract a description from. */
export function supportsDescription(url: string): boolean {
  return siteOf(url) !== null;
}

/** The configured indexer id whose page this URL is, or `null` when this module cannot read it. */
export function descriptionIndexerFor(url: string): IndexerId | null {
  return siteOf(url);
}

function siteOf(url: string): IndexerId | null {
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

/** Units a release page prints, with the multiplier each one means in bytes. */
const SIZE_UNITS: Readonly<Record<string, number>> = {
  B: 1,
  KB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
  TB: 1000 ** 4,
  KIB: 1024,
  MIB: 1024 ** 2,
  GIB: 1024 ** 3,
  TIB: 1024 ** 4,
};

/**
 * Shape of the description this module produces (T22.3).
 *
 * Bumped whenever the extractor learns to read a page differently, so a cached row written by an
 * older parser is re-read instead of being trusted forever. T22.2 wrote rows at version 0; version 2
 * is the parser that accepts the parenthesised size Nyaa prints (`(1.0 GiB)`); version 3 reads the
 * reference rows too (T33.1), so a version-2 row must not be trusted to have no pointer. Version 4
 * keeps a two-sided window instead of a prefix (T35.3), so a row cached by the prefix-capped parser
 * may be missing the MediaInfo subtitle tracks at its end and must be re-read.
 */
export const DESCRIPTION_PARSER_VERSION = 4;

/**
 * `1.3 GiB` → bytes (T22.2). `*iB` units are binary (1024), `B/KB/MB/GB/TB` decimal (1000); a comma
 * is accepted as the decimal separator. A size Nyaa prints inside parentheses (`(1.0 GiB)`, T22.3)
 * is unwrapped first, one pair only and with nothing around it. Anything else — an unknown unit, an
 * empty span, a zero or a non-finite result — is `null`, never `NaN` and never `0`.
 */
export function parseFileSize(text: string): number | null {
  const trimmed = text.trim();
  const wrapped = /^\(([^()]*)\)$/.exec(trimmed);
  const candidate = wrapped === null ? trimmed : wrapped[1]!.trim();
  const match = /^([0-9]+(?:[.,][0-9]+)?)\s*([A-Za-z]+)$/.exec(candidate);
  if (match === null) return null;
  const multiplier = SIZE_UNITS[match[2]!.toUpperCase()];
  if (multiplier === undefined) return null;
  const value = Number.parseFloat(match[1]!.replace(',', '.'));
  if (!Number.isFinite(value)) return null;
  const bytes = Math.round(value * multiplier);
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

/**
 * Files Nyaa lists under "File list" (T22.2), each with the size its `<span class="file-size">`
 * states. A span that is missing or unreadable leaves `size: null` and the name in place.
 */
export function extractReleaseFiles(html: string): ReleaseFile[] {
  const files: ReleaseFile[] = [];
  const pattern =
    /<li>\s*<i class="fa fa-file"><\/i>\s*([^<]+)\s*(?:<span[^>]*>([\s\S]*?)<\/span>)?/gi;
  for (const match of html.matchAll(pattern)) {
    const name = decodeEntities(match[1]!).trim();
    if (name === '' || files.some((file) => file.name === name)) continue;
    files.push({ name, size: parseFileSize(decodeEntities(match[2] ?? '')) });
  }
  return files;
}

/** File names Nyaa lists under "File list". */
export function extractFileNames(html: string): string[] {
  return extractReleaseFiles(html).map((file) => file.name);
}

/**
 * The inner HTML of the `detailsright` cell that follows the `label:` `detailsleft` cell on a
 * TokyoTosho details page.
 *
 * One scanner for both callers: the `Comment:` cell is the release note, and the `Website:` cell is
 * the reference row the hop follows. The title row (`… [Multiple Subtitle]`), `Filesize:` and the
 * tracker list sit in the same table and must never become evidence.
 */
function tokyotoshoCell(html: string, label: string): string {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const marker = new RegExp(
    `<li\\b[^>]*\\bclass=["'][^"']*\\bdetailsleft\\b[^"']*["'][^>]*>\\s*${escaped}:\\s*</li>`,
    'i',
  ).exec(html);
  if (marker === null) return '';
  const after = html.slice(marker.index + marker[0].length);
  const cell = /<li\b[^>]*\bclass=["'][^"']*\bdetailsright\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/i.exec(
    after,
  );
  return cell?.[1] ?? '';
}

/** The **Comment** cell of a TokyoTosho details page; the only text the parser reads there. */
function tokyotoshoComment(html: string): string {
  return tokyotoshoCell(html, 'Comment');
}

/** Every absolute `http(s)` href inside `html`, entity-decoded, appended to `into` in page order. */
function collectHttpHrefs(html: string, into: string[]): void {
  for (const match of html.matchAll(/\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
    into.push(decodeEntities(match[1]!).trim());
  }
}

/** Dedupe in page order and keep at most {@link MAX_DESCRIPTION_REFERENCES}. */
function capReferences(urls: readonly string[]): string[] {
  const kept: string[] = [];
  for (const url of urls) {
    if (url === '' || kept.includes(url)) continue;
    kept.push(url);
    if (kept.length === MAX_DESCRIPTION_REFERENCES) break;
  }
  return kept;
}

/**
 * The pages a TokyoTosho row points at: the `Website:` value cell first, then every link the
 * `Comment:` cell carries. A pointer only — the text still comes from the `Comment:` cell alone.
 */
function tokyotoshoReferences(html: string): string[] {
  const found: string[] = [];
  collectHttpHrefs(tokyotoshoCell(html, 'Website'), found);
  collectHttpHrefs(tokyotoshoComment(html), found);
  return capReferences(found);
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
    const text = windowDescriptionText(htmlToText(tokyotoshoComment(html)));
    if (text === '') return null;
    return {
      url: url.trim(),
      text,
      files: [],
      fileSizes: {},
      references: tokyotoshoReferences(html),
    };
  }

  const block = innerBlock(html, 'id="torrent-description"');
  if (block === '') return null;
  const text = windowDescriptionText(htmlToText(block));
  const extracted = extractReleaseFiles(html);
  const files = extracted.map((file) => file.name);
  const fileSizes: Record<string, number> = {};
  for (const file of extracted) {
    if (file.size !== null) fileSizes[file.name] = file.size;
  }
  // A Nyaa page's only outbound link is the group's own site: it is not a page this module reads,
  // so the row says `[]` here. A future site adds its own row to `SUPPORTED_HOSTS` instead of
  // guessing at Nyaa's chrome.
  return { url: url.trim(), text, files, fileSizes, references: [] };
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
