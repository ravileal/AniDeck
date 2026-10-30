/**
 * AniList node → `AnimeMetadata`. Pure: no IO, no caching, no error handling beyond coercion.
 *
 * AniList nulls every optional leaf, so each field is coerced individually; an empty string is
 * treated as absent (`null`) rather than stored, because the api's `SeriesDTO` distinguishes
 * "no english title" from "empty english title" and the UI would otherwise render a blank line.
 */
import type { AnimeMetadata, AniListMediaNode } from './types.js';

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
  };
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
