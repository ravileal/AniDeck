/**
 * Shape fingerprinting for the external feeds — shape only, never content.
 *
 * The fingerprint answers one question: "is this still the document our parsers were written
 * against?" It records element local names, structural class names, href patterns and how many
 * items carry each field. It deliberately does not record titles, ids, sizes, seeders or any other
 * value: those change hourly and freezing them would turn the weekly alarm into noise nobody acts
 * on (docs/plans/2026-12-01-contract-tests.md, section 8).
 *
 * Shared by `scripts/snapshot-contracts.mjs` (writes/checks the live fingerprint) and the two
 * offline specs (`packages/indexers/test/contract-manifest.spec.ts` and
 * `apps/api/test/metadata/contract-manifest.spec.ts`), so the capture comparison and the live
 * comparison cannot drift apart.
 */

/** 8 requests, no credentials: the surfaces the api actually reads. */
export const SOURCES = [
  {
    id: 'nyaa-rss',
    kind: 'xml',
    method: 'GET',
    url: 'https://nyaa.si/?page=rss&c=1_2&f=0&term=Yagate%20Kimi%20ni%20Naru',
    hosts: ['nyaa.si'],
    captures: [
      'fixtures/rss/nyaa-1_2-yagate-kimi-ni-naru.xml',
      'fixtures/rss/nyaa-1_3-yagate-kimi-ni-naru.xml',
    ],
  },
  {
    id: 'nyaa-browse',
    kind: 'html',
    method: 'GET',
    url: 'https://nyaa.si/?f=0&c=1_2&q=NANA&s=seeders&o=desc',
    origin: 'nyaa.si',
    hosts: ['nyaa.si'],
    scopeStart: /<table[^>]*class="[^"]*torrent-list[^"]*"[^>]*>/i,
    scopeEnd: /<\/table>/i,
    denominator: 'rows',
    fields: {
      rows: /<tr\b/g,
      viewLinks: /href="\/view\/\d+"/g,
      downloadLinks: /href="\/download\/\d+\.torrent"/g,
      magnetLinks: /href="magnet:/g,
      timestamps: /data-timestamp="/g,
      trustedRows: /<tr class="success"/g,
    },
    captures: ['fixtures/browse/nyaa-1_2-nana-seeders-p1.html'],
  },
  {
    id: 'nyaa-view',
    kind: 'html',
    method: 'GET',
    url: 'https://nyaa.si/view/1496204',
    origin: 'nyaa.si',
    hosts: ['nyaa.si'],
    scopeStart: /<div class="panel panel-default">/,
    scopeEnd: null,
    denominator: 'titles',
    fields: {
      panels: /<div class="panel panel-default">/g,
      titles: /<h3 class="panel-title">/g,
      downloadLinks: /href="\/download\/\d+\.torrent"/g,
      magnetLinks: /href="magnet:/g,
      fileRows: /<i class="fa fa-file"><\/i>/g,
      fileSizes: /<span class="file-size">/g,
      infoRows: /<div class="row">/g,
      comments: /id="com-\d+"/g,
    },
    captures: [],
  },
  {
    id: 'tokyotosho-rss',
    kind: 'xml',
    method: 'GET',
    url: 'https://www.tokyotosho.info/rss.php?filter=1&terms=Yagate%20Kimi%20ni%20Naru',
    hosts: ['tokyotosho.info', 'nyaa.si', 'anidex.info'],
    captures: ['fixtures/rss/tokyotosho-yagate-kimi-ni-naru.xml'],
  },
  {
    id: 'tokyotosho-details',
    kind: 'html',
    method: 'GET',
    url: 'https://www.tokyotosho.info/details.php?id=1370193',
    origin: 'www.tokyotosho.info',
    hosts: ['tokyotosho.info', 'nyaa.si'],
    scopeStart: /<div class="details">/,
    scopeEnd: /<p class="footer">/,
    denominator: 'torrentLinks',
    fields: {
      torrentLinks: /type="application\/x-bittorrent"/g,
      magnetLinks: /href="magnet:/g,
      detailRows: /<li class="details(?:left|right)"/g,
      trackerTiers: /Tier \d/g,
    },
    captures: [],
  },
  {
    id: 'anilist-search',
    kind: 'json',
    method: 'POST',
    url: 'https://graphql.anilist.co',
    document: 'SEARCH_QUERY',
    variables: { search: 'Yagate Kimi ni Naru', perPage: 10 },
    captures: ['fixtures/anilist/shape-search-yagate.json'],
  },
  {
    id: 'anilist-by-id',
    kind: 'json',
    method: 'POST',
    url: 'https://graphql.anilist.co',
    document: 'BY_ID_QUERY',
    variables: { id: 101573 },
    captures: ['fixtures/anilist/shape-media-101573.json'],
  },
  {
    id: 'anilist-season',
    kind: 'json',
    method: 'POST',
    url: 'https://graphql.anilist.co',
    document: 'SEASON_QUERY',
    variables: { season: 'FALL', seasonYear: 2026, perPage: 50, page: 1 },
    captures: ['fixtures/anilist/shape-season-fall-2026.json'],
  },
];

