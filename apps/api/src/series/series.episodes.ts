/**
 * Public surface of the episode list.
 *
 * The builder, its schedule projection, the queue matcher and the status rules used to live in this
 * one file; each now has its own `series.episode.*` module so no file carries the whole season at
 * once. This module stays as the stable entry point every other feature (`airing`, `downloads`,
 * `queue`, `releases`, `scoring`) and the specs import, so the split changed no caller.
 *
 * `episodeStatus` is the name the callers written before the split import (W8a): it is the same
 * function as `episodeStatusOf`, not a positional copy of it, so the two spellings cannot disagree.
 */
export { buildEpisodeList } from './series.episode.build.js';
export { downloadOf, findEpisodeDownload } from './series.episode.download.js';
export { hasKnownTotal } from './series.episode.rules.js';
export { projectAirDates } from './series.episode.schedule.js';
export {
  episodeStatusOf,
  episodeStatusOf as episodeStatus,
  isUpcoming,
  playerStateOf,
} from './series.episode.status.js';
export { DOWNLOADING_QUEUE_STATES } from './series.episode.types.js';
export type { EpisodeDownloadMatch, EpisodeListContext } from './series.episode.types.js';
