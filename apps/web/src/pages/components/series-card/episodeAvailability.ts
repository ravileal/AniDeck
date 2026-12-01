import { episodeLabel } from '../../../api/series';
import type { EpisodeDTO, QueueState, SeriesDTO, WatchEpisodeDTO } from '../../../api/types';
import type { PlaybackTarget } from '../PlayerModal';

/**
 * The one fact an episode row reads before it offers anything, and the player target its verbs
 * produce (T49, T71).
 *
 * `episodeAvailability` is the *sentence* — what the user is told about this row right now — and
 * `episodePlaybackTarget` is the *destination* — what "Baixar e assistir" opens. Both are pure, so
 * the dialog and its spec read the same words without a render.
 */

/** One row's two verbs; the pair is what the card menu offers for every episode. */
export type EpisodeAction = 'download' | 'watch';

/** What the dialog paints under the list after an action, success or failure alike. */
export interface EpisodeNotice {
  tone: 'success' | 'danger';
  title: string;
  description: string;
  /** True only for a failure the next "Procurar de novo" could fix. */
  retryable: boolean;
}

/**
 * The last download's own words, per terminal state (T49, T53).
 *
 * A terminal row is not "in the queue": saying so would make a cancelled or failed download look
 * like it is still coming. `importing` is the importer working right now, and `imported` is a row
 * that already finished — its file is gone, so the episode is downloadable again, not "na fila".
 */
const DOWNLOAD_STATE_LABEL: Readonly<Record<QueueState, string>> = Object.freeze({
  queued: 'Na fila de downloads',
  published: 'Na fila de downloads',
  downloading: 'Na fila de downloads',
  importing: 'Importando o arquivo',
  imported: 'Pronto para baixar',
  failed: 'O último download falhou',
  cancelled: 'O último download foi cancelado',
  swapped: 'O último torrent foi trocado',
});

/** `Pronto para baixar`, `Na fila` — the one fact that decides what the row's buttons may offer. */
export const episodeAvailability = (episode: EpisodeDTO): string => {
  if (episode.hasFile) return 'Já está na biblioteca';
  const download = episode.download ?? null;
  if (download === null) {
    return episode.aired === true ? 'Pronto para baixar' : 'Ainda não foi ao ar';
  }
  // T71: the player's preparation leg is its own sentence. A row the api is still preparing must
  // not read as "na fila" (it is not waiting for the download client yet) and never as a failure.
  if (download.phase === 'preparing') return 'Preparando o download';
  if (download.phase === 'failed' && (download.prepareError ?? null) !== null) {
    return 'O player não aceitou o torrent';
  }
  return DOWNLOAD_STATE_LABEL[download.state];
};

/**
 * What the player opens after "Baixar e assistir": the episode itself when the api gave it an id
 * (that route also reports progress), else the queue row the watch call produced. `null` only for
 * a synthetic episode with no queue row at all — there is nothing the player could be pointed at.
 */
export const episodePlaybackTarget = (
  series: SeriesDTO,
  episode: EpisodeDTO,
  answer: WatchEpisodeDTO,
): PlaybackTarget | null => {
  const title = `${series.titleRomaji} · ${episodeLabel(episode)}`;
  if (episode.id !== null) return { kind: 'episode', id: episode.id, title };
  if (answer.queueItemId !== null) return { kind: 'queue', id: answer.queueItemId, title };
  return null;
};
