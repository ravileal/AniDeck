import type { TvEpisode } from '../tvSeriesApi';
import type { EpisodeCardEpisode } from './state';

/**
 * The state union's view of an episode: a structural subset, so a field the api adds never has to be
 * threaded through the row. It lives apart from `row.ts` because the adapter is a fact about the
 * DTO, while the row is a fact about the paint — the row file was already at its quality ratchet.
 */
export const cardEpisodeOf = (episode: TvEpisode): EpisodeCardEpisode => ({
  id: episode.id,
  aired: episode.aired === true,
  airDate: episode.airDate,
  monitored: episode.monitored === true,
  hasFile: episode.hasFile === true,
  download: episode.download ?? null,
  progress: episode.progress,
  playback: episode.playback ?? null,
});
