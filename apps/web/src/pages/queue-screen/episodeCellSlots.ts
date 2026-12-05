import type { EpisodeDTO } from '../../api/types';
import { episodeFailureReason } from './episodeStatus';

/**
 * The two slots the `Ação` cell fills before its verb (T85): the player and the failure's reason.
 *
 * They live apart from the state union because they are readings of one episode, not permissions:
 * the table (`episodeActions.ts`) says *what a kind may do*, and these two say *what the row has to
 * open* and *why it failed*. Keeping them here is also what keeps the union's file under its size
 * ceiling as the failure grammar grew.
 */

/** The player slot: a file on disk, or a download in flight that the api already serves. */
/** `▶ Assistir`, as the cell paints it: one route, one name, and whether it is still turning. */
export interface EpisodePlaySlot {
  id: number;
  title: string;
  code: string;
  /** The player has not answered for this row yet (T85): the border turns, the text goes. */
  preparing: boolean;
}

/** The failure's reason, verbatim from the api; `null` when it did not send one. */
export interface EpisodeFailureSlot {
  reason: string | null;
}

export const playOf = (
  episode: EpisodeDTO,
  seriesTitle: string,
  code: string,
): EpisodePlaySlot | null => {
  // A failed preparation is not playable (the api would answer `enabled:false`) and a synthetic row
  // has nothing to open (T36/T45/T47).
  if (episode.id === null || episode.playback?.state === 'player_unavailable') return null;
  if (!episode.hasFile && episode.status !== 'downloading') return null;
  return {
    id: episode.id,
    title: `${seriesTitle} ${code}`.trim(),
    code,
    // T85: `preparing` turns the button's own border instead of printing a sentence beside it.
    preparing: episode.download?.phase === 'preparing',
  };
};

/**
 * The failure slot: the api's own reason, never a sentence composed here.
 *
 * The player's probe note wins (a file on disk it could not open, T47); then the download row's
 * `lastError`, then its preparation error. `null` means the api said nothing, and the modal says
 * exactly that instead of inventing a cause (T85).
 */
export const failureOf = (episode: EpisodeDTO): EpisodeFailureSlot | null => {
  if (episode.playback?.state === 'player_unavailable') {
    return { reason: episode.playback.reason ?? null };
  }
  if (episode.status !== 'failed' && episode.download?.phase !== 'failed') return null;
  return { reason: episodeFailureReason(episode) };
};
