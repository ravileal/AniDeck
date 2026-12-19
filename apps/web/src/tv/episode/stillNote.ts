import type { PlaybackDTO } from '../../api/types';
import { transferSentence } from '../../api/transfer';
import type { TvEpisode } from '../tvSeriesApi';
import { failureCopy, missingCopy } from './copy';
import type { EpisodeCardState } from './state';

/**
 * The still's sentence, in the words the TV already approved (Onda 0), derived from the union.
 *
 * `null` where the still deliberately prints nothing: a downloaded row is described by its circle,
 * a row the removal owns by its band, and a file nobody has answered for yet by nothing at all —
 * the reviewer's `Falhou: player_unavailable` came from this function inventing a verdict.
 *
 * Three rules the reviewed bundle broke:
 *
 * - **A failure prints a sentence, never a code** (T83 §4): `Falhou: player_unavailable` became
 *   "O player não conseguiu abrir este episódio.", and the code itself only travels as `data-*`.
 * - **An in-flight row always says something about the download** (T83 §5): the note used to be
 *   suppressed as soon as play was offered, so two rows of the same state read differently on the
 *   same screen.
 * - **`Baixando` needs the client's proof.** The queue's `published` state only means "handed to
 *   the client"; a torrent the client does not hold, or one parked at 0 B/s, is not downloading and
 *   the row says so (`transferSentence`) instead of claiming a transfer that is not happening.
 */

/**
 * The sentence for a row with **no file of its own**: the api's own reason when it has one, and the
 * still's hint (`Assistir enquanto baixa`) only when the player really serves this episode as a live
 * stream — a row with nothing in flight has nothing to watch while anything lands.
 */
const idleNote = (
  state: EpisodeCardState,
  episode: Pick<TvEpisode, 'id'>,
  playback: PlaybackDTO | null,
): string => {
  const reason = missingCopy(playback?.reason);
  if (state.kind === 'unavailable') return reason;
  if (episode.id === null) return reason;
  const live = playback?.enabled === true && playback.mode === 'live';
  return live ? 'Assistir enquanto baixa' : reason;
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
      return null;
    case 'unanswered':
      // Spec 58: neutral verification/retry row — the status tag speaks, no invented failure.
      return null;
    case 'unavailable':
    case 'missing':
      return idleNote(state, episode, playback);
    case 'preparing':
      // The player is still accepting the torrent: no byte has been fetched yet, so the row says
      // what it is waiting for instead of "Baixando".
      return state.note ?? 'Aguardando o download começar…';
    case 'downloading':
      // Whether or not the row can be watched while it lands, the sentence is the client's verdict:
      // moving, stalled, complete-and-not-imported, absent or unconfirmed.
      return transferSentence(state.transfer) ?? `Baixando… ${state.percent}%`;
    case 'failed':
      return failureCopy(state.reason);
  }
}
