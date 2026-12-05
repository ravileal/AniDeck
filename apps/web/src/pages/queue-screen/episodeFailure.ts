import type { EpisodeDTO } from '../../api/types';

/**
 * The raw reason behind a failure, as the api sent it (T85): the player's probe note for a file it
 * could not open, else the download row's own `lastError`, else its preparation error.
 *
 * `null` is "the api did not say" — the failure modal prints that explicitly instead of inventing a
 * cause. The code never reaches the row: it is the modal's job, once the viewer asks why.
 */
export const episodeFailureReason = (episode: EpisodeDTO): string | null => {
  if (episode.playback?.state === 'player_unavailable') return episode.playback.reason ?? null;
  const download = episode.download ?? null;
  const named = download?.lastError?.trim() || download?.prepareError?.trim() || '';
  return named === '' ? null : named;
};
