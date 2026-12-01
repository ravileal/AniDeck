/**
 * AniList node → `AnimeMetadata`. Pure: no IO, no caching, no error handling beyond coercion.
 *
 * AniList nulls every optional leaf, so each field is coerced individually, and a blank string is
 * stored as absent (`null`): the api's `SeriesDTO` tells "no english title" from "empty english
 * title", and the UI would otherwise render a blank line.
 */
import type { AnimeMetadata, AnimeRelation, AniListMediaNode } from './types.js';

/** Trimmed string, or `null` for missing/blank/non-string values. */
export function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Finite number, or `null` for anything else (AniList sends `null` for unannounced episode counts). */
export function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Cap of a stored synopsis: long enough for AniList's longest plot summary, bounded for the DB. */
export const MAX_DESCRIPTION_CHARS = 2_000;

/**
 * The first candidate that answers, or `null` when none does. A title is AniList's most-sparse
 * field — its variants are nulled independently — so the title fields are a fallback *chain*,
 * ordered here so the node and its relations answer the same precedence.
 */
const firstPresent = (...candidates: readonly (string | null)[]): string | null =>
  candidates.find((candidate) => candidate !== null) ?? null;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });

/** Block tags become a space (`<br>` never glues two words); every other tag is dropped in place. */
const BLOCK_TAG = /<\/?(?:br|p|div|li|ul|ol|blockquote|h[1-6]|tr|td)\b[^>]*>/gi;
const ANY_TAG = /<[^>]*>/g;

/**
 * AniList `description` → one plain-text line block: block tags become a space, inline tags vanish,
 * entities are decoded, whitespace collapses, and the result is capped at
 * {@link MAX_DESCRIPTION_CHARS}. A blank answer is `null`, like every other absent field.
 */
export function plainText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stripped = decodeEntities(value.replace(BLOCK_TAG, ' ').replace(ANY_TAG, ''))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+([.,;:!?…])/g, '$1');
  if (stripped === '') return null;
  return stripped.length > MAX_DESCRIPTION_CHARS
    ? `${stripped.slice(0, MAX_DESCRIPTION_CHARS).trimEnd()}…`
    : stripped;
}

export function mapAnimeMetadata(node: AniListMediaNode): AnimeMetadata {
  const title = node.title ?? {};
  const romaji = textOrNull(title.romaji);
  const english = textOrNull(title.english);
  const native = textOrNull(title.native);

  return {
    anilistId: node.id,
    malId: numberOrNull(node.idMal),
    // `titleRomaji` is non-nullable downstream (SeriesDTO, folder names, indexer queries).
    // Falling back through the other variants beats showing "undefined" in the library.
    titleRomaji: firstPresent(romaji, english, native) ?? `AniList ${node.id}`,
    titleEnglish: english,
    titleNative: native,
    synonyms: collectNames(node.synonyms),
    format: textOrNull(node.format),
    year: numberOrNull(node.seasonYear),
    episodesTotal: numberOrNull(node.episodes),
    status: textOrNull(node.status),
    coverImage: textOrNull(node.coverImage?.large),
    bannerImage: textOrNull(node.bannerImage),
    genres: collectNames(node.genres),
    studios: collectStudios(node.studios),
    averageScore: numberOrNull(node.averageScore),
    description: plainText(node.description),
    airDates: mapAirDates(node.airingSchedule),
    relations: mapRelations(node.relations),
  };
}

const uniqueBy = <T>(items: readonly T[], key: (item: T) => string): T[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(key(item))) return false;
    seen.add(key(item));
    return true;
  });
};

/** One dated schedule node; `airDateRow` answers `null` when the node does not carry both numbers. */
type AirDateRow = { episode: number; airingAt: number; at: Date };

const airDateRow = (candidate: unknown): AirDateRow | null => {
  const node = asRecord(candidate);
  if (node === null) return null;
  const episode = numberOrNull(node.episode);
  const airingAt = numberOrNull(node.airingAt);
  if (episode === null || airingAt === null) return null;
  return { episode, airingAt, at: new Date(airingAt * 1000) };
};

/**
 * What a dated node has to be, one row per rule: a positive integer episode (AniList sends `0` for
 * "undated"), a timestamp past the epoch, a calendar the `Date` can read — a failing row drops it.
 */
const AIR_DATE_RULES: readonly ((row: AirDateRow) => boolean)[] = [
  (row) => Number.isInteger(row.episode) && row.episode >= 1,
  (row) => row.airingAt > 0,
  (row) => Number.isFinite(row.at.getTime()),
];

