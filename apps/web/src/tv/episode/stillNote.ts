import type { PlaybackDTO } from '../../api/types';
import type { TvEpisode } from '../tvSeriesApi';
import { failureCopy } from './copy';
import type { EpisodeCardState } from './state';

/**
 * The still's sentence, in the words the TV already approved (Onda 0), derived from the union.
 *
 * `null` where the still deliberately prints nothing: a downloaded row is described by its circle,
 * a row the removal owns by its band, and a file nobody has answered for yet by nothing at all —
 * the reviewer's `Falhou: player_unavailable` came from this function inventing a verdict.
 *
 * Two rules the reviewed bundle broke:
 *
 * - **A failure prints a sentence, never a code** (T83 §4): `Falhou: player_unavailable` became
 *   "O player não conseguiu abrir este episódio.", and the code itself only travels as `data-*`.
 * - **An in-flight row always says it is downloading** (T83 §5): the note used to be suppressed as
 *   soon as play was offered, so two rows of the same state read differently on the same screen.
 */

/**
 * The sentence for a row with **no file of its own**: the api's own reason when it has one, and the
 * still's hint (`Assistir enquanto baixa`) on an episode the tracker holds.
 */
const idleNote = (
  state: EpisodeCardState,
  episode: Pick<TvEpisode, 'id'>,
  playback: PlaybackDTO | null,
): string => {
  const reason = playback?.reason?.trim() || 'sem arquivo';
  if (state.kind === 'unavailable') return reason;
  return episode.id === null ? reason : 'Assistir enquanto baixa';
};

export function stillNote(
  state: EpisodeCardState,
  episode: Pick<TvEpisode, 'id'>,
  playback: PlaybackDTO | null,
): string | null {
  switch (state.kind) {
    case 'upcoming':
      // The one sentence of a row that has not aired, date included (T83 §2).
      return state.note;
    case 'downloaded':
    case 'removing':
    case 'unanswered':
      return null;
    case 'unavailable':
    case 'missing':
      return idleNote(state, episode, playback);
    case 'preparing':
    case 'downloading':
      // Whether or not the row can be watched while it lands, it is still downloading.
      return 'Baixando…';
    case 'failed':
      return failureCopy(state.reason);
  }
}
