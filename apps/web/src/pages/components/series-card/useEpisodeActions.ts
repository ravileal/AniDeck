import { useCallback, useState } from 'react';
import { toApiError } from '../../../api/client';
import {
  downloadEpisode,
  episodeFailureNotice,
  episodeLabel,
  watchEpisode,
} from '../../../api/series';
import type { EpisodeDTO, SeriesDTO } from '../../../api/types';
import type { PlaybackTarget } from '../PlayerModal';
import type { EpisodeAction, EpisodeNotice } from './episodeAvailability';
import { episodePlaybackTarget } from './episodeAvailability';

/**
 * The episode menu's two writes, and everything the dialog says about them (T49).
 *
 * Both verbs run the exact chain the series page runs — no second download path:
 *
 * - **Baixar** reads the episode's approved options and grabs the first row of the api's order with
 *   the season/episode selection that narrows a pack to the clicked file (`downloadEpisode`);
 * - **Baixar e assistir** posts `…/watch`, which guarantees the queue row through the same selection
 *   rule and answers the playback to open while it downloads.
 *
 * A failure names the reason (T49): `no_release` offers a fresh search, `release_blocked` prints the
 * api's stored blocklist reason, an unmonitored episode says so, and a transport/hub failure says
 * which one did not answer. The generic sentence is only the fallback for a reason this screen
 * cannot classify, and it always carries the api's own message.
 */

export interface EpisodeActionsOptions {
  series: SeriesDTO;
  /** The season's rows, as the read answered them (for the retry to find its episode again). */
  episodes: readonly EpisodeDTO[];
  onLibraryChanged: (() => void) | undefined;
  onPlay: (target: PlaybackTarget) => void;
}

export interface EpisodeActions {
  /** `${number}:${action}` of the press in flight, or `null`. */
  busy: string | null;
  /** What the dialog paints under the list after the last action. */
  notice: EpisodeNotice | null;
  /** `true` while the failure in `notice` is worth another attempt. */
  retryable: boolean;
  run: (episode: EpisodeDTO, action: EpisodeAction) => Promise<void>;
  /** Runs the last failed press again, on the episode it belonged to. */
  retryLast: () => void;
}

export function useEpisodeActions({
  series,
  episodes,
  onLibraryChanged,
  onPlay,
}: EpisodeActionsOptions): EpisodeActions {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<EpisodeNotice | null>(null);
  const [retry, setRetry] = useState<{ number: number; action: EpisodeAction } | null>(null);

  const showFailure = useCallback(
    (
      failure: { title: string; description: string; retry: boolean },
      number: number,
      action: EpisodeAction,
    ): void => {
      setNotice({ tone: 'danger', ...failure, retryable: failure.retry });
      setRetry(failure.retry ? { number, action } : null);
    },
    [],
  );

  /** `true` when the attempt reached the api: the page then re-reads the library. */
  const runWatch = useCallback(
    async (episode: EpisodeDTO): Promise<boolean> => {
      const answer = await watchEpisode(series.id, episode.season, episode.number);
      if ((answer.playback?.mode ?? 'none') === 'none') {
        // The download is real even when the player cannot serve it yet: say so instead of
        // opening a surface that would only paint "nada para reproduzir".
        setNotice({
          tone: 'success',
          title: 'Download iniciado',
          description: `${episodeLabel(episode)} entrou na fila. O player abre quando o arquivo chegar.`,
          retryable: false,
        });
        return true;
      }
      const target = episodePlaybackTarget(series, episode, answer);
      setNotice({
        tone: 'success',
        title: 'Abrindo o player',
        description: `Reproduzindo ${episodeLabel(episode)}.`,
        retryable: false,
      });
      if (target !== null) onPlay(target);
      return true;
    },
    [onPlay, series],
  );

  /** `false` when the grab failed: a failed outcome is not a reason to re-read the library. */
  const runDownload = useCallback(
    async (episode: EpisodeDTO): Promise<boolean> => {
      const outcome = await downloadEpisode(series.id, episode.season, episode.number);
      if (!outcome.ok) {
        showFailure(episodeFailureNotice(outcome.error), episode.number, 'download');
        return false;
      }
      setNotice({
        tone: 'success',
        title: 'Download na fila',
        description: `${episodeLabel(episode)} entrou na fila de downloads.`,
        retryable: false,
      });
      return true;
    },
    [series.id, showFailure],
  );

  const run = useCallback(
    async (episode: EpisodeDTO, action: EpisodeAction): Promise<void> => {
      setBusy(`${episode.number}:${action}`);
      setNotice(null);
      setRetry(null);

      try {
        const reached =
          action === 'download' ? await runDownload(episode) : await runWatch(episode);
        if (reached) onLibraryChanged?.();
      } catch (reason: unknown) {
        showFailure(episodeFailureNotice(toApiError(reason)), episode.number, action);
      } finally {
        setBusy(null);
      }
    },
    [onLibraryChanged, runDownload, runWatch, showFailure],
  );

  const retryLast = useCallback((): void => {
    if (retry === null) return;
    const episode = episodes.find((candidate) => candidate.number === retry.number);
    if (episode === undefined) return;
    void run(episode, retry.action);
  }, [episodes, retry, run]);

  return { busy, notice, retryable: retry !== null, run, retryLast };
}