/**
 * `Media.airingSchedule` → `episode → ISO-8601 UTC` (task T9.17): `airingAt` in seconds, and the
 * first node of a duplicated episode wins so a malformed later entry cannot overwrite a good date.
 */
export function mapAirDates(value: unknown): Record<number, string> {
  const nodes = asRecord(value)?.nodes;
  if (!Array.isArray(nodes)) return {};

  const airDates: Record<number, string> = {};
  for (const candidate of nodes) {
    const row = airDateRow(candidate);
    if (row === null || !AIR_DATE_RULES.every((accepts) => accepts(row))) continue;
    if (airDates[row.episode] !== undefined) continue;
    airDates[row.episode] = row.at.toISOString();
  }
  return airDates;
}

/**
 * `Media.relations` → `AnimeRelation[]`: an edge without a numeric node id, a relation type or a
 * usable (romaji/english) title is dropped, duplicates of `relationType + anilistId` keep their
 * first occurrence, and an absent/non-object `relations` is `[]` (the pre-T9.3 fixtures).
 */
export function mapRelations(value: unknown): AnimeRelation[] {
  const edges = asRecord(value)?.edges;
  if (!Array.isArray(edges)) return [];

  const relations = edges
    .map((edge) => mapRelation(edge))
    .filter((relation): relation is AnimeRelation => relation !== null);
  return uniqueBy(relations, (relation) => `${relation.relationType}:${relation.anilistId}`);
}

type Node = Record<string, unknown>;

/** One row per `AnimeRelation` leaf: how it is read, and whether an edge without it is no edge. */
type RelationRow = readonly [(node: Node, edge: Node) => string | number | null, boolean];

/** The title as an edge reads it: romaji, else english — AniList always sends one of the two. */
const relationTitle = (node: Node): string | null =>
  firstPresent(textOrNull(asRecord(node.title)?.romaji), textOrNull(asRecord(node.title)?.english));

const RELATION_ROWS = {
  relationType: [(_node: Node, edge: Node) => textOrNull(edge.relationType), true],
  anilistId: [(node: Node) => numberOrNull(node.id), true],
  malId: [(node: Node) => numberOrNull(node.idMal), false],
  titleRomaji: [(node: Node) => relationTitle(node), true],
  titleEnglish: [(node: Node) => textOrNull(asRecord(node.title)?.english), false],
  format: [(node: Node) => textOrNull(node.format), false],
  year: [(node: Node) => numberOrNull(node.seasonYear), false],
  status: [(node: Node) => textOrNull(node.status), false],
  coverImage: [(node: Node) => textOrNull(asRecord(node.coverImage)?.large), false],
} satisfies Record<keyof AnimeRelation, RelationRow>;

function mapRelation(value: unknown): AnimeRelation | null {
  const edge = asRecord(value);
  const node = edge === null ? null : asRecord(edge.node);
  if (edge === null || node === null) return null;

  const rows = Object.entries(RELATION_ROWS) as [keyof AnimeRelation, RelationRow][];
  const leaves = Object.fromEntries(rows.map(([field, [read]]) => [field, read(node, edge)]));
  if (rows.some(([field, [, required]]) => required && leaves[field] === null)) return null;
  return leaves as unknown as AnimeRelation;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * `Media.genres` and `Media.synonyms` → `string[]`: order kept, blanks and duplicates dropped.
 * AniList sends both as plain strings, so nothing is normalised — a genre the UI does not know is
 * still a better chip than a dropped one.
 */
export function collectNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names = value.map(textOrNull).filter((name): name is string => name !== null);
  return [...new Set(names)];
}

/**
 * `Media.studios.edges` → `string[]` of studio names, **main studios first**.
 *
 * AniList's connection puts the flag on the edge (`isMain`) and the name on the node. Main studios
 * come first (in AniList's order among themselves), then the rest — so `studios[0]` is always the
 * studio to print, and a payload that flags none keeps AniList's order. Nameless edges and
 * duplicates are dropped.
 */
export function collectStudios(value: unknown): string[] {
  const edges = asRecord(value)?.edges;
  if (!Array.isArray(edges)) return [];

  const main: string[] = [];
  const other: string[] = [];
  const seen = new Set<string>();
  for (const candidate of edges) {
    const edge = asRecord(candidate);
    if (edge === null) continue;
    const name = textOrNull(asRecord(edge.node)?.name);
    if (name === null || seen.has(name)) continue;
    seen.add(name);
    (edge.isMain === true ? main : other).push(name);
  }
  return [...main, ...other];
}
