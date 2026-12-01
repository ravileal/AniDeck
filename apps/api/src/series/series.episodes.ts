import type { EpisodePlayerDto, EpisodeStatus } from './series.dto.js';
import { episodeStatusOf } from './series.episode.status.js';
import type { EpisodeDownloadMatch } from './series.episode.types.js';

/**
 * Public surface of the episode list.
 *
 * The builder, its schedule projection, the queue matcher and the status rules used to live in this
 * one file; each now has its own `series.episode.*` module so no file carries the whole season at
 * once. This module stays as the stable entry point every other feature (`airing`, `downloads`,
 * `queue`, `releases`, `scoring`) and the specs import, so the split changed no caller.
 */
export { buildEpisodeList } from './series.episode.build.js';
export { downloadOf, findEpisodeDownload } from './series.episode.download.js';
export { hasKnownTotal } from './series.episode.rules.js';
export { projectAirDates } from './series.episode.schedule.js';
export { episodeStatusOf, isUpcoming, playerStateOf } from './series.episode.status.js';
export { DOWNLOADING_QUEUE_STATES } from './series.episode.types.js';
export type { EpisodeDownloadMatch, EpisodeListContext } from './series.episode.types.js';

/**
 * The positional spelling of the status rule, kept for the callers and specs written before the
 * split. `episodeStatusOf` is the implementation; this only forwards, so both spellings can never
 * disagree.
 */
export const episodeStatus = (
  hasFile: boolean,
  monitored: boolean,
  match: EpisodeDownloadMatch | null,
  airDate: string | null,
  now: Date,
  unaired = false,
  player: EpisodePlayerDto | null = null,
): EpisodeStatus => episodeStatusOf({ hasFile, monitored, match, airDate, now, unaired, player });
