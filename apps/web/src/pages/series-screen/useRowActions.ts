import { useCallback, useState } from 'react';
import { useToast } from '@ravileal/ui';
import { api, toApiError } from '../../api/client';
import { getPlayback } from '../../api/playback';
import { fetchEpisodeOptions } from '../../api/releases';
import type { EpisodeOptionsResult } from '../../api/releases';
import { patchEpisodeWatched, setEpisodeMonitored } from '../../api/series';
import type { EpisodeDTO, SeriesDetailDTO } from '../../api/types';
import { playerFailureReason } from '../components/EpisodeRow';
import { useGrabRelease } from '../components/useGrabRelease';
import { episodeCode } from './rows';

/**
 * The verbs of one episode row: grab, cancel, retry, retry the preparation, monitor and watched.
 *
 * Every one of them is one row action against the api (T20.1): the busy mark belongs to the row, a
 * failure raises one toast with the api's message and leaves the row as it was, and a success
 * re-reads the season so the status the action changed is the one on screen. The two modals the
 * rows open (download details, approved-release picker) are their state, since the row only asks
 * and the page lays the modal out.
 */
export interface RowActions {
  /** The row whose download detail is open; `null` keeps the modal closed (T9.17). */
  downloadEpisode: EpisodeDTO | null;
  /** The row whose approved-release options are open; `null` keeps the modal closed (T19.2). */
  optionsEpisode: EpisodeDTO | null;
  openDownload: (row: EpisodeDTO) => void;
  closeDownload: () => void;
  openOptions: (row: EpisodeDTO) => void;
  closeOptions: () => void;
  grabEpisode: (row: EpisodeDTO) => void;
  cancelEpisode: (row: EpisodeDTO) => void;
  retryEpisode: (row: EpisodeDTO) => void;
  /** Moves a waiting download to the front of the client's queue. */
  jumpEpisode: (row: EpisodeDTO) => void;
  /** Removes a waiting download from the client's queue (the same write as `cancelEpisode`). */
  removeFromQueue: (row: EpisodeDTO) => void;
  retryPrepare: (row: EpisodeDTO) => void;
  monitorEpisode: (row: EpisodeDTO, monitored: boolean) => void;
  watchedEpisode: (row: EpisodeDTO, watched: boolean) => void;
}

export interface RowActionOptions {
  series: SeriesDetailDTO | null;
  reload: () => void;
  toast: ReturnType<typeof useToast>;
  /** The busy mark of this screen, shared with the file removal. */
  begin: (row: EpisodeDTO) => void;
  end: () => void;
}

/**
 * The four verbs that write to the covering queue row, as data: `cancel` and `remove` are the same
 * request (removing from the queue IS the cancel) and only the toast tells them apart, which is the
 * one place the user's word for the action lives.
 */
const QUEUE_VERBS = {
  cancel: { title: 'Não foi possível cancelar', send: api.cancelQueueItem },
  remove: { title: 'Não foi possível remover da fila', send: api.cancelQueueItem },
  jump: { title: 'Não foi possível furar a fila', send: api.jumpQueueItem },
  retry: { title: 'Não foi possível tentar novamente', send: api.retryQueueItem },
} as const;

type QueueVerb = keyof typeof QUEUE_VERBS;