export const MANIFEST_PATH = 'contracts/external/manifest.json';

/** Item-count buckets: a weekend of new releases must not look like a shape change. */
export function bucket(count) {
  if (count === 0) return '0';
  if (count < 10) return '1-9';
  if (count < 25) return '10-24';
  return '25+';
}

/** How much of the sample carries a field: all of it, part of it, or none. */
export function coverage(count, total) {
  if (count === 0) return 'none';
  return total > 0 && count >= total ? 'all' : 'some';
}

const XML_CDATA = /<!\[CDATA\[[\s\S]*?\]\]>/g;
const XML_COMMENT = /<!--[\s\S]*?-->/g;
const XML_DECLARATION = /<\?[\s\S]*?\?>/g;
const XML_OPEN_TAG = /<([A-Za-z][\w.:-]*)(?:\s[^>]*)?\/?>/g;
const XML_TEXT_ELEMENT = /<([A-Za-z][\w.:-]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g;
const XML_ITEM = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g;
const ATTR_HREF = /href="([^"]+)"/g;
const HTML_TAG = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
const HTML_CLASS = /class="([^"]*)"/i;

/** Structural tags only: the presentational ones (`a`, `span`, `i`, `img`) churn with content. */
const STRUCTURAL_TAGS = new Set(['table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'ul', 'li']);

/** Path segments that are stable words, not content slugs. */
const STATIC_SEGMENTS = new Set([
  'view',
  'download',
  'user',
  'details',
  'search',
  'rss',
  'upload',
  'rules',
  'help',
  'login',
  'register',
  'static',
  'about',
  'dmca',
]);

function localName(name) {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function sortObject(entries) {
  return Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizePath(pathname) {
  return pathname
    .split('/')
    .map((segment) => {
      if (segment === '') return segment;
      if (/^\d+\.[a-z0-9]+$/i.test(segment)) {
        return `{n}.${segment.split('.').pop()}`;
      }
      if (/^\d+$/.test(segment)) return '{n}';
      const letters = segment.replace(/\d/g, '');
      if (!STATIC_SEGMENTS.has(segment) && !segment.includes('.') && letters.length >= 4) {
        return '{slug}';
      }
      return segment.replace(/\d+/g, '{n}');
    })
    .join('/');
}

function normalizeQueryValue(value) {
  if (/^\d+(?:_\d+)*$/.test(value)) return value.replace(/\d+/g, '{n}');
  return '{v}';
}

/** `https://nyaa.si/view/1998395` → `nyaa.si/view/{n}`; magnet trackers collapse to one shape. */
function hrefPattern(href, hosts, origin) {
  const raw = decodeEntities(href.trim()).replace(/\]\]>$/, '');
  if (raw === '' || raw.startsWith('#')) return null;
  if (raw.startsWith('magnet:')) return 'magnet:?xt=urn:btih:{hash}';

  let url;
  try {
    url = new URL(raw.startsWith('//') ? `https:${raw}` : raw, origin);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  // Content decides which mirror a release points at; only the documented hosts are structural.
  if (hosts.length > 0 && !hosts.includes(host)) return null;

  const query = [...url.searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${normalizeQueryValue(value)}`)
    .join('&');

  return `${host}${normalizePath(url.pathname)}${query === '' ? '' : `?${query}`}`;
}

function hrefSet(hrefs, hosts, origin) {
  const patterns = new Set();
  for (const href of hrefs) {
    const pattern = hrefPattern(href, hosts, origin);
    if (pattern !== null) patterns.add(pattern);
  }
  return [...patterns].sort();
}

/** Every element local name in the document, CDATA and comments stripped. */
function xmlElements(text) {
  const flat = text.replace(XML_CDATA, ' ').replace(XML_COMMENT, ' ').replace(XML_DECLARATION, ' ');
  const names = new Set();
  for (const match of flat.matchAll(XML_OPEN_TAG)) {
    names.add(localName(match[1]));
  }
  return [...names].sort();
}

/** One `<item>` → the local names it carries and whether each has text. */
function itemFields(item) {
  const counts = new Map();
  for (const match of item.matchAll(XML_TEXT_ELEMENT)) {
    const name = localName(match[1]);
    if (!counts.has(name)) counts.set(name, 0);
    if (match[2].trim() !== '') counts.set(name, counts.get(name) + 1);
  }
  return counts;
}

function xmlShape(text, source) {
  // CDATA becomes a single text placeholder: its markup is content, its presence is shape.
  const flat = text.replace(XML_CDATA, 'x').replace(XML_COMMENT, ' ');
  const items = [...flat.matchAll(XML_ITEM)].map((match) => match[1]);
  const fields = {};
  for (const item of items) {
    for (const [name, count] of itemFields(item)) {
      fields[name] = (fields[name] ?? 0) + count;
    }
  }

  const hrefs = [];
  for (const match of text.matchAll(/<link>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/link>/g)) {
    hrefs.push(match[1]);
  }
  for (const match of text.matchAll(
    /<guid(?:\s[^>]*)?>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/guid>/g,
  )) {
    hrefs.push(match[1]);
  }
  for (const match of text.matchAll(ATTR_HREF)) {
    hrefs.push(match[1]);
  }

  return {
    count: items.length,
    bucket: bucket(items.length),
    elements: xmlElements(text),
    hrefs: hrefSet(hrefs, source.hosts ?? [], undefined),
    fields: sortObject(fields),
  };
}

function sliceScope(text, source) {
  const start = source.scopeStart.exec(text);
  if (start === null) return '';
  const from = start.index;
  if (source.scopeEnd === null) return text.slice(from);
  const rest = text.slice(from);
  const end = source.scopeEnd.exec(rest);
  return end === null ? rest : rest.slice(0, end.index + end[0].length);
}

function countMatches(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return [...text.matchAll(new RegExp(pattern.source, flags))].length;
}

function htmlClasses(scoped) {
  const classes = new Set();
  for (const match of scoped.matchAll(HTML_TAG)) {
    const tag = match[1].toLowerCase();
    if (!STRUCTURAL_TAGS.has(tag)) continue;
    const found = HTML_CLASS.exec(match[2]);
    if (found === null) continue;
    for (const token of found[1].split(/\s+/)) {
      if (token !== '') classes.add(`${tag}.${token}`);
    }
  }
  return [...classes].sort();
}

function htmlShape(text, source) {
  const scoped = sliceScope(text, source);
  const fields = {};
  for (const [name, pattern] of Object.entries(source.fields)) {
    fields[name] = countMatches(scoped, pattern);
  }
  const hrefs = [...scoped.matchAll(ATTR_HREF)].map((match) => match[1]);
  const count = fields[source.denominator] ?? 0;

  return {
    count,
    bucket: bucket(count),
    classes: htmlClasses(scoped),
    hrefs: hrefSet(hrefs, source.hosts ?? [], `https://${source.origin ?? 'localhost'}/`),
    fields: sortObject(fields),
  };
}

/** Strip GraphQL arguments, which carry identifiers that are not selection fields. */
function stripArguments(document) {
  let out = '';
  let depth = 0;
  for (const char of document) {
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += char;
  }
  return out;
}

/** Absolute response paths of every field a document selects, e.g. `data.Media.bannerImage`. */
export function selectionPaths(document) {
  const tokens = stripArguments(document).match(/\{|\}|[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  let index = tokens.indexOf('{');
  if (index === -1) return [];
  index += 1;

  const paths = [];
  const walk = (prefix) => {
    while (index < tokens.length && tokens[index] !== '}') {
      const name = tokens[index];
      index += 1;
      if (tokens[index] === '{') {
        index += 1;
        walk(`${prefix}.${name}`);
      } else {
        paths.push(`${prefix}.${name}`);
      }
    }
    index += 1;
  };
  walk('data');
  return paths;
}

/** Paths relative to the media node: the only ones the fixture fingerprint records. */
export function mediaPaths(document) {
  return selectionPaths(document)
    .map((path) => {
      for (const prefix of ['data.Page.media.', 'data.Media.']) {
        if (path.startsWith(prefix)) return path.slice(prefix.length);
      }
      return null;
    })
    .filter((path) => path !== null)
    .sort();
}

function mediaNodes(json) {
  const data = json?.data;
  if (data === null || typeof data !== 'object') return [];
  if (data.Media !== null && typeof data.Media === 'object') return [data.Media];
  const media = data.Page?.media;
  return Array.isArray(media)
    ? media.filter((node) => node !== null && typeof node === 'object')
    : [];
}

/** Every value a path reaches, flattening arrays; `[]` when the path does not exist. */
function valuesAt(node, path) {
  let frontier = [node];
  for (const key of path.split('.')) {
    const next = [];
    for (const value of frontier) {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== null && typeof item === 'object' && key in item) next.push(item[key]);
        }
      } else if (value !== null && typeof value === 'object' && key in value) {
        next.push(value[key]);
      }
    }
    frontier = next;
  }
  return frontier;
}

function nonEmpty(values) {
  return values.some((value) => {
    if (value === null || value === undefined || value === '') return false;
    if (Array.isArray(value)) return value.length > 0;
    return true;
  });
}

/** When a field is missing instead of null, the object is not carrying it at all. */
function presentAt(node, path) {
  return valuesAt(node, path).length > 0;
}

function anilistShape(json, document) {
  const paths = mediaPaths(document);
  const nodes = mediaNodes(json);
  const fields = {};
  for (const path of paths) {
    fields[path] = nodes.filter(
      (node) => presentAt(node, path) && nonEmpty(valuesAt(node, path)),
    ).length;
  }
  return {
    count: nodes.length,
    bucket: bucket(nodes.length),
    paths,
    fields: sortObject(fields),
  };
}

/**
 * Shape of one document text (XML, HTML or AniList JSON). `documents` maps a document constant
 * name to its GraphQL text; only the AniList sources need it.
 */
export function shapeOfText(source, text, documents = {}) {
  if (source.kind === 'xml') return xmlShape(text, source);
  if (source.kind === 'html') return htmlShape(text, source);
  const document = documents[source.document];
  if (typeof document !== 'string') {
    throw new Error(`contract-shape: no GraphQL document named ${source.document}`);
  }
  return anilistShape(JSON.parse(text), document);
}

/** True when the path exists in at least one branch of the response, even with a null value. */
export function pathPresent(json, path) {
  const parts = path.split('.');
  let frontier = [json];
  for (const key of parts) {
    const next = [];
    for (const value of frontier) {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item !== null && typeof item === 'object' && key in item) next.push(item[key]);
        }
      } else if (value !== null && typeof value === 'object' && key in value) {
        next.push(value[key]);
      }
    }
    if (next.length === 0) return false;
    frontier = next;
  }
  return true;
}

