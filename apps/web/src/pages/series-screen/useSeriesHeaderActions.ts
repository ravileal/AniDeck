import { useCallback, useState } from 'react';
import { useToast } from '@ravileal/ui';
import type { Dispatch, SetStateAction } from 'react';
import { api, toApiError } from '../../api/client';
import { downloadAllEpisodes, episodeFailureNotice } from '../../api/series';
import type { SeriesDetailDTO } from '../../api/types';
import { REMOVAL_MS } from '../../components/undo';
import { downloadAllSummary } from './labels';
import { flagPatch, withSeriesFlag } from './seriesFlags';
import type { SeriesFlag } from './seriesFlags';

/**
 * The commands in the header card: monitor, auto-download, download-all and remove the series.
 *
 * They are the only writes the screen starts by itself (the row verbs live with the rows). The two
 * switches are optimistic and roll back on failure; `Baixar todos` reports the bulk route's counts;
 * removing the series spells `deleteFiles=false`, because removing the tracked item must never
 * silently unlink the user's files (T54).
 */
export interface SeriesHeaderActions {
  /** The series removal is in flight: the card fades and no second press is sent (T54). */
  deleting: boolean;
  downloadingAll: boolean;
  toggleMonitored: (monitored: boolean) => void;
  toggleAutoDownload: (autoDownload: boolean) => void;
  downloadAll: () => void;
  deleteSeries: () => void;
}

export interface SeriesHeaderActionOptions {
  series: SeriesDetailDTO | null;
  setSeries: Dispatch<SetStateAction<SeriesDetailDTO | null>>;
  /** The id from the route: the removal is the one write that does not need the payload. */
  seriesId: number;
  /** `useNavigate()`: the removal is the one write that leaves the screen. */
  navigate: (to: string) => void;
  toast: ReturnType<typeof useToast>;
}

export function useSeriesHeaderActions({
  series,
  setSeries,
  seriesId,
  navigate,
  toast,
}: SeriesHeaderActionOptions): SeriesHeaderActions {
  const [deleting, setDeleting] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);

  /*
   * One flag, painted first and confirmed by the api: the switch answers the press immediately, a
   * failure puts the old value back and names the reason once.
   */
  const patchFlag = useCallback(
    (flag: SeriesFlag, value: boolean): void => {
      if (series === null) return;
      const previous = series[flag];
      setSeries(withSeriesFlag(series, flag, value));

      void api.updateSeries(series.id, flagPatch(flag, value)).then(
        (updated) => {
          setSeries((current) => (current === null ? current : { ...current, ...updated }));
        },
        (reason: unknown) => {
          setSeries((current) =>
            current === null ? current : withSeriesFlag(current, flag, previous),
          );
          toast.showToast({
            title: 'Não foi possível atualizar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [series, setSeries, toast],
  );

  const toggleMonitored = useCallback(
    (monitored: boolean): void => patchFlag('monitored', monitored),
    [patchFlag],
  );

  const toggleAutoDownload = useCallback(
    (autoDownload: boolean): void => patchFlag('autoDownload', autoDownload),
    [patchFlag],
  );

  const downloadAll = useCallback((): void => {
    if (series === null || downloadingAll) return;
    setDownloadingAll(true);

    void downloadAllEpisodes(series.id).then(
      (result) => {
        setDownloadingAll(false);
        toast.showToast({
          title: 'Download em lote',
          description: downloadAllSummary(result),
          tone: 'success',
        });
      },
      (reason: unknown) => {
        setDownloadingAll(false);
        // T53: the bulk route's refusals are reasons too — a 502 `indexers_unavailable` says the
        // indexers did not answer instead of one generic "não foi possível baixar".
        const notice = episodeFailureNotice(toApiError(reason));
        toast.showToast({
          title: notice.title,
          description: notice.description,
          tone: 'danger',
        });
      },
    );
  }, [downloadingAll, series, toast]);

  /*
   * The route that no longer exists cannot be re-read, so the navigation waits for the animation and
   * then goes to the library. `deleteFiles=false` is stated next to the control on screen instead
   * of being asked in a dialog.
   */
  const deleteSeries = useCallback((): void => {
    if (deleting) return;
    setDeleting(true);
    void Promise.all([
      api.deleteSeries(seriesId, { deleteFiles: false }),
      new Promise<void>((resolve) => window.setTimeout(resolve, REMOVAL_MS)),
    ]).then(
      () => {
        setDeleting(false);
        toast.showToast({
          title: 'Série removida',
          description: series?.titleRomaji,
          tone: 'success',
        });
        navigate('/');
      },
      (reason: unknown) => {
        setDeleting(false);
        toast.showToast({
          title: 'Não foi possível excluir',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [deleting, navigate, series, seriesId, toast]);

  return {
    deleting,
    downloadingAll,
    toggleMonitored,
    toggleAutoDownload,
    downloadAll,
    deleteSeries,
  };
}
