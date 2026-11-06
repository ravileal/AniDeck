import { Fragment, useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, ListCard, ListRow, Modal, Skeleton, useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import {
  downloadAllEpisodes,
  fetchSeriesDetail,
  removeSeries,
  setSeriesTracking,
} from '../../api/series';
import type { SeriesDTO, SeriesDetailDTO } from '../../api/types';
import { downloadAllSummary } from '../SeriesPage';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon, TrashIcon } from './icons';

/**
 * The one mode dialog the library card opens (task T26.4), replacing the bare monitor toggle
 * (grid) and the monitor `Switch` (list). The card's marker is a bookmark that states the current
 * mode; what the user can *do* about that mode is a list of five verbs, and each verb needs a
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
 */

export type SeriesModeAction = 'download-all' | 'download-rest' | 'follow' | 'add-only' | 'remove';

/** Colour family of an option's chip; the icon and the colour together name the action. */
export type SeriesModeTone = 'accent' | 'info' | 'neutral' | 'danger';

export interface SeriesModeOption {
  action: SeriesModeAction;
  label: string;
  description: string;
  icon: ReactElement;
  tone: SeriesModeTone;
}

export interface SeriesModeModalProps {
  /** `null` keeps the dialog closed; the page clears it on `onClose`. */
  series: SeriesDTO | null;
  onClose: () => void;
  /** The page re-reads the library (and says what happened) once the write resolved. */
  onDone: (action: SeriesModeAction) => void;
}

/**
 * Tone → colour. The kit ships `--ui-accent`, `--ui-blue` and `--ui-red` but no info token, so
 * `info` borrows its blue instead of introducing an app-level palette entry the rest of the shell
 * does not use yet.
 */
const TONE_COLOR: Readonly<Record<SeriesModeTone, string>> = {
  accent: 'var(--ui-accent)',
  info: 'var(--ui-blue)',
  neutral: 'var(--ui-text-2)',
  danger: 'var(--ui-red)',
};

/** Skeleton rows painted while the detail read is in flight — never a guessed option list. */
const SKELETON_ROWS = 3;

/**
 * The options that apply to this series, in the order the dialog offers them: the two download
 * verbs first (they are what the user came for), then the two tracking verbs, then the exit.
 *
 * `detail === null` (read in flight, or failed) hides the two download verbs and keeps the rest:
 * `follow` only needs the series row, and `add-only`/`remove` always apply. An episode counts as
 * aired only when the api says `aired === true`, so a missing field reads as "not aired yet" and
 * never invents a backlog.
 */
export function seriesModeOptions(
  series: SeriesDTO,
  detail: SeriesDetailDTO | null,
): SeriesModeOption[] {
  const options: SeriesModeOption[] = [];
  const airingStatus = series.airingStatus ?? null;
  const releasing = airingStatus === 'RELEASING';
  const episodes = detail?.episodes ?? [];
  const hasFile = episodes.some((episode) => episode.hasFile);
  const airedMissing = episodes.some((episode) => episode.aired === true && !episode.hasFile);
  const airedAny = episodes.some((episode) => episode.aired === true);

  if (detail !== null && !hasFile && airedAny) {
    options.push({
      action: 'download-all',
      // On a show that is still airing the same click also starts the follow, so the label says
      // both halves instead of promising only the backlog.
      label: releasing ? 'Baixar tudo e acompanhar' : 'Baixar tudo',
      description: releasing
        ? 'Baixa o que já saiu e continua acompanhando os próximos episódios'
        : 'Baixa todos os episódios que já foram ao ar',
      icon: <DownloadIcon />,
      tone: 'accent',
    });
  }

  if (detail !== null && hasFile && airedMissing) {
    options.push({
      action: 'download-rest',
      label: 'Baixar restantes',
      description: 'Baixa só os episódios que ainda faltam, sem repetir os que já estão no disco',
      icon: <DownloadIcon />,
      tone: 'accent',
    });
  }

  if (releasing || airingStatus === 'NOT_YET_RELEASED') {
    options.push({
      action: 'follow',
      label: 'Acompanhar futuros',
      description: 'Baixa cada episódio novo assim que ele sair',
      icon: <EyeIcon />,
      tone: 'info',
    });
  }

  options.push({
    action: 'add-only',
    label: 'Apenas adicionar',
    description: 'Mantém na biblioteca sem baixar nem acompanhar nada',
    icon: <BookmarkPlusIcon />,
    tone: 'neutral',
  });

  options.push({
    action: 'remove',
    label: 'Remover da lista',
    description: 'Sai da biblioteca; os arquivos continuam no disco',
    icon: <TrashIcon />,
    tone: 'danger',
  });

  return options;
}

