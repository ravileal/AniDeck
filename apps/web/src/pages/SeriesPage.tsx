import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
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
import { getPlayback } from '../api/playback';
import { fetchEpisodeOptions } from '../api/releases';
import type { EpisodeOptionsResult } from '../api/releases';
import {
  awaitEpisodeAction,
  confirmEpisodeRemoval,
  deleteEpisodeFile,
  downloadAllEpisodes,
  downloadPercentFor,
  // The undo of a file delete downloads the episode again (T54); the local state below is the
  // download-details modal's row, hence the explicit name.
  downloadEpisode as downloadEpisodeAgain,
  episodeFailureNotice,
  patchEpisodeWatched,
  seriesWatchProgress,
  setEpisodeMonitored,
  titleInitials,
  titleMetaLabel,
} from '../api/series';
import type {
  DownloadAllResultDTO,
  EpisodeDTO,
  SeriesDetailDTO,
  SeriesRelationDTO,
} from '../api/types';
import { DELETE_ARM_MS, REMOVAL_MS, UndoToast, useUndoWindow } from '../components/undo';
import { useApi } from '../state/useApi';
import { EpisodeDownloadModal } from './components/EpisodeDownloadModal';
import {
  EpisodeActionsCell,
  EpisodeStatusCell,
  playerFailureReason,
} from './components/EpisodeRow';
import { EpisodeOptionsModal } from './components/EpisodeOptionsModal';
import { DownloadIcon, TrashIcon } from './components/icons';
import { useGrabRelease } from './components/useGrabRelease';
import { useQueueStream } from './useQueueStream';

/**
 * `/series/:id` — series detail and episode list (task T7.3).
 *
 * One tracked item is one season (T9.15): the page never offers a season selector. A series shows
 * the episodes of `series.season`; a film (`format === 'MOVIE'`) shows exactly one row and asks for
 * its release with no season/episode context, because the scorer must not treat it as a pack.
 *
 * Each row owns its picker (T22.1, T26.3): the leading download glyph opens the approved-release
 * modal, which is the only thing on the page that reads `GET …/releases`, so the screen fetches no
 * release on mount. The status badge is the row's entry to the download details.
 *
 * A row with something to play (an imported file, or a download still in flight) also carries
 * `▶ Assistir` (T36), which opens the stack's live player for that episode. The button asks the api
 * whether the player is configured before it draws itself, so the screen is identical on a stack
 * without a player.
 */

/** AniList airing status as the header badge prints it; `null` (unknown) draws no badge (T26.3). */
export const AIRING_STATUS_LABELS: Record<string, string> = {
  RELEASING: 'Em exibição',
  FINISHED: 'Finalizado',
  HIATUS: 'Em hiato',
  CANCELLED: 'Cancelado',
  NOT_YET_RELEASED: 'Ainda não lançado',
};

const AIRING_STATUS_TONES: Record<string, 'success' | 'neutral' | 'warning' | 'danger' | 'info'> = {
  RELEASING: 'success',
  FINISHED: 'neutral',
  HIATUS: 'warning',
  CANCELLED: 'danger',
  NOT_YET_RELEASED: 'info',
};

/**
 * A finished or cancelled show has nothing left to monitor (T26.3). `null` is "unknown", not
 * "finished": a row stored before the column existed keeps its switch.
 */
export const isFinishedAiring = (airingStatus: string | null): boolean =>
  airingStatus === 'FINISHED' || airingStatus === 'CANCELLED';

/**
 * `dd/MM HH:mm` in UTC — every timestamp the api sends is ISO-8601 UTC, and the episode table's
 * `Lançamento` column already reads the same clock. Built from parts because pt-BR inserts a comma
 * between the date and the time and this line has no room for it.
 */
