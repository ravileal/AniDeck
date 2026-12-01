/**
 * Public surface of the delete paths (T20.1, T25.2, T25.3, T49).
 *
 * `DELETE /series/:id` and `DELETE /series/:id/episodes/:season/:number/file` are two flows with
 * their own modules — one drops a whole series and its torrents, the other one file and its pack
 * verdict — and this stays the stable entry point `SeriesService` imports.
 */
export { deleteEpisodeFile } from './series.removal.episode.js';
export { removeSeries } from './series.removal.series.js';
export type { RemoveSeriesResultDto } from './series.removal.series.js';
export { isInsideLibrary } from './series.removal.support.js';
