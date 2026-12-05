import type { EpisodeDTO } from '../../api/types';

/**
 * The player's own verdict on a row, which wins over every other label (T47/T71); `null` when it has
 * none.
 *
 * It lives apart from the label table because it is a different authority: `status` is the
 * *download's* word, and this is the *player's* — a file it could not open must never read as
 * "Baixado", and a torrent it has not accepted yet is not "Baixando".
 */
export const phaseLabel = (episode: EpisodeDTO): string | null => {
  // T47: a file in the library that the player could not open is a preparation failure, not a
  // download one: `status` is the download's own word and would send the user to re-download a file
  // that is already there.
  if (episode.playback?.state === 'player_unavailable') return 'Falha no preparo';
  const phase = episode.download?.phase ?? null;
  // T71: the download exists but the player is still accepting the torrent — the bytes are not being
  // fetched yet, and this is a wait, never an error.
  if (phase === 'preparing') return 'Preparando o download';
  // Only a *preparation* failure is the player's: a `failed` row with no `prepareError` is the
  // download or the importer, and keeps its own word.
  if (phase === 'failed' && (episode.download?.prepareError ?? null) !== null) {
    return 'Player não aceitou';
  }
  return null;
};
