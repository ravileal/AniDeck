import { useCallback, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, ListCard, ListRow, Modal, Skeleton, useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import { downloadAllEpisodes, setSeriesTracking } from '../../api/series';
import type { DownloadAllResultDTO } from '../../api/types';
import { downloadAllSummary } from '../SeriesPage';
import { OptionText, ToneChip } from './series-mode/ToneChip';
import { seriesModeOptions } from './series-mode/options';
import type { SeriesModeAction, SeriesModeModalProps } from './series-mode/types';
import { useSeriesDetail } from './series-mode/useSeriesDetail';

export type {
  SeriesModeAction,
  SeriesModeModalProps,
  SeriesModeOption,
  SeriesModeTone,
} from './series-mode/types';
export { seriesModeOptions } from './series-mode/options';
export { ToneChip } from './series-mode/ToneChip';
export {
  RemoveSeriesDialog,
  removableFiles,
  removalDiskLabel,
  removalToastDescription,
  removedEpisodesSentence,
} from './series-mode/removal';
export type { RemovalChoice } from './series-mode/removal';

/**
 * The one mode dialog the library card opens (task T26.4), replacing the bare monitor toggle
 * (grid) and the monitor `Switch` (list). The card's marker is a bookmark that states the current
 * mode; what the user can *do* about that mode is a list of four verbs, and each verb needs a
 * sentence to be honest about it — "Baixar tudo" and "Baixar restantes" are the same call to a user
 * who has not counted the episodes, and "Não monitorar" reads as a penalty on a finished show.
 *
 * The dialog reads `GET /api/v1/series/:id` on open because two of the options depend on the episode
 * list, not the series row: `download-all` needs "no file yet", `download-rest` needs "some file and
 * some aired episode still missing". Until that read answers, the dialog paints skeletons — offering
 * `download-all` on a series that already has files would be a guess, and a wrong one.
 *
 * The writes live here (a mode is a decision about one series, made in one dialog); the page only
 * re-reads the library and reports the outcome through `onDone`. The download report is the one
 * toast the dialog owns, because only the call that queues the episodes knows the count — and it
 * reuses `downloadAllSummary` from `SeriesPage`, so the detail screen and the library say the same
 * numbers in the same words.
 *
 * T44 moved the exit out of this list. "Remover da lista" used to be the dialog's last row, which
 * put a destructive verb behind a card control labelled "Monitorar" — the one place a user does not
 * look for it. Removal now has its own action menu on the card (`SeriesCard`) and its own dialog
 * (`series-mode/removal.tsx`), where the user chooses whether the files go too.
 */

/** Skeleton rows painted while the detail read is in flight — never a guessed option list. */
const SKELETON_ROWS = 3;

/** The tracking flags each non-download verb writes (one table, so the two cannot drift). */
const TRACKING_FLAGS: Readonly<
  Record<'follow' | 'add-only', { monitored: boolean; autoDownload: boolean }>
> = Object.freeze({
  follow: { monitored: true, autoDownload: true },
  'add-only': { monitored: false, autoDownload: false },
});

/**
 * The api call of one verb. The two download verbs answer the queue report (the dialog toasts it);
 * the two tracking verbs answer nothing the screen needs to say.
 */
async function performAction(
  action: SeriesModeAction,
  seriesId: number,
): Promise<DownloadAllResultDTO | null> {
  if (action === 'download-all' || action === 'download-rest') {
    return downloadAllEpisodes(seriesId);
  }
  await setSeriesTracking(seriesId, TRACKING_FLAGS[action]);
  return null;
}

export function SeriesModeModal({ series, onClose, onDone }: SeriesModeModalProps): ReactElement {
  const toast = useToast();
  const seriesId = series?.id ?? null;
  // A failed read hides the download verbs (they would be guesses) and keeps the rest.
  const { detail, loading, error: loadError } = useSeriesDetail(seriesId);
  const [busy, setBusy] = useState<SeriesModeAction | null>(null);

  const run = useCallback(
    (action: SeriesModeAction): void => {
      if (seriesId === null || busy !== null) return;

      setBusy(action);
      void performAction(action, seriesId).then(
        (report) => {
          setBusy(null);
          if (report !== null) {
            toast.showToast({
              title: 'Download em lote',
              description: downloadAllSummary(report),
              tone: 'success',
            });
          }
          onDone(action);
        },
        (reason: unknown) => {
          setBusy(null);
          toast.showToast({
            title: 'Não foi possível concluir',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [busy, onDone, seriesId, toast],
  );

  const options = series === null ? [] : seriesModeOptions(series, detail);

  return (
    <Modal
      open={series !== null}
      title={series === null ? '' : series.titleRomaji}
      onClose={onClose}
      maxWidth={520}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {loadError !== null ? (
          <Alert tone="warning" title="Não foi possível ler os episódios">
            {loadError}
          </Alert>
        ) : null}

        {loading ? (
          <OptionSkeleton />
        ) : (
          <ListCard>
            {options.map((option, index) => (
              <ListRow
                key={option.action}
                ariaLabel={option.label}
                borderBottom={index < options.length - 1}
                onClick={() => run(option.action)}
              >
                <ToneChip tone={option.tone}>{option.icon}</ToneChip>
                <OptionText label={option.label} description={option.description} />
              </ListRow>
            ))}
          </ListCard>
        )}
      </div>
    </Modal>
  );
}

/** The skeleton the dialog paints while the episode read is in flight. */
function OptionSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Carregando ações da série">
      <ListCard>
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <ListRow key={`skeleton-${index}`} borderBottom={index < SKELETON_ROWS - 1}>
            <Skeleton width={30} height={30} radius={8} />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
              <Skeleton width="45%" height={12} />
              <Skeleton width="70%" height={10} />
            </span>
          </ListRow>
        ))}
      </ListCard>
    </div>
  );
}
