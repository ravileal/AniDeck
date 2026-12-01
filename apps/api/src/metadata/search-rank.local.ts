/** Stored-series → search-answer mapping for the AniList search route (T42). */
import type { AnimeMetadata } from './types.js';

/**
 * Structural view of a stored series — the four searchable title fields plus what the metadata DTO
 * needs. Typed here instead of importing `Series` so the ranking module stays above the persistence
 * layer (and the repository spec can feed it plain objects).
 */
export interface LocalTitleSource {
  anilistId: number;
  malId?: number | null;
  titleRomaji: string;
  titleEnglish?: string | null;
  titleNative?: string | null;
  synonyms?: readonly string[];
  format?: string | null;
  year?: number | null;
  episodesTotal?: number | null;
  coverImage?: string | null;
  bannerImage?: string | null;
  airingStatus?: string | null;
  genres?: readonly string[];
  studios?: readonly string[];
  averageScore?: number | null;
  description?: string | null;
}

/** A fresh array from an optional list, so the answer never aliases the stored row. */
const listOrEmpty = (value: readonly string[] | undefined): string[] => [...(value ?? [])];

/** Identity fields, in the order the search answer reads them. */
const identityOf = (series: LocalTitleSource) => ({
  anilistId: series.anilistId,
  malId: series.malId ?? null,
  titleRomaji: series.titleRomaji,
  titleEnglish: series.titleEnglish ?? null,
  titleNative: series.titleNative ?? null,
  synonyms: listOrEmpty(series.synonyms),
});

/** The facts AniList would have sent and the tracker stores as-is. */
const factsOf = (series: LocalTitleSource) => ({
  format: series.format ?? null,
  year: series.year ?? null,
  episodesTotal: series.episodesTotal ?? null,
  status: series.airingStatus ?? null,
  coverImage: series.coverImage ?? null,
  bannerImage: series.bannerImage ?? null,
});

/** The catalog half of the metadata DTO. */
const catalogOf = (series: LocalTitleSource) => ({
  genres: listOrEmpty(series.genres),
  studios: listOrEmpty(series.studios),
  averageScore: series.averageScore ?? null,
  description: series.description ?? null,
});

/**
 * A stored series in the shape the search route answers — `AnimeMetadata`.
 *
 * A tracked row is a legitimate search answer: its synonyms are exactly the terms AniList's
 * `search:` sometimes does not index, and the preview screen already knows how to open it
 * ("Abrir na biblioteca"). Fields AniList would have sent but the tracker does not search on stay
 * empty (`airDates`, `relations`) instead of being invented.
 */
export function localSeriesToMetadata(series: LocalTitleSource): AnimeMetadata {
  return {
    ...identityOf(series),
    ...factsOf(series),
    ...catalogOf(series),
    airDates: {},
    relations: [],
  };
}