export const formatNextEpisodeAt = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).formatToParts(date);
  const part = (type: string): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('day')}/${part('month')} ${part('hour')}:${part('minute')}`;
};

/**
 * `Próximo: E03 em 12/11 21:00` for a releasing show the api scheduled (T26.3); `null` for every
 * other status and for a schedule the api does not know — an arrow without a date is a lie.
 */
export const nextEpisodeLabel = (series: SeriesDetailDTO): string | null => {
  if (series.airingStatus !== 'RELEASING') return null;
  if (series.nextEpisodeNumber === null || series.nextEpisodeAt === null) return null;
  const when = formatNextEpisodeAt(series.nextEpisodeAt);
  if (when === '') return null;
  return `Próximo: E${String(series.nextEpisodeNumber).padStart(2, '0')} em ${when}`;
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

/** The episode number: plain text since T26.3 — the picker moved to its own leading column. */
const episodeCodeStyle = {
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
} as const;

/**
 * `← Voltar…` carries a glyph: inline-flex centres the arrow on the label's box instead of letting
 * its baseline sit below it (T26.3).
 */
const glyphLinkStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
} as const;

/** The scoring link wears the kit's secondary small button; an anchor keeps it a real link. */
const secondaryLinkStyle = {
  textDecoration: 'none',
} as const;

/** The series' removal control and the one data fact next to it (T54). */
const removeGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
} as const;

const removeHintStyle = {
  color: 'var(--muted)',
  fontSize: 12,
  whiteSpace: 'nowrap',
} as const;

const episodeCode = (episode: EpisodeDTO, movie: boolean): string =>
  movie ? 'Filme' : `E${String(episode.number).padStart(2, '0')}`;

/** Stable identity of an episode row across synthetic and persisted rows (T19.2). */
const rowKey = (episode: EpisodeDTO): string => `${episode.season}:${episode.number}`;

interface EpisodeActionHandlers {
  onDetails: (episode: EpisodeDTO) => void;
  onGrab: (episode: EpisodeDTO) => void;
  onOptions: (episode: EpisodeDTO) => void;
  /** `PATCH …/episodes/:season/:number`; never called for a synthetic row (T20.1). */
  onMonitor: (episode: EpisodeDTO, monitored: boolean) => void;
  /** The user's own watched marker, also for an episode with no file (T45). */
  onWatched: (episode: EpisodeDTO, watched: boolean) => void;
  /**
   * Deletes the episode's file (T44, two clicks since T64): called only for a trash that is already
   * armed, so the `DELETE` is the second click and never the first.
   */
  onDeleteFile: (episode: EpisodeDTO) => void;
  /** T64: the first click on the trash — it arms the control and writes nothing. */
  onArmDelete: (episode: EpisodeDTO) => void;
  onCancel: (episode: EpisodeDTO) => void;
  onRetry: (episode: EpisodeDTO) => void;
  /**
   * T47: asks the api to probe the player again for this episode's file. The retry of a preparation
   * failure, distinct from retrying a failed download (which re-delivers the torrent).
   */
  onRetryPrepare: (episode: EpisodeDTO) => void;
  busyKey: string | null;
  /** `season:number` of the row whose file is being deleted right now (T64). */
  removingKey: string | null;
  /** `season:number` of the row that is leaving, while its undo window is open (T54/T64). */
  removedKey: string | null;
  /** `season:number` of the row whose trash is armed and waiting for the second click (T64). */
  armedKey: string | null;
  /** Download share per `season:number`, for the play button's filled border (T64). */
  progressFor: ReadonlyMap<string, number>;
  movie: boolean;
  /** The series already ended: no row of it is ahead of the user (T27). */
  finished: boolean;
  /** Series title, so `▶ Assistir` names the episode the player will open (T36). */
  seriesTitle: string;
}

const buildEpisodeColumns = ({
  onDetails,
  onGrab,
  onOptions,
  onMonitor,
  onWatched,
  onDeleteFile,
  onArmDelete,
  onCancel,
  onRetry,
  onRetryPrepare,
  busyKey,
  removingKey,
  removedKey,
  armedKey,
  progressFor,
  movie,
  finished,
  seriesTitle,
}: EpisodeActionHandlers): DataTableColumn<EpisodeDTO>[] => [
  {
    key: 'options',
    // A leading icon column, not a repeated `Episódio` header: the glyph is the row's entry to the
    // approved-release picker in every state (T26.3), while the trailing `Ação` column keeps the
    // state-dependent buttons. An imported or failed row may still choose another release.
    header: '',
    label: 'Opções',
    width: 44,
    align: 'center',
    render: (episode) => {
      const code = episodeCode(episode, movie);
      return (
        <IconButton
          size="sm"
          variant="ghost"
          aria-label={`Opções de download de ${code}`}
          title={`Opções de download de ${code}`}
          disabled={busyKey !== null && busyKey !== rowKey(episode)}
          onClick={(event) => {
            event.stopPropagation();
            onOptions(episode);
          }}
        >
          <DownloadIcon />
        </IconButton>
      );
    },
  },
  {
    key: 'number',
    header: 'Episódio',
    width: 90,
    // The api never fills `title`, so the old `Título` column printed `Episódio N` beside `E0N`:
    // two columns of the same number. The number is plain emphasised text now (T26.3). A film is
    // one row: `E01` would claim an episode number it does not have (T9.15).
    render: (episode) => <span style={episodeCodeStyle}>{episodeCode(episode, movie)}</span>,
  },
  {
    key: 'airDate',
    // `Lançamento` covers both halves of the column: a premiere that already happened and one the
    // tracker projected for an episode that has not aired yet (T23.2).
    header: 'Lançamento',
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
      <EpisodeStatusCell
        episode={episode}
        code={episodeCode(episode, movie)}
        finished={finished}
        onDetails={onDetails}
      />
    ),
  },
  {
    key: 'action',
    header: 'Ação',
    // Wider than the other cells because the player, the state's action and the row's icon controls
    // share it: the watched marker, the per-episode stopwatch and the file delete (T45).
    width: 360,
    align: 'center',
    render: (episode) => (
      <EpisodeActionsCell
        episode={episode}
        code={episodeCode(episode, movie)}
        finished={finished}
        seriesTitle={seriesTitle}
        busy={busyKey === rowKey(episode)}
        removing={removingKey === rowKey(episode)}
        removed={removedKey === rowKey(episode)}
        armed={armedKey === rowKey(episode)}
        progressPercent={progressFor.get(rowKey(episode)) ?? null}
        disabled={busyKey !== null && busyKey !== rowKey(episode)}
        onGrab={onGrab}
        onCancel={onCancel}
        onRetry={onRetry}
        onDeleteFile={onDeleteFile}
        onArmDelete={onArmDelete}
        onMonitor={onMonitor}
        onWatched={onWatched}
        onRetryPrepare={onRetryPrepare}
      />
    ),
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

/**
 * The synopsis (T41): full text, nothing clipped and no word cut in half. `overflowWrap` only
 * breaks a token that cannot fit the column (a URL), never a normal word mid-way, and there is no
 * `line-clamp` — the reader scrolls the page instead of losing the end of the plot.
 */
const synopsisStyle = {
  margin: 0,
  color: 'var(--text, inherit)',
  fontSize: 14,
  lineHeight: 1.55,
  maxWidth: '72ch',
  whiteSpace: 'pre-line',
  overflowWrap: 'break-word',
} as const;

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
  // A film is one released item: there is no "future" side to tell apart, so it counts as aired.
  aired: true,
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

  const { data, error, loading, reload, refresh } = useApi<SeriesDetailDTO | null>(
    (signal) => (validId ? api.getSeries(seriesId, { signal }) : Promise.resolve(null)),
    [seriesId, validId],
  );

  const [series, setSeries] = useState<SeriesDetailDTO | null>(null);
  /** The series removal is in flight: the header card fades and no second press is sent (T54). */
  const [deleting, setDeleting] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  /** The row whose download detail is open; `null` keeps the modal closed (T9.17). */
  const [downloadEpisode, setDownloadEpisode] = useState<EpisodeDTO | null>(null);
  /** The row whose approved-release options are open; `null` keeps the modal closed (T19.2). */
  const [optionsEpisode, setOptionsEpisode] = useState<EpisodeDTO | null>(null);
  /** `season:number` of the row with an action in flight; siblings stay disabled (T20.1). */
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /**
   * `season:number` of the row whose file is being deleted right now (T64).
   *
   * The row stays on screen while this is set — the complaint was a card that vanished and came back
   * — and the cell locks every verb it has until the api confirms the removal.
   */
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  /** `season:number` of the row whose trash is armed: the first click asked, the second deletes. */
  const [armedKey, setArmedKey] = useState<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);
  const { grab } = useGrabRelease();
  const isMovie = series?.format === 'MOVIE';

  /**
   * The row whose file just left, kept for the undo: `Desfazer` downloads the episode again, so it
   * needs the season, the number and the title the toast only carries as a sentence (T54).
   */
  const removedRow = useRef<EpisodeDTO | null>(null);

  /**
   * The shared undo window (T54), the same one the television uses.
   *
   * The file is already gone when this opens — the `DELETE` ran on the press — so the toast only
   * ever says what it can honestly restore: the bytes are not coming back from the disk, and undoing
   * means downloading the episode again, which is exactly what the button does.
   */
  const undo = useUndoWindow({
    onUndo: async (notice): Promise<void> => {
      const row =
        removedRow.current !== null && rowKey(removedRow.current) === notice.key
          ? removedRow.current
          : null;
      if (row === null || series === null)
        throw new Error('este episódio não está mais na temporada');
      const outcome = await downloadEpisodeAgain(series.id, row.season, row.number);
      if (!outcome.ok) throw new Error(outcome.error.message);
      removedRow.current = null;
      reload();
      toast.showToast({ title: 'Baixando de novo', description: notice.label, tone: 'success' });
    },
    onExpire: (notice): void => {
      if (removedRow.current !== null && rowKey(removedRow.current) === notice.key) {
        removedRow.current = null;
      }
      // No undo: the api is asked again, and the row comes back as "pronto para baixar".
      reload();
    },
  });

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

  /*
   * T64: the download share of every in-flight row, from the queue stream the api already serves.
   * The number is only ever painted for a row the api says is `downloading`, and a sample that is not
   * there yet leaves the button plain — a border filled to a guessed percentage is worse than none.
   */
  const stream = useQueueStream();
  const progressFor = useMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>();
    if (series === null || stream.items === null) return map;
    for (const episode of seasonEpisodes) {
      if (episode.status !== 'downloading') continue;
      const percent = downloadPercentFor(stream.items, stream.torrents, {
        seriesId: series.id,
        season: series.season,
        number: episode.number,
      });
      if (percent !== null) map.set(rowKey(episode), percent);
    }
    return map;
  }, [seasonEpisodes, series, stream.items, stream.torrents]);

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

  /**
   * T47: the retry of a preparation failure. The file is already in the library, so there is
   * nothing to download again — the api probes the player for that exact file, and the reload below
   * is what turns the row back into `Baixado` once the player answers. A player that still refuses
   * keeps the row where it is and the toast names the reason.
   */
  const handleRetryPrepare = useCallback(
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

  const handleMonitorEpisode = useCallback(
    (row: EpisodeDTO, monitored: boolean): void => {
      if (series === null || row.id === null) return;
      runRowAction(row, 'Não foi possível atualizar', () =>
        setEpisodeMonitored(series.id, row.season, row.number, monitored),
      );
    },
    [runRowAction, series],
  );

  const handleWatchedEpisode = useCallback(
    (row: EpisodeDTO, watched: boolean): void => {
      if (series === null || row.id === null) return;
      runRowAction(row, 'Não foi possível atualizar', () =>
        patchEpisodeWatched(series.id, row.season, row.number, watched),
      );
    },
    [runRowAction, series],
  );

  /** Drops the armed window: on the timeout, on a click elsewhere, and on unmount (T64). */
  const disarmDelete = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedKey(null);
  }, []);

  useEffect(() => () => disarmDelete(), [disarmDelete]);

  /*
   * T64: a click anywhere else is the answer "not this one" — the armed trash goes back to plain on
   * the first press outside it. Capture phase, so it runs before the click that would arm another
   * row; a press *on* the armed control is the exception (that one is the decision).
   */
  useEffect(() => {
    if (armedKey === null) return;
    const onPointerDown = (event: Event): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('.episode-verb[data-armed="true"]') !== null
      ) {
        return;
      }
      disarmDelete();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [armedKey, disarmDelete]);

  /**
   * The first click on a trash (T64): nothing is written, the control itself becomes the question.
   *
   * Nothing else needs to know which row is armed — the cell draws it from `armedKey` — and one timer
   * puts the plain trash back. A click on another row's trash re-arms there, which is the desktop's
   * version of "an OK somewhere else disarms".
   */
  const handleArmDelete = useCallback(
    (row: EpisodeDTO): void => {
      disarmDelete();
      setArmedKey(rowKey(row));
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedKey((current) => (current === rowKey(row) ? null : current));
      }, DELETE_ARM_MS);
    },
    [disarmDelete],
  );

  /**
   * `Excluir` on a row (T44, two clicks since T64).
   *
   * The first click only **arms** the trash — {@link handleArmDelete} — and the screen remembers
   * which row it is, so the question lives on the control and never outlives 3 s or a click
   * somewhere else. The second click sends the `DELETE` and then asks the api whether the removal
   * really finished (`confirmEpisodeRemoval`: file, progress and player session).
   *
   * T67: the proof is not enough to let the row answer again. The verbs are drawn from the season
   * read, so the row keeps its ring until that read has landed with the episode coherently
   * actionable (`awaitEpisodeAction`) — ending the state on the `204` or on the proof left a window
   * where the row looked ready and every button answered nothing. Only then does the undo window
   * open and the row leave; a removal the api does not confirm, or a read that never lands, keeps the
   * row where it is with the reason in the toast.
   */
  const handleDeleteFileNow = useCallback(
    (row: EpisodeDTO): void => {
      if (series === null || removingKey !== null) return;
      const key = rowKey(row);
      disarmDelete();
      const movie = series.format === 'MOVIE';
      const code = episodeCode(row, movie);
      const episodeTitle = (row.title ?? '').trim();
      // A second removal inside the open window: the earlier row must not come back as "downloaded"
      // when its mark is replaced, so the api is asked again first (T54).
      if (undo.notice !== null) void reload();
      setBusyKey(key);
      setRemovingKey(key);
      removedRow.current = row;

      void (async (): Promise<void> => {
        try {
          await deleteEpisodeFile(series.id, row.season, row.number);
          const proof = await confirmEpisodeRemoval({
            seriesId: series.id,
            season: row.season,
            number: row.number,
            episodeId: row.id,
          });
          if (!proof.removed) {
            setRemovingKey(null);
            setBusyKey(null);
            removedRow.current = null;
            toast.showToast({
              title: 'A remoção não terminou',
              description:
                proof.reason === 'file_still_there'
                  ? 'O servidor ainda reporta o arquivo deste episódio; nada foi alterado na tela.'
                  : proof.reason === 'progress_still_there'
                    ? 'O progresso deste episódio ainda está gravado no servidor.'
                    : proof.reason === 'player_still_plays'
                      ? 'O player ainda consegue abrir este episódio.'
                      : 'O servidor não respondeu para confirmar a remoção.',
              tone: 'danger',
            });
            return;
          }

          // T67: the ring lasts until the read that feeds the row answers for the episode.
          const settlement = await awaitEpisodeAction(refresh, {
            season: row.season,
            number: row.number,
            // The row's own verbs come from the season read, so a file that is still reported is not
            // playable here, whatever the player cached before the delete.
            playbackFor: () => null,
          });

          if (settlement.action === null) {
            setRemovingKey(null);
            setBusyKey(null);
            removedRow.current = null;
            toast.showToast({
              title: 'A remoção não terminou',
              description:
                settlement.reason === 'file_still_there'
                  ? 'O servidor ainda reporta o arquivo deste episódio; nada foi alterado na tela.'
                  : 'O servidor não respondeu para confirmar a remoção.',
              tone: 'danger',
            });
            return;
          }

          // The read is already in hand: painting it in this same commit is what keeps the row from
          // appearing actionable one render before its data does.
          if (settlement.detail !== null) setSeries(settlement.detail);
          setRemovingKey(null);
          setBusyKey(null);
          undo.open({
            key,
            label: `${code} · ${episodeTitle === '' ? series.titleRomaji : episodeTitle}`,
            detail: 'o arquivo não volta do disco; desfazer baixa o episódio de novo',
          });
        } catch (reason: unknown) {
          setRemovingKey(null);
          setBusyKey(null);
          removedRow.current = null;
          toast.showToast({
            title: 'Não foi possível excluir o arquivo',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        }
      })();
    },
    [disarmDelete, refresh, reload, removingKey, series, toast, undo],
  );

  const episodeColumns = useMemo(
    () =>
      buildEpisodeColumns({
        onDetails: handleOpenDownload,
        onGrab: handleGrabEpisode,
        onOptions: handleOpenOptions,
        onMonitor: handleMonitorEpisode,
        onWatched: handleWatchedEpisode,
        onDeleteFile: handleDeleteFileNow,
        onArmDelete: handleArmDelete,
        onCancel: handleCancelEpisode,
        onRetry: handleRetryEpisode,
        onRetryPrepare: handleRetryPrepare,
        busyKey,
        removingKey,
        removedKey: undo.notice?.key ?? null,
        armedKey,
        progressFor,
        movie: isMovie ?? false,
        finished: isFinishedAiring(series?.airingStatus ?? null),
        seriesTitle: series?.titleRomaji ?? '',
      }),
    [
      handleOpenDownload,
      handleGrabEpisode,
      handleOpenOptions,
      handleMonitorEpisode,
      handleWatchedEpisode,
      handleDeleteFileNow,
      handleArmDelete,
      handleCancelEpisode,
      handleRetryEpisode,
      handleRetryPrepare,
      busyKey,
      removingKey,
      armedKey,
      progressFor,
      undo.notice,
      isMovie,
      series?.airingStatus,
      series?.titleRomaji,
    ],
  );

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

  /**
   * `Excluir série` (T54): one press removes the tracked series, and the header card leaves while the
   * write is in flight.
   *
   * `deleteFiles=false` is spelled out — removing the tracked series must never silently unlink the
   * user's files — and it is stated on the screen next to the control instead of being asked in a
   * dialog. The route that no longer exists cannot be re-read, so the navigation waits for the
   * animation and then goes to the library.
   */
  const handleDelete = useCallback((): void => {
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
  // PT-BR first, original as the fallback: a row the translator never reached still prints its
  // AniList synopsis instead of an empty block (T41).
  const synopsis =
    (series.descriptionPt ?? '').trim() !== ''
      ? (series.descriptionPt ?? '')
      : (series.description ?? '');
  const relations = orderedRelations(series.relations);
  const seasonLabel = series.format === 'MOVIE' ? 'Filme' : `Temporada ${series.season}`;
  // One badge for the airing status, next to the title: printing it again beside `Temporada N`
  // would say the same fact twice in the same card (T26.3). `null` is "unknown", so nothing renders.
  const airingLabel =
    series.airingStatus === null ? null : (AIRING_STATUS_LABELS[series.airingStatus] ?? null);
  const airingTone =
    series.airingStatus === null
      ? 'neutral'
      : (AIRING_STATUS_TONES[series.airingStatus] ?? 'neutral');
  const nextEpisode = nextEpisodeLabel(series);
  const finished = isFinishedAiring(series.airingStatus);
  // T45: a season with no watched episode prints no progress at all — the label only exists when
  // there is something to report.
  const watchedProgress = seriesWatchProgress(seasonEpisodes);

  return (
    <section className="series-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* The card leaves while the write is in flight (T54): one press, one animation, no dialog. */}
      <div className="series-card-wrap" data-removing={deleting ? 'true' : 'false'}>
        <Card padding="md" className="series-card">
          <div style={headerStyle}>
            {series.coverImage !== null ? (
              <img src={series.coverImage} alt="" style={coverStyle} />
            ) : (
              <div style={coverFallbackStyle} aria-hidden="true">
                {titleInitials(series.titleRomaji)}
              </div>
            )}

            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 240 }}
            >
              {/* The left row keeps only the back link (T26.3): the scoring rules moved to the
                right-hand action column, where the screen's commands live. */}
              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                <Link className="app-link" to="/" style={glyphLinkStyle}>
                  ← Voltar para a biblioteca
                </Link>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: 24 }}>{series.titleRomaji}</h2>
                {airingLabel !== null ? (
                  <Badge variant="soft" tone={airingTone}>
                    {airingLabel}
                  </Badge>
                ) : null}
              </div>
              {synonyms.length > 0 ? (
                <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
                  Também conhecido como: {synonyms.join(' · ')}
                </p>
              ) : null}
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
                {titleMetaLabel(series)}
              </p>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
                {seasonLabel}
                {nextEpisode !== null ? ` · ${nextEpisode}` : ''}
              </p>
              {synopsis.trim() !== '' ? (
                <p data-testid="series-synopsis" style={synopsisStyle}>
                  {synopsis}
                </p>
              ) : null}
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
              {/* The scoring rules sit above `Baixar todos` and are styled as the secondary small
                button they read as; the anchor keeps the route machine-readable (T26.3). */}
              <Link
                className="ui-button ui-button--secondary ui-button--sm"
                style={secondaryLinkStyle}
                to={`/series/${series.id}/scoring`}
              >
                Regras de pontuação
              </Link>
              {/* A finished or cancelled show has no future episodes to monitor, so the switch is
                not drawn at all; the header carries the badge instead (T26.3). `Download
                automático` stays: it is about releases, not about airing. */}
              {finished ? null : (
                <Switch
                  size="sm"
                  checked={series.monitored}
                  onChange={handleToggleMonitored}
                  label="Monitorado"
                  ariaLabel={`Monitorar ${series.titleRomaji}`}
                />
              )}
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
              {/*
              T54: an icon, not a sentence, and no confirmation block behind it. The data decision is
              written under the control — the files stay on the disk — instead of being asked in a
              dialog, which is the one fact the old red modal existed to state.
            */}
              <div style={removeGroupStyle}>
                <IconButton
                  variant="ghost"
                  aria-label={`Excluir ${series.titleRomaji} da biblioteca`}
                  title={`Excluir ${series.titleRomaji} da biblioteca — os arquivos ficam no disco`}
                  disabled={deleting}
                  data-remove-series
                  onClick={handleDelete}
                >
                  <TrashIcon />
                </IconButton>
                <span style={removeHintStyle} data-delete-hint>
                  os arquivos ficam no disco
                </span>
              </div>
            </div>
          </div>
        </Card>
      </div>

      <Section
        title="Episódios"
        subtitle={`${listedCount} ${listedCount === 1 ? 'episódio' : 'episódios'}${
          watchedProgress === null ? '' : ` · ${watchedProgress.label}`
        }`}
      >
        {seasonEpisodes.length === 0 ? (
          <EmptyState
            title="Nenhum episódio cadastrado"
            description="O AniList não informou a contagem de episódios para esta série."
          />
        ) : (
          <DataTable
            ariaLabel="Episódios"
            columns={episodeColumns}
            rows={seasonEpisodes}
            rowKey={(item) =>
              item.id === null ? `synthetic:${item.season}:${item.number}` : String(item.id)
            }
          />
        )}
      </Section>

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

      {/* The second chance (T54): the same toast, the same 5 s window, as the sofa. */}
      <UndoToast notice={undo.notice} phase={undo.phase} error={undo.error} onUndo={undo.undo} />
    </section>
  );
}
