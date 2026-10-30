import type { Episode, EpisodeFile, Series } from '../db/types.js';
import type { EpisodeDto, EpisodeFileDto, SeriesDto } from './series.dto.js';

/**
 * Domain → DTO mapping (task T2.2). Repositories already return camelCase domain objects, so this
 * only re-shapes episode files and keeps the response types disjoint from the persistence layer.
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
});

export const toSeriesDto = (series: Series): SeriesDto => ({
  id: series.id,
  anilistId: series.anilistId,
  malId: series.malId,
  titleRomaji: series.titleRomaji,
  titleEnglish: series.titleEnglish,
  titleNative: series.titleNative,
  synonyms: [...series.synonyms],
  format: series.format,
  year: series.year,
  episodesTotal: series.episodesTotal,
  rootFolder: series.rootFolder,
  monitored: series.monitored,
  coverImage: series.coverImage,
  createdAt: series.createdAt,
});
