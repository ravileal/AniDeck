import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, ListCard, ListRow, Modal, Radio, Skeleton, useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import { formatBytes } from '../../api/releases';
import { downloadAllEpisodes, fetchSeriesDetail, setSeriesTracking } from '../../api/series';
import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';
import { downloadAllSummary } from '../SeriesPage';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon } from './icons';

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
 *
 * T44 moved the exit out of this list. "Remover da lista" used to be the dialog's last row, which
 * put a destructive verb behind a card control labelled "Monitorar" — the one place a user does not
 * look for it. Removal now has its own action menu on the card (`SeriesCard`) and its own dialog,
 * where the user chooses whether the files go too. What is left here is the monitoring mode, which
 * is exactly what the marker promises.
 *
 * T49 owns that removal dialog's question here (`RemoveSeriesDialog`), next to the other dialog the
 * card opens: two items — "remover só da lista" and "remover e apagar os episódios", the second
 * naming how many files and how many bytes go with it. The write still belongs to the page.
 */

export type SeriesModeAction = 'download-all' | 'download-rest' | 'follow' | 'add-only';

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

/**
 * The two answers the removal dialog offers, in the order it offers them (T49).
 *
 * `list` is the default and never touches the disk; `files` is the explicit "and take the
 * episodes", which is the only path that sends `deleteFiles=true`.
 */
export type RemovalChoice = 'list' | 'files';

/** The episodes a `deleteFiles=true` removal would actually unlink (a file row is the truth). */
export const removableFiles = (episodes: readonly EpisodeDTO[]): EpisodeDTO[] =>
  episodes.filter((episode) => episode.hasFile || (episode.file ?? null) !== null);

/**
 * `3 episódios, 1,5 GB` — the count the second option names before the user commits to it (T49).
 *
 * The number is the episodes with a file in the library (not AniList's episode total: a show with
 * 13 episodes and 4 downloaded files deletes 4), and the size is the sum of those files. Binary
 * units, like every other size in the app (`formatBytes`).
 */
export const removalDiskLabel = (episodes: readonly EpisodeDTO[]): string => {
  const files = removableFiles(episodes);
  if (files.length === 0) return 'Nenhum episódio no disco';
  const bytes = files.reduce(
    (sum, episode) => sum + (typeof episode.file?.size === 'number' ? episode.file.size : 0),
    0,
  );
  return `${files.length} ${files.length === 1 ? 'episódio' : 'episódios'}, ${formatBytes(bytes)}`;
};

/** `13 episódios saem junto com a série.` — the honest plural, even when AniList never counted. */
export const removedEpisodesSentence = (series: SeriesDTO): string => {
  const total = series.episodesTotal;
  if (total === null || !Number.isInteger(total) || total <= 0) {
    return 'Os episódios dela saem junto com a série.';
  }
  return `${total} ${total === 1 ? 'episódio sai' : 'episódios saem'} junto com a série.`;
};

/**
 * `Série removida · 3 arquivos apagados` — what the toast under the dialog says (T49).
 *
 * The route answers the number of files it actually unlinked, and the screen prints it: a removal
 * that took files off the disk must never look like the one that kept them (and `0` is a fact, not
 * a silence).
 */
export const removalToastDescription = (
  title: string,
  deleteFiles: boolean,
  deletedFiles: number,
): string => {
  if (!deleteFiles) return `${title} · arquivos mantidos`;
  if (deletedFiles === 0) return `${title} · nenhum arquivo apagado`;
  return `${title} · ${deletedFiles} ${
    deletedFiles === 1 ? 'arquivo apagado' : 'arquivos apagados'
  }`;
};