const SET_FIELDS = [
  ['elements', 'element'],
  ['classes', 'class'],
  ['paths', 'path'],
  ['hrefs', 'href pattern'],
];

/**
 * Human-readable shape drift: removals first, because those are what breaks a parser. `kind` is
 * `json` for the AniList sources: a field turning null for every node is content (a show without a
 * banner), so only the selected-path set is compared there, never per-field coverage.
 */
export function diffShapes(expected, actual, kind) {
  const lines = [];
  if (expected.status !== undefined && actual.status !== expected.status) {
    lines.push(`status ${expected.status} -> ${actual.status}`);
  }
  for (const [field, label] of SET_FIELDS) {
    const before = expected[field];
    const after = actual[field];
    if (!Array.isArray(before) && !Array.isArray(after)) continue;
    const previous = new Set(before ?? []);
    const current = new Set(after ?? []);
    for (const value of previous) {
      if (!current.has(value)) lines.push(`-${label} ${value}`);
    }
    for (const value of current) {
      if (!previous.has(value)) lines.push(`+${label} ${value}`);
    }
  }

  if (expected.bucket !== actual.bucket) {
    lines.push(
      `count ${expected.count} (${expected.bucket}) -> ${actual.count} (${actual.bucket})`,
    );
  }

  const names = new Set([
    ...Object.keys(expected.fields ?? {}),
    ...Object.keys(actual.fields ?? {}),
  ]);
  if (kind === 'json') return lines;
  for (const name of [...names].sort()) {
    const before = coverage(expected.fields?.[name] ?? 0, expected.count);
    const after = coverage(actual.fields?.[name] ?? 0, actual.count);
    if (before !== after) lines.push(`field ${name}: ${before} -> ${after}`);
  }
  return lines;
}
