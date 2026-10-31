import { filterTitleAliases } from '@ravileal/anime-tracker-indexers';
import type { Episode, EpisodeFile, Series } from '../db/types.js';
import type { AnimeRelation } from '../metadata/index.js';
import type { EpisodeDto, EpisodeFileDto, SeriesDto, SeriesRelationDto } from './series.dto.js';

/**
 * Domain → DTO mapping (task T2.2). Repositories already return camelCase domain objects, so this
 * only re-shapes episode files and keeps the response types disjoint from the persistence layer.
 *
 * `SeriesDTO.synonyms` is the display/scoring alias subset (T9.3): romaji and english already have
 * first-class fields, so the persisted raw AniList list is filtered down to abbreviations and
 * near-variants. Persistence keeps the raw list untouched.
 */

export const toEpisodeFileDto = (file: EpisodeFile): EpisodeFileDto => ({
  id: file.id,
  episodeId: file.episodeId,
  path: file.path,
  size: file.size,
  quality: file.quality,
  releaseGroup: file.releaseGroup,
  importedAt: file.importedAt,
});

export const toEpisodeDto = (episode: Episode): EpisodeDto => ({
  id: episode.id,
  seriesId: episode.seriesId,
  season: episode.season,
  number: episode.number,
  title: episode.title,
  airDate: episode.airDate,
  monitored: episode.monitored,
  hasFile: episode.hasFile,
  file: episode.file === null ? null : toEpisodeFileDto(episode.file),
  synthetic: false,
});

const titleKeys = (series: Series): Set<string> => {
  const keys = new Set<string>();
  for (const title of [series.titleRomaji, series.titleEnglish]) {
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
    synonyms: filterTitleAliases(series.titleRomaji, series.titleEnglish, series.synonyms).filter(
      (alias) => !keys.has(alias.toLowerCase()),
    ),
    format: series.format,
    year: series.year,
    episodesTotal: series.episodesTotal,
    season: series.seasonIndex,
    rootFolder: series.rootFolder,
    monitored: series.monitored,
    autoDownload: series.autoDownload,
    coverImage: series.coverImage,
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
