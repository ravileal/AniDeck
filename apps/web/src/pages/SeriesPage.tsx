import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmModal,
  DataTable,
  EmptyState,
  IconButton,
  Section,
  Skeleton,
  Switch,
  useToast,
} from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, toApiError } from '../api/client';
import { fetchEpisodeOptions, fetchReleases } from '../api/releases';
import type { EpisodeOptionsResult } from '../api/releases';
import {
  deleteEpisodeFile,
  downloadAllEpisodes,
  setEpisodeMonitored,
  titleInitials,
  titleMetaLabel,
} from '../api/series';
import type {
  DownloadAllResultDTO,
  EpisodeDTO,
  EpisodeStatus,
  SeriesDetailDTO,
  SeriesRelationDTO,
} from '../api/types';
import { useApi } from '../state/useApi';
import { EpisodeDownloadModal } from './components/EpisodeDownloadModal';
import { EpisodeOptionsModal } from './components/EpisodeOptionsModal';
import { ReleaseTable } from './components/ReleaseTable';
import { useGrabRelease } from './components/useGrabRelease';

/**
 * `/series/:id` — series detail, episode list and live release search (task T7.3).
 *
 * One tracked item is one season (T9.15): the page never offers a season selector. A series shows
 * the episodes of `series.season`; a film (`format === 'MOVIE'`) shows exactly one row and asks for
 * its release with no season/episode context, because the scorer must not treat it as a pack.
 *
 * Releases live in `ReleaseSection`, which mounts once a selection exists, so the `useApi` hook
 * never has to invent a request. The list is fetched for the first episode on mount and again when
 * the selected episode changes (`GET …/releases?season&episode`).
 */

export interface ReleaseSectionProps {
  seriesId: number;
  /** Omitted for a film: the request then carries neither `season` nor `episode` (T9.15). */
  season?: number;
  episode?: number;
  /** Section subtitle override (`Filme`); defaults to `T{season} · E{episode}`. */
  label?: string;
  /**
   * The selected episode already has an imported file (task T9.19). Passed straight to the table so
   * a grab asks for confirmation before replacing the file.
   */
  episodeHasFile?: boolean;
}

/** Releases for one selection; remounted by `key` on change, so old data never flashes. */
export function ReleaseSection({
  seriesId,
  season,
  episode,
  label,
  episodeHasFile = false,
}: ReleaseSectionProps): ReactElement {
  const { data, error, loading, reload } = useApi(
    (signal) => fetchReleases(seriesId, { season, episode }, { signal }),
    [seriesId, season, episode],
  );

  return (
    <Section
      title="Lançamentos"
      subtitle={label ?? `T${season ?? '?'} · E${episode ?? '?'}`}
      actions={
        <Button size="sm" variant="secondary" onClick={reload}>
          Atualizar
        </Button>
      }
    >
      {error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível buscar lançamentos"
          action={
            <Button size="sm" variant="secondary" onClick={reload}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : null}

      {loading && data === null ? (
        <div role="status" aria-label="Buscando lançamentos">
          <Skeleton width="100%" height={160} />
        </div>
      ) : data !== null && data.length > 0 ? (
        <ReleaseTable releases={data} episodeHasFile={episodeHasFile} />
      ) : data !== null && !loading ? (
        <EmptyState
          title="Nenhum lançamento encontrado"
          description="Os indexadores habilitados não retornaram resultados para este episódio."
        />
      ) : null}
    </Section>
  );
}

/** Status column labels (tasks T9.17, T20.1), PT-BR because they are user-facing. */
export const EPISODE_STATUS_LABELS: Record<EpisodeStatus, string> = {
  imported: 'Baixado',
  downloading: 'Baixando',
  failed: 'Falhou',
  ready: 'Pronto para baixar',
  upcoming: 'Aguardando lançamento',
  untracked: 'Não monitorado',
};

const EPISODE_STATUS_TONES: Record<
  EpisodeStatus,
  'success' | 'info' | 'warning' | 'neutral' | 'danger'
> = {
  imported: 'success',
  downloading: 'info',
  failed: 'danger',
  ready: 'warning',
  upcoming: 'neutral',
  untracked: 'neutral',
};

/**
 * `dd/MM/yyyy` (pt-BR, no time) for the AniList/persisted date. `null` and unparseable values are
 * an empty cell: a placeholder symbol in a date column reads as a date that exists.
 */
export const formatAirDate = (value: string | null): string => {
  if (value === null || value.trim() === '') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
};

/**
 * A pack replaces `Baixando` with the position of this episode inside it (`2 de 3`), which tells
 * the user where the torrent is without opening the modal (T9.17).
 */
export const episodeStatusLabel = (episode: EpisodeDTO): string => {
  const pack = episode.pack ?? null;
  if (episode.status === 'downloading' && pack !== null) {
    return `${pack.position} de ${pack.total}`;
  }
  return EPISODE_STATUS_LABELS[episode.status];
};

const episodeButtonStyle = {
  background: 'none',
  border: 0,
  padding: 0,
  font: 'inherit',
  color: 'var(--link, #4f8cff)',
  cursor: 'pointer',
  textDecoration: 'underline',
} as const;

const episodeCode = (episode: EpisodeDTO, movie: boolean): string =>
  movie ? 'Filme' : `E${String(episode.number).padStart(2, '0')}`;

/** Stable identity of an episode row across synthetic and persisted rows (T19.2). */
const rowKey = (episode: EpisodeDTO): string => `${episode.season}:${episode.number}`;

const actionGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
} as const;