export function useRowActions({ series, reload, toast, begin, end }: RowActionOptions): RowActions {
  const [downloadEpisode, setDownloadEpisode] = useState<EpisodeDTO | null>(null);
  const [optionsEpisode, setOptionsEpisode] = useState<EpisodeDTO | null>(null);
  const { grab } = useGrabRelease();

  const openDownload = useCallback((row: EpisodeDTO): void => setDownloadEpisode(row), []);
  const closeDownload = useCallback((): void => setDownloadEpisode(null), []);
  const openOptions = useCallback((row: EpisodeDTO): void => setOptionsEpisode(row), []);
  const closeOptions = useCallback((): void => setOptionsEpisode(null), []);

  /*
   * One row action against the api (T20.1): a failure raises one toast with the api message and
   * leaves the row as it was, and a success reloads the list so the status the action changed is
   * the one the screen shows.
   */
  const runRowAction = useCallback(
    (row: EpisodeDTO, title: string, action: () => Promise<unknown>): void => {
      begin(row);
      void action()
        .then(
          () => {
            reload();
          },
          (reason: unknown) => {
            toast.showToast({
              title,
              description: toApiError(reason).message,
              tone: 'danger',
            });
          },
        )
        .finally(() => end());
    },
    [begin, end, reload, toast],
  );

  /*
   * The row's `Baixar` (T19.2): read the approved options (searching the indexers once when the
   * stored read has none), grab the first row of the API order, and let the hook's toast be the only
   * success message. The busy mark stays set until the whole chain — read and grab — settles.
   */
  const grabEpisode = useCallback(
    (row: EpisodeDTO): void => {
      if (series === null) return;
      const movie = series.format === 'MOVIE';
      const code = episodeCode(row, movie);
      const query = movie ? {} : { season: series.season, episode: row.number };
      begin(row);

      void (async () => {
        try {
          let result: EpisodeOptionsResult;
          try {
            result = await fetchEpisodeOptions(series.id, query);
          } catch (reason: unknown) {
            toast.showToast({
              title: 'Não foi possível buscar lançamentos',
              description: toApiError(reason).message,
              tone: 'danger',
            });
            return;
          }

          const best = result.releases[0];
          if (best === undefined) {
            toast.showToast({
              title: 'Nenhum lançamento aprovado',
              description: `Os indexadores não retornaram nenhum lançamento aprovado para ${code}.`,
              tone: 'warning',
            });
            return;
          }

          // T19.3: the click names the episode, so a pack download narrows to that file. A film has
          // no season/episode context and keeps asking for the whole release.
          const grabbed = await grab(
            best,
            movie ? {} : { season: series.season, episodes: [row.number] },
          );
          if (grabbed.ok) {
            reload();
            return;
          }
          if (grabbed.blocked !== null) {
            toast.showToast({
              title: 'Download bloqueado',
              description: grabbed.blocked.message,
              tone: 'warning',
            });
          }
        } finally {
          end();
        }
      })();
    },
    [begin, end, grab, reload, series, toast],
  );

  /**
   * One write against the covering queue row; a synthetic row (no download) does nothing.
   * Spec 51: cancel/remove from an episode row whose covering item names more than one
   * episode cancel only this episode; the queue screen keeps the whole-item cancel.
   */
  const sendToQueue = useCallback(
    (row: EpisodeDTO, verb: QueueVerb): void => {
      const queueItemId = row.download?.queueItemId;
      if (queueItemId === undefined) return;
      const { title, send } = QUEUE_VERBS[verb];
      const episodeOnly = (verb === 'cancel' || verb === 'remove') && (row.pack?.total ?? 0) > 1;
      runRowAction(row, title, () =>
        episodeOnly ? api.cancelQueueEpisodeItem(queueItemId, row.number) : send(queueItemId),
      );
    },
    [runRowAction],
  );

  const cancelEpisode = useCallback(
    (row: EpisodeDTO): void => sendToQueue(row, 'cancel'),
    [sendToQueue],
  );

  /*
   * "Furar fila" is one write against the covering queue row: the api moves the torrent to the front
   * of the client's queue and raises the row's priority, and the reload paints the new order.
   */
  const jumpEpisode = useCallback(
    (row: EpisodeDTO): void => sendToQueue(row, 'jump'),
    [sendToQueue],
  );

  /** Removing a waiting download from the queue is the cancel, with its own word on the toast. */
  const removeFromQueue = useCallback(
    (row: EpisodeDTO): void => sendToQueue(row, 'remove'),
    [sendToQueue],
  );

  const retryEpisode = useCallback(
    (row: EpisodeDTO): void => sendToQueue(row, 'retry'),
    [sendToQueue],
  );

  /*
   * T47: the retry of a preparation failure. The file is already in the library, so there is
   * nothing to download again — the api probes the player for that exact file, and the reload is
   * what turns the row back into `Baixado` once the player answers. A player that still refuses
   * keeps the row where it is and the toast names the reason.
   */
  const retryPrepare = useCallback(
    (row: EpisodeDTO): void => {
      if (row.id === null) return;
      runRowAction(row, 'Não foi possível preparar o episódio', async () => {
        const answer = await getPlayback('episode', row.id as number);
        if (!answer.enabled || answer.hls_url === null) {
          throw new Error(
            playerFailureReason(answer.reason) ?? 'O player não conseguiu abrir o arquivo.',
          );
        }
      });
    },
    [runRowAction],
  );

  const monitorEpisode = useCallback(
    (row: EpisodeDTO, monitored: boolean): void => {
      if (series === null || row.id === null) return;
      runRowAction(row, 'Não foi possível atualizar', () =>
        setEpisodeMonitored(series.id, row.season, row.number, monitored),
      );
    },
    [runRowAction, series],
  );

  const watchedEpisode = useCallback(
    (row: EpisodeDTO, watched: boolean): void => {
      if (series === null || row.id === null) return;
      runRowAction(row, 'Não foi possível atualizar', () =>
        patchEpisodeWatched(series.id, row.season, row.number, watched),
      );
    },
    [runRowAction, series],
  );

  return {
    downloadEpisode,
    optionsEpisode,
    openDownload,
    closeDownload,
    openOptions,
    closeOptions,
    grabEpisode,
    cancelEpisode,
    retryEpisode,
    jumpEpisode,
    removeFromQueue,
    retryPrepare,
    monitorEpisode,
    watchedEpisode,
  };
}
