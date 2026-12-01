/**
 * Public surface of the domain → DTO mapping (task T2.2).
 *
 * The series shape and the episode shape used to share this file; each now lives in its own
 * `series.mapper.*` module and this stays the stable entry point, so `series.refresh`,
 * `progress/episode-list.enricher` and every spec keep importing the same names.
 */
export { toEpisodeDto, toEpisodeFileDto } from './series.mapper.episode.js';
export type { EpisodeDtoContext } from './series.mapper.episode.js';
export { toSeriesDto, toSeriesRelationDto } from './series.mapper.series.js';