/** The tone-coloured chip the icon sits in — the colour is half of what names the action. */
export function ToneChip({
  tone,
  children,
}: {
  tone: SeriesModeTone;
  children: ReactElement;
}): ReactElement {
  const color = TONE_COLOR[tone];
  return (
    <span
      style={{
        display: 'inline-flex',
        flex: '0 0 auto',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 30,
        borderRadius: 8,
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
        color,
      }}
    >
      {children}
    </span>
  );
}

/** The two-line body of one row: the verb, then the sentence that makes it unambiguous. */
function OptionText({ label, description }: { label: string; description: string }): ReactElement {
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontWeight: 600, color: 'var(--ui-text)' }}>{label}</span>
      <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>{description}</span>
    </span>
  );
}

export function SeriesModeModal({ series, onClose, onDone }: SeriesModeModalProps): ReactElement {
  const toast = useToast();
  const seriesId = series?.id ?? null;
  const [detail, setDetail] = useState<SeriesDetailDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<SeriesModeAction | null>(null);
  // The remove action asks for a second click: deleting a tracked series is not undoable from the
  // library, and the row is one keystroke away from "Apenas adicionar".
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    setDetail(null);
    setLoadError(null);
    setConfirmRemove(false);

    if (seriesId === null) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setLoading(true);

    fetchSeriesDetail(seriesId, { signal: controller.signal }).then(
      (result) => {
        if (!active) return;
        setDetail(result);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        // A failed read hides the download verbs (they would be guesses) and keeps the rest.
        setLoadError(toApiError(reason).message);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [seriesId]);

  const run = useCallback(
    (action: SeriesModeAction): void => {
      if (seriesId === null || busy !== null) return;

      const succeed = (): void => {
        setBusy(null);
        onDone(action);
      };
      const fail = (reason: unknown): void => {
        setBusy(null);
        toast.showToast({
          title: 'Não foi possível concluir',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      };

      setBusy(action);

      switch (action) {
        case 'download-all':
        case 'download-rest':
          void downloadAllEpisodes(seriesId).then((result) => {
            toast.showToast({
              title: 'Download em lote',
              description: downloadAllSummary(result),
              tone: 'success',
            });
            succeed();
          }, fail);
          break;
        case 'follow':
          void setSeriesTracking(seriesId, { monitored: true, autoDownload: true }).then(
            succeed,
            fail,
          );
          break;
        case 'add-only':
          void setSeriesTracking(seriesId, { monitored: false, autoDownload: false }).then(
            succeed,
            fail,
          );
          break;
        case 'remove':
          void removeSeries(seriesId).then(succeed, fail);
          break;
      }
    },
    [busy, onDone, seriesId, toast],
  );

  const options = series === null ? [] : seriesModeOptions(series, detail);

  const handleRow = (action: SeriesModeAction): void => {
    if (action === 'remove') {
      setConfirmRemove(true);
      return;
    }
    run(action);
  };

  const skeleton = (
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
          skeleton
        ) : (
          <ListCard>
            {options.map((option, index) => {
              const last = index === options.length - 1;

              if (option.action === 'remove' && confirmRemove) {
                return (
                  <Fragment key="remove-confirm">
                    <ListRow
                      ariaLabel="Confirmar remoção"
                      borderBottom
                      onClick={() => run('remove')}
                    >
                      <ToneChip tone="danger">
                        <TrashIcon />
                      </ToneChip>
                      <OptionText
                        label="Confirmar remoção"
                        description="Sai da biblioteca agora; os arquivos continuam no disco"
                      />
                    </ListRow>
                    <ListRow
                      ariaLabel="Cancelar remoção"
                      borderBottom={false}
                      onClick={() => setConfirmRemove(false)}
                    >
                      <ToneChip tone="neutral">
                        <BookmarkPlusIcon />
                      </ToneChip>
                      <OptionText label="Cancelar" description="Mantém a série na biblioteca" />
                    </ListRow>
                  </Fragment>
                );
              }

              return (
                <ListRow
                  key={option.action}
                  ariaLabel={option.label}
                  borderBottom={!last}
                  onClick={() => handleRow(option.action)}
                >
                  <ToneChip tone={option.tone}>{option.icon}</ToneChip>
                  <OptionText label={option.label} description={option.description} />
                </ListRow>
              );
            })}
          </ListCard>
        )}
      </div>
    </Modal>
  );
}