interface EpisodeActionHandlers {
  onSelect: (episode: EpisodeDTO) => void;
  onDetails: (episode: EpisodeDTO) => void;
  onGrab: (episode: EpisodeDTO) => void;
  onOptions: (episode: EpisodeDTO) => void;
  /** `PATCH …/episodes/:season/:number`; never called for a synthetic row (T20.1). */
  onMonitor: (episode: EpisodeDTO, monitored: boolean) => void;
  /** Opens the confirm that owns the DELETE (T20.1). */
  onDeleteFile: (episode: EpisodeDTO) => void;
  onCancel: (episode: EpisodeDTO) => void;
  onRetry: (episode: EpisodeDTO) => void;
  busyKey: string | null;
  movie: boolean;
}

const buildEpisodeColumns = ({
  onSelect,
  onDetails,
  onGrab,
  onOptions,
  onMonitor,
  onDeleteFile,
  onCancel,
  onRetry,
  busyKey,
  movie,
}: EpisodeActionHandlers): DataTableColumn<EpisodeDTO>[] => [
  {
    key: 'number',
    header: 'Episódio',
    width: 110,
    // A real button keeps the row keyboard-reachable; the row itself is clickable through the table.
    // A film is one row: `E01` would claim an episode number it does not have (T9.15).
    render: (episode) => (
      <button type="button" style={episodeButtonStyle} onClick={() => onSelect(episode)}>
        {episodeCode(episode, movie)}
      </button>
    ),
  },
  {
    key: 'title',
    header: 'Título',
    render: (episode) => (movie ? 'Filme' : (episode.title ?? `Episódio ${episode.number}`)),
  },
  {
    key: 'airDate',
    header: 'Lançado em',
    width: 130,
    align: 'center',
    render: (episode) => formatAirDate(episode.airDate),
  },
  {
    key: 'status',
    header: 'Status',
    width: 170,
    align: 'center',
    render: (episode) => (
      <Badge variant="soft" tone={EPISODE_STATUS_TONES[episode.status]}>
        {episodeStatusLabel(episode)}
      </Badge>
    ),
  },
  {
    key: 'action',
    header: 'Ação',
    width: 220,
    align: 'center',
    render: (episode) => {
      const code = episodeCode(episode, movie);
      const busy = busyKey === rowKey(episode);
      const disabled = busyKey !== null && !busy;
      // A row that has a file or a queue row keeps its details beside the primary action (T20.1).
      const hasDetails =
        episode.hasFile || (episode.download !== null && episode.download !== undefined);
      const details = hasDetails ? (
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={`Detalhes do download de ${code}`}
          disabled={busyKey !== null}
          onClick={(event) => {
            event.stopPropagation();
            onDetails(episode);
          }}
        >
          ⋯
        </IconButton>
      ) : null;
      const grab = (
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          loadingLabel="Buscando"
          disabled={disabled}
          aria-label={`Baixar ${code}`}
          onClick={(event) => {
            event.stopPropagation();
            onGrab(episode);
          }}
        >
          Baixar
        </Button>
      );
      const options = (
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={`Mais opções de download de ${code}`}
          disabled={busyKey !== null}
          onClick={(event) => {
            event.stopPropagation();
            onOptions(episode);
          }}
        >
          ⋯
        </IconButton>
      );

      // A synthetic row has no id: its primary action is never a monitor write, so it keeps the
      // grab only (T20.1).
      if (
        episode.id === null &&
        (episode.status === 'upcoming' || episode.status === 'untracked')
      ) {
        return <div style={actionGroupStyle}>{grab}</div>;
      }

      switch (episode.status) {
        case 'imported':
          return (
            <div style={actionGroupStyle}>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                loadingLabel="Excluindo"
                disabled={disabled}
                aria-label={`Excluir ${code}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onDeleteFile(episode);
                }}
              >
                Excluir
              </Button>
              {details}
            </div>
          );
        case 'downloading':
          return (
            <div style={actionGroupStyle}>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                loadingLabel="Cancelando"
                disabled={disabled}
                aria-label={`Cancelar ${code}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onCancel(episode);
                }}
              >
                Cancelar
              </Button>
              {details}
            </div>
          );
        case 'failed':
          return (
            <div style={actionGroupStyle}>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                loadingLabel="Tentando"
                disabled={disabled}
                aria-label={`Tentar novamente ${code}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onRetry(episode);
                }}
              >
                Tentar novamente
              </Button>
              {details}
            </div>
          );
        case 'ready':
          return (
            <div style={actionGroupStyle}>
              {grab}
              {options}
              {details}
            </div>
          );
        case 'upcoming':
          return (
            <div style={actionGroupStyle}>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                loadingLabel="Atualizando"
                disabled={disabled}
                aria-label={`Não monitorar ${code}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onMonitor(episode, false);
                }}
              >
                Não monitorar
              </Button>
              {details}
            </div>
          );
        case 'untracked':
          return (
            <div style={actionGroupStyle}>
              <Button
                size="sm"
                variant="secondary"
                loading={busy}
                loadingLabel="Atualizando"
                disabled={disabled}
                aria-label={`Monitorar ${code}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onMonitor(episode, true);
                }}
              >
                Monitorar
              </Button>
              {details}
            </div>
          );
      }
    },
  },
];

const headerStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 16,
  alignItems: 'flex-start',
} as const;

const coverStyle = {
  width: 96,
  height: 136,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
} as const;

const coverFallbackStyle = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 24,
  fontWeight: 700,
} as const;

export const RELATION_LABELS: Record<string, string> = {
  SEQUEL: 'Sequência',
  PREQUEL: 'Predecessora',
};

const relationListStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  color: 'var(--muted)',
  fontSize: 13,
} as const;

/**
 * Sequel rows first, then prequels, capped at four. Only the two relation types the detail screen
 * can act on are rendered; AniList's other edges (side story, alternative, adaptation) would turn
 * the header into a second synonym dump.
 */
export const orderedRelations = (relations: SeriesRelationDTO[]): SeriesRelationDTO[] =>
  [
    ...relations.filter((relation) => relation.relationType === 'SEQUEL'),
    ...relations.filter((relation) => relation.relationType === 'PREQUEL'),
  ].slice(0, 4);

/**
 * One line the bulk-download toast shows (T9.18): what entered the queue, what was ignored and —
 * only when it happened — how many episodes had no release at all.
 */
export const downloadAllSummary = (result: DownloadAllResultDTO): string => {
  const base = `${result.queued} episódios na fila, ${result.skipped} ignorados`;
  return result.failed.length > 0 ? `${base}, ${result.failed.length} sem lançamento` : base;
};

/**
 * The one row a film renders even when AniList reported no episode count (T9.15). It has no id and
 * is read-only, exactly like a synthetic episode row: the screen only needs something to select.
 */
const movieRow = (series: SeriesDetailDTO): EpisodeDTO => ({
  id: null,
  seriesId: series.id,
  season: series.season,
  number: 1,
  title: null,
  airDate: null,
  monitored: series.monitored,
  hasFile: false,
  file: null,
  status: series.monitored ? 'ready' : 'untracked',
  download: null,
  pack: null,
  synthetic: true,
});

export function SeriesPage(): ReactElement {
  const toast = useToast();
  const navigate = useNavigate();
  const params = useParams<{ id: string }>();
  const seriesId = Number(params.id ?? '');
  const validId = Number.isInteger(seriesId) && seriesId > 0;

  const { data, error, loading, reload } = useApi<SeriesDetailDTO | null>(
    (signal) => (validId ? api.getSeries(seriesId, { signal }) : Promise.resolve(null)),
    [seriesId, validId],
  );

  const [series, setSeries] = useState<SeriesDetailDTO | null>(null);
  const [episode, setEpisode] = useState<number | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  /** The row whose download detail is open; `null` keeps the modal closed (T9.17). */
  const [downloadEpisode, setDownloadEpisode] = useState<EpisodeDTO | null>(null);
  /** The row whose approved-release options are open; `null` keeps the modal closed (T19.2). */
  const [optionsEpisode, setOptionsEpisode] = useState<EpisodeDTO | null>(null);
  /** The row whose file delete waits for the confirm; `null` keeps the modal closed (T20.1). */
  const [fileToDelete, setFileToDelete] = useState<EpisodeDTO | null>(null);
  /** `season:number` of the row with an action in flight; siblings stay disabled (T20.1). */
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const { grab } = useGrabRelease();
  const isMovie = series?.format === 'MOVIE';

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  // One tracked item is one season (T9.15). The api already returns only that season; filtering
  // here keeps the screen honest even if a stale payload carries a row of another cour.
  // A film is exactly one row, labelled `Filme`, whatever AniList reported as its episode count.
  const seasonEpisodes = useMemo<EpisodeDTO[]>(() => {
    if (series === null) return [];
    const ordered = series.episodes
      .filter((item) => item.season === series.season)
      .sort((left, right) => left.number - right.number);
    if (series.format !== 'MOVIE') return ordered;
    return [ordered[0] ?? movieRow(series)];
  }, [series]);

  /** The single season, so the count next to the list is never a sum over seasons (T9.15). */
  const listedCount = seasonEpisodes.length;

  const handleSelectEpisode = useCallback((row: EpisodeDTO): void => {
    setEpisode(row.number);
  }, []);

  const handleOpenDownload = useCallback((row: EpisodeDTO): void => {
    setDownloadEpisode(row);
  }, []);

  const handleCloseDownload = useCallback((): void => {
    setDownloadEpisode(null);
  }, []);

  const handleOpenOptions = useCallback((row: EpisodeDTO): void => {
    setOptionsEpisode(row);
  }, []);

  /**
   * The row's `Baixar` (T19.2): read the approved options (searching the indexers once when the
   * stored read has none), grab the first row of the API order, and let the hook's toast be the only
   * success message. `busyKey` stays set until the whole chain — read and grab — settles.
   */
  const handleGrabEpisode = useCallback(
    (row: EpisodeDTO): void => {
      if (series === null) return;
      const movie = series.format === 'MOVIE';
      const code = episodeCode(row, movie);
      const query = movie ? {} : { season: series.season, episode: row.number };
      setBusyKey(rowKey(row));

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
          setBusyKey(null);
        }
      })();
    },
    [grab, reload, series, toast],
  );

  /**
   * One row action against the api (T20.1): the busy flag belongs to the row, a failure raises one
   * toast with the api message and leaves the row as it was, and a success reloads the list so the
   * status the action changed is the one the screen shows.
   */
  const runRowAction = useCallback(
    (row: EpisodeDTO, title: string, action: () => Promise<unknown>): void => {
      setBusyKey(rowKey(row));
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
        .finally(() => setBusyKey(null));
    },
    [reload, toast],
  );

  const handleCancelEpisode = useCallback(
    (row: EpisodeDTO): void => {
      const queueItemId = row.download?.queueItemId;
      if (queueItemId === undefined) return;
      runRowAction(row, 'Não foi possível cancelar', () => api.cancelQueueItem(queueItemId));
    },
    [runRowAction],
  );

  const handleRetryEpisode = useCallback(
    (row: EpisodeDTO): void => {
      const queueItemId = row.download?.queueItemId;
      if (queueItemId === undefined) return;
      runRowAction(row, 'Não foi possível tentar novamente', () => api.retryQueueItem(queueItemId));
    },
    [runRowAction],
  );

  const handleMonitorEpisode = useCallback(
    (row: EpisodeDTO, monitored: boolean): void => {
      if (series === null || row.id === null) return;
      runRowAction(row, 'Não foi possível atualizar', () =>
        setEpisodeMonitored(series.id, row.season, row.number, monitored),
      );
    },
    [runRowAction, series],
  );

  const handleConfirmDeleteFile = useCallback((): void => {
    const row = fileToDelete;
    if (series === null || row === null) return;
    setFileToDelete(null);
    runRowAction(row, 'Não foi possível excluir o arquivo', () =>
      deleteEpisodeFile(series.id, row.season, row.number),
    );
  }, [fileToDelete, runRowAction, series]);

  const episodeColumns = useMemo(
    () =>
      buildEpisodeColumns({
        onSelect: handleSelectEpisode,
        onDetails: handleOpenDownload,
        onGrab: handleGrabEpisode,
        onOptions: handleOpenOptions,
        onMonitor: handleMonitorEpisode,
        onDeleteFile: setFileToDelete,
        onCancel: handleCancelEpisode,
        onRetry: handleRetryEpisode,
        busyKey,
        movie: isMovie ?? false,
      }),
    [
      handleSelectEpisode,
      handleOpenDownload,
      handleGrabEpisode,
      handleOpenOptions,
      handleMonitorEpisode,
      handleCancelEpisode,
      handleRetryEpisode,
      busyKey,
      isMovie,
    ],
  );

  // First render with a loaded series: select its first episode. Later, if the current episode is
  // not in the one season, snap to its first one.
  useEffect(() => {
    if (seasonEpisodes.length === 0) return;
    if (episode === null || !seasonEpisodes.some((item) => item.number === episode)) {
      setEpisode(seasonEpisodes[0]?.number ?? null);
    }
  }, [episode, seasonEpisodes]);

  const handleToggleMonitored = useCallback(
    (monitored: boolean): void => {
      if (series === null) return;
      const previous = series.monitored;
      setSeries({ ...series, monitored });

      void api.updateSeries(series.id, { monitored }).then(
        (updated) => {
          setSeries((current) => (current === null ? current : { ...current, ...updated }));
        },
        (reason: unknown) => {
          setSeries((current) =>
            current === null ? current : { ...current, monitored: previous },
          );
          toast.showToast({
            title: 'Não foi possível atualizar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [series, toast],
  );

  const handleToggleAutoDownload = useCallback(
    (autoDownload: boolean): void => {
      if (series === null) return;
      const previous = series.autoDownload;
      setSeries({ ...series, autoDownload });

      void api.updateSeries(series.id, { autoDownload }).then(
        (updated) => {
          setSeries((current) => (current === null ? current : { ...current, ...updated }));
        },
        (reason: unknown) => {
          setSeries((current) =>
            current === null ? current : { ...current, autoDownload: previous },
          );
          toast.showToast({
            title: 'Não foi possível atualizar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [series, toast],
  );

  const handleDownloadAll = useCallback((): void => {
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
        toast.showToast({
          title: 'Não foi possível baixar',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [downloadingAll, series, toast]);

  const handleDelete = useCallback((): void => {
    setDeleting(true);
    // `deleteFiles=false` is the contract default the spec asks for: removing the tracked series
    // must never silently unlink the user's files.
    void api.deleteSeries(seriesId, { deleteFiles: false }).then(
      () => {
        setDeleting(false);
        setDeleteOpen(false);
        toast.showToast({
          title: 'Série removida',
          description: series?.titleRomaji,
          tone: 'success',
        });
        navigate('/');
      },
      (reason: unknown) => {
        setDeleting(false);
        setDeleteOpen(false);
        toast.showToast({
          title: 'Não foi possível excluir',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [navigate, series, seriesId, toast]);

  if (!validId) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="O identificador na URL não é válido."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  if (loading && series === null && error === null) {
    return (
      <div role="status" aria-label="Carregando série" style={{ display: 'grid', gap: 12 }}>
        <Skeleton width="60%" height={28} />
        <Skeleton width="100%" height={140} />
        <Skeleton width="100%" height={240} />
      </div>
    );
  }

  if (error !== null && series === null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar a série"
        action={
          <Button variant="secondary" size="sm" onClick={reload}>
            Tentar novamente
          </Button>
        }
      >
        {error.message}
      </Alert>
    );
  }

  if (series === null) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="Ela pode ter sido removida da biblioteca."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  const synonyms = series.synonyms.filter((synonym) => synonym.trim() !== '');
  const relations = orderedRelations(series.relations);
  const seasonLabel = series.format === 'MOVIE' ? 'Filme' : `Temporada ${series.season}`;
  // "Already has a file" comes from the selected episode row, never from a lagging snapshot
  // (T9.19).
  const selectedHasFile =
    episode !== null &&
    (series.episodes.find((item) => item.season === series.season && item.number === episode)
      ?.hasFile ??
      false);

  return (
    <section className="series-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card padding="md">
        <div style={headerStyle}>
          {series.coverImage !== null ? (
            <img src={series.coverImage} alt="" style={coverStyle} />
          ) : (
            <div style={coverFallbackStyle} aria-hidden="true">
              {titleInitials(series.titleRomaji)}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 240 }}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <Link className="app-link" to="/">
                ← Voltar para a biblioteca
              </Link>
              <Link className="app-link" to={`/series/${series.id}/scoring`}>
                Regras de pontuação
              </Link>
            </div>
            <h2 style={{ margin: 0, fontSize: 24 }}>{series.titleRomaji}</h2>
            {synonyms.length > 0 ? (
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
                Também conhecido como: {synonyms.join(' · ')}
              </p>
            ) : null}
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
              {titleMetaLabel(series)}
            </p>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>{seasonLabel}</p>
            {relations.length > 0 ? (
              <ul aria-label="Sequências e predecessoras" style={relationListStyle}>
                {relations.map((relation) => {
                  const label = RELATION_LABELS[relation.relationType] ?? relation.relationType;
                  const title =
                    relation.titleRomaji.trim() !== ''
                      ? relation.titleRomaji
                      : (relation.titleEnglish ?? `AniList ${relation.anilistId}`);

                  return (
                    <li key={`${relation.relationType}:${relation.anilistId}`}>
                      <span>{label}: </span>
                      {relation.trackedSeriesId !== null ? (
                        <Link className="app-link" to={`/series/${relation.trackedSeriesId}`}>
                          {title}
                        </Link>
                      ) : (
                        <Link className="app-link" to={`/anilist/${relation.anilistId}`}>
                          {title}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>

          {/* Right-hand actions: the monitor switch and the destructive action hug their content
              instead of stretching across the header, so the label and its track read as one
              control (T9.14). `marginLeft: auto` keeps the block right-aligned when the header
              wraps under a narrow viewport. */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 10,
              marginLeft: 'auto',
            }}
          >
            <Switch
              size="sm"
              checked={series.monitored}
              onChange={handleToggleMonitored}
              label="Monitorado"
              ariaLabel={`Monitorar ${series.titleRomaji}`}
            />
            <Switch
              size="sm"
              checked={series.autoDownload}
              onChange={handleToggleAutoDownload}
              label="Download automático"
              ariaLabel="Download automático"
            />
            <Button
              variant="secondary"
              loading={downloadingAll}
              loadingLabel="Baixando"
              onClick={handleDownloadAll}
            >
              Baixar todos os episódios
            </Button>
            <Button variant="danger" onClick={() => setDeleteOpen(true)}>
              Excluir série
            </Button>
          </div>
        </div>
      </Card>

      <Section
        title="Episódios"
        subtitle={`${listedCount} ${listedCount === 1 ? 'episódio' : 'episódios'}`}
      >
        {seasonEpisodes.length === 0 ? (
          <EmptyState
            title="Nenhum episódio cadastrado"
            description={
              <>
                O AniList não informou a contagem de episódios para esta série.
                <br />
                Busque um lançamento em <strong>Lançamentos</strong> para começar a lista de
                episódios.
              </>
            }
          />
        ) : (
          <DataTable
            ariaLabel="Episódios"
            columns={episodeColumns}
            rows={seasonEpisodes}
            rowKey={(item) =>
              item.id === null ? `synthetic:${item.season}:${item.number}` : String(item.id)
            }
            onRowClick={handleSelectEpisode}
          />
        )}
      </Section>

      {episode !== null ? (
        <ReleaseSection
          key={`${series.id}:${isMovie ? 'movie' : `${series.season}:${episode}`}`}
          seriesId={series.id}
          season={isMovie ? undefined : series.season}
          episode={isMovie ? undefined : episode}
          label={isMovie ? 'Filme' : undefined}
          episodeHasFile={selectedHasFile}
        />
      ) : null}

      <EpisodeDownloadModal
        open={downloadEpisode !== null}
        seriesId={series.id}
        episode={downloadEpisode}
        label={isMovie === true ? 'Filme' : undefined}
        onClose={handleCloseDownload}
      />

      <EpisodeOptionsModal
        open={optionsEpisode !== null}
        seriesId={series.id}
        season={isMovie === true ? undefined : series.season}
        episode={optionsEpisode?.number}
        label={
          isMovie === true
            ? 'Filme'
            : optionsEpisode === null
              ? ''
              : episodeCode(optionsEpisode, false)
        }
        onClose={() => setOptionsEpisode(null)}
        onGrabbed={reload}
      />

      <ConfirmModal
        open={deleteOpen}
        danger
        title="Excluir série"
        message={`Remover "${series.titleRomaji}" da biblioteca? Os arquivos em disco serão mantidos.`}
        confirmLabel={deleting ? 'Excluindo' : 'Excluir'}
        cancelLabel="Cancelar"
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />

      <ConfirmModal
        open={fileToDelete !== null}
        danger
        title="Excluir arquivo"
        message={
          fileToDelete === null
            ? ''
            : `Remover o arquivo de ${episodeCode(
                fileToDelete,
                isMovie === true,
              )}? O episódio volta a ficar sem arquivo.`
        }
        confirmLabel="Excluir"
        cancelLabel="Cancelar"
        onCancel={() => setFileToDelete(null)}
        onConfirm={handleConfirmDeleteFile}
      />
    </section>
  );
}
