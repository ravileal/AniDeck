import { filterTitleAliases } from '@ravileal/anime-tracker-indexers';
import type { Series } from '../db/types.js';
import type { AnimeRelation } from '../metadata/index.js';
import type { SeriesDto, SeriesRelationDto } from './series.dto.js';

/**
 * Series → DTO mapping (task T2.2, T9.3).
 *
 * Split out of `series.mapper.ts` so the series shape and the episode shape are two small modules;
 * `series.mapper.ts` is the stable entry point that re-exports both.
 *
 * `SeriesDTO.synonyms` is the display/scoring alias subset (T9.3): romaji and english already have
 * first-class fields, so the persisted raw AniList list is filtered down to abbreviations and
 * near-variants. Persistence keeps the raw list untouched.
 */

const titleKeys = (series: Series): Set<string> => {
  const keys = new Set<string>();
  for (const title of [series.titleRomaji, series.titleEnglish, series.titleNative]) {
    const key = title?.trim().toLowerCase() ?? '';
    if (key !== '') keys.add(key);
  }
  return keys;
};

export const toSeriesDto = (series: Series): SeriesDto => {
  const keys = titleKeys(series);
  return {
    id: series.id,
    anilistId: series.anilistId,
    malId: series.malId,
    titleRomaji: series.titleRomaji,
    titleEnglish: series.titleEnglish,
    titleNative: series.titleNative,
    synonyms: filterTitleAliases(
      series.titleRomaji,
      series.titleEnglish,
      series.synonyms,
      series.titleNative,
    ).filter((alias) => !keys.has(alias.toLowerCase())),
    format: series.format,
    year: series.year,
    episodesTotal: series.episodesTotal,
    season: series.seasonIndex,
    rootFolder: series.rootFolder,
    monitored: series.monitored,
    autoDownload: series.autoDownload,
    coverImage: series.coverImage,
    bannerImage: series.bannerImage ?? null,
    genres: series.genres ?? [],
    description: series.description ?? null,
    descriptionPt: series.descriptionPt ?? null,
    studios: series.studios ?? [],
    averageScore: series.averageScore ?? null,
    airingStatus: series.airingStatus,
    nextEpisodeNumber: series.nextEpisodeNumber,
    nextEpisodeAt: series.nextEpisodeAt,
    createdAt: series.createdAt,
  };
};

export const toSeriesRelationDto = (
  relation: AnimeRelation,
  trackedSeriesId: number | null,
): SeriesRelationDto => ({
  relationType: relation.relationType,
  anilistId: relation.anilistId,
  titleRomaji: relation.titleRomaji,
  titleEnglish: relation.titleEnglish,
  format: relation.format,
  year: relation.year,
  coverImage: relation.coverImage,
  trackedSeriesId,
});
