/**
 * AniList node → `AnimeMetadata`. Pure: no IO, no caching, no error handling beyond coercion.
 *
 * AniList nulls every optional leaf, so each field is coerced individually; an empty string is
 * treated as absent (`null`) rather than stored, because the api's `SeriesDTO` distinguishes
 * "no english title" from "empty english title" and the UI would otherwise render a blank line.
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

/**
 * Block-level tags become a space (so `<br>` never glues two words together); every other tag is
 * dropped in place, so `meets <i>a girl</i>.` keeps its punctuation attached to the word.
 */
const BLOCK_TAG = /<\/?(?:br|p|div|li|ul|ol|blockquote|h[1-6]|tr|td)\b[^>]*>/gi;
const ANY_TAG = /<[^>]*>/g;

/**
 * AniList `description` → one plain-text line block.
 *
 * AniList sends the synopsis as HTML (`<br>`, `<i>`, entities), and every consumer here prints it
 * as text: passing the markup through would put `<br>` on screen and hand the web app a string it
 * has to sanitise. Block tags become a space, inline tags vanish, entities are decoded, whitespace
 * collapses (including the space a stripped tag left before a full stop) and the result is capped
 * at {@link MAX_DESCRIPTION_CHARS}. A blank answer is `null`, like every other absent field.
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
    titleRomaji: romaji ?? english ?? native ?? `AniList ${node.id}`,
    titleEnglish: english,
    titleNative: native,
    synonyms: collectSynonyms(node.synonyms),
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

/**
 * `Media.airingSchedule` → `episode → ISO-8601 UTC` (task T9.17).
 *
 * `airingAt` is AniList's Unix timestamp in seconds. A node without a positive integer episode or
 * a finite timestamp is dropped; the first node of a duplicated episode wins, so a malformed
 * later entry can never overwrite a good date.
 */
export function mapAirDates(value: unknown): Record<number, string> {
  const nodes = asRecord(value)?.nodes;
  if (!Array.isArray(nodes)) return {};

  const airDates: Record<number, string> = {};
  for (const candidate of nodes) {
    const node = asRecord(candidate);
    if (node === null) continue;
    const episode = numberOrNull(node.episode);
    const airingAt = numberOrNull(node.airingAt);
    if (episode === null || !Number.isInteger(episode) || episode < 1) continue;
    if (airingAt === null || airingAt <= 0) continue;
    const date = new Date(airingAt * 1000);
    if (Number.isNaN(date.getTime())) continue;
    if (airDates[episode] !== undefined) continue;
    airDates[episode] = date.toISOString();
  }
  return airDates;
}

/**
 * `Media.relations` → `AnimeRelation[]`. Edges without a numeric node id, without a usable
 * (romaji/english) title or without a relation type are dropped; duplicates of the same
 * `relationType + anilistId` keep their first occurrence. Absent/non-object `relations` is `[]`,
 * which is how the pre-T9.3 fixtures parse.
 */
export function mapRelations(value: unknown): AnimeRelation[] {
  const edges = asRecord(value)?.edges;
  if (!Array.isArray(edges)) return [];

  const relations: AnimeRelation[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const relation = mapRelation(edge);
    if (relation === null) continue;
    const key = `${relation.relationType}:${relation.anilistId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relations.push(relation);
  }
  return relations;
}

function mapRelation(value: unknown): AnimeRelation | null {
  const edge = asRecord(value);
  const node = edge === null ? null : asRecord(edge.node);
  if (edge === null || node === null) return null;

  const relationType = textOrNull(edge.relationType);
  const anilistId = numberOrNull(node.id);
  const title = asRecord(node.title);
  const romaji = textOrNull(title?.romaji) ?? textOrNull(title?.english);
  if (relationType === null || anilistId === null || romaji === null) return null;

  return {
    relationType,
    anilistId,
    malId: numberOrNull(node.idMal),
    titleRomaji: romaji,
    titleEnglish: textOrNull(title?.english),
    format: textOrNull(node.format),
    year: numberOrNull(node.seasonYear),
    status: textOrNull(node.status),
    coverImage: textOrNull(asRecord(node.coverImage)?.large),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Keeps order, drops blanks, non-strings and exact duplicates. */
function collectSynonyms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const synonyms: string[] = [];
  for (const candidate of value) {
    const synonym = textOrNull(candidate);
    if (synonym === null || seen.has(synonym)) continue;
    seen.add(synonym);
    synonyms.push(synonym);
  }
  return synonyms;
}

/**
 * `Media.genres` → `string[]`: order kept, blanks and duplicates dropped.
 *
 * AniList already sends genres as plain strings in a stable order, so nothing is normalised or
 * translated here — the screen prints them verbatim, and a genre the UI does not know is still a
 * better chip than a dropped one.
 */
export function collectNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const candidate of value) {
    const name = textOrNull(candidate);
    if (name === null || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * `Media.studios.edges` → `string[]` of studio names, **main studios first**.
 *
 * AniList's connection puts the flag on the edge (`isMain`) and the name on the node, which is the
 * shape that has to be walked here. Main studios come first (in AniList's order among themselves),
 * then the rest — so `studios[0]` is always the studio to print, and a payload that flags none
 * simply keeps AniList's order. Edges without a named node and duplicates are dropped.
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
