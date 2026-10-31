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