/**
 * The card menu's removal dialog (T44's flow, T49's choice).
 *
 * T44 made removal its own dialog and put `deleteFiles` behind a checkbox. That still let the
 * question read as a detail of one destructive action, so the dialog now asks the real question
 * with two items and no default that could be mistaken:
 *
 * - **Remover só da lista** — the series leaves, the files stay on disk;
 * - **Remover e apagar os episódios** — the series leaves and the files go too, with the count and
 *   the size ("3 episódios, 1,5 GB") in the option's own description.
 *
 * The dialog reads `GET /api/v1/series/:id` on open because only the episode list knows how many
 * files exist and how big they are; until that read answers, the second option is disabled with
 * "Contando os arquivos…" instead of promising a number it does not have. A read that failed keeps
 * the option disabled — deleting an unknown number of files is exactly the guess this dialog exists
 * to prevent.
 *
 * The write belongs to the page (it owns the list and the toast); the dialog only reports the
 * choice. A failed write keeps the dialog open with the api's own sentence.
 */
export function RemoveSeriesDialog({
  series,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  series: SeriesDTO | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (deleteFiles: boolean) => void;
}): ReactElement {
  const [choice, setChoice] = useState<RemovalChoice>('list');
  const [episodes, setEpisodes] = useState<EpisodeDTO[] | null>(null);
  const [countError, setCountError] = useState<string | null>(null);
  const seriesId = series?.id ?? null;

  // A new target is a new decision: neither the choice nor the previous count carries over.
  useEffect(() => {
    setChoice('list');
    setEpisodes(null);
    setCountError(null);
    if (seriesId === null) return;

    let active = true;
    const controller = new AbortController();
    fetchSeriesDetail(seriesId, { signal: controller.signal }).then(
      (detail) => {
        if (active) setEpisodes(detail.episodes);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setCountError(toApiError(reason).message);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [seriesId]);

  const files = episodes === null ? null : removableFiles(episodes);
  const canDeleteFiles = files !== null && files.length > 0;
  const diskLabel = episodes === null ? null : removalDiskLabel(episodes);

  const filesDescription = ((): string => {
    if (countError !== null) return 'Não foi possível contar os episódios agora.';
    if (diskLabel === null) return 'Contando os arquivos…';
    if (!canDeleteFiles) return 'Nenhum episódio no disco para apagar.';
    return `${diskLabel} — apaga do disco.`;
  })();

  return (
    <Modal
      open={series !== null}
      title="Remover da biblioteca"
      maxWidth={480}
      onClose={busy ? () => undefined : onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          {`Remover "${series?.titleRomaji ?? ''}" da biblioteca? `}
          {series === null ? '' : removedEpisodesSentence(series)}
        </p>

        <div
          role="radiogroup"
          aria-label="O que fazer com os arquivos"
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '8px 10px',
              border: '1px solid var(--ui-border)',
              borderRadius: 8,
              cursor: busy ? 'default' : 'pointer',
            }}
          >
            <Radio
              name="removal-choice"
              value="list"
              checked={choice === 'list'}
              disabled={busy}
              onChange={() => setChoice('list')}
            />
            <OptionText
              label="Remover só da lista"
              description="A série sai da biblioteca e os arquivos continuam no disco."
            />
          </label>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '8px 10px',
              border: '1px solid var(--ui-border)',
              borderRadius: 8,
              cursor: busy || !canDeleteFiles ? 'default' : 'pointer',
            }}
          >
            <Radio
              name="removal-choice"
              value="files"
              checked={choice === 'files'}
              disabled={busy || !canDeleteFiles}
              onChange={() => setChoice('files')}
            />
            <OptionText label="Remover e apagar os episódios" description={filesDescription} />
          </label>
        </div>

        {error === null ? null : (
          <Alert tone="danger" title="Não foi possível remover">
            {error}
          </Alert>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            loading={busy}
            loadingLabel="Removendo"
            onClick={() => onConfirm(choice === 'files')}
          >
            Remover
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function SeriesModeModal({ series, onClose, onDone }: SeriesModeModalProps): ReactElement {
  const toast = useToast();
  const seriesId = series?.id ?? null;
  const [detail, setDetail] = useState<SeriesDetailDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<SeriesModeAction | null>(null);

  useEffect(() => {
    setDetail(null);
    setLoadError(null);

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
      }
    },
    [busy, onDone, seriesId, toast],
  );

  const options = series === null ? [] : seriesModeOptions(series, detail);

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
