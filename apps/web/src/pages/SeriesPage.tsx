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
import { fetchEpisodeOptions } from '../api/releases';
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
import { ClockIcon, DownloadIcon } from './components/icons';
import { PlaybackButton } from './components/PlaybackButton';
import { useGrabRelease } from './components/useGrabRelease';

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

/** Status column labels (tasks T9.17, T20.1), PT-BR because they are user-facing. */
export const EPISODE_STATUS_LABELS: Record<EpisodeStatus, string> = {
  imported: 'Baixado',
  downloading: 'Baixando',
  failed: 'Falhou',
  ready: 'Pronto para baixar',
  // `upcoming` is only the *not yet aired* half of the truth (T26.3): the label says what the row
  // is, and an aired row overrides it with a label the user can act on (T27).
  upcoming: 'Lançamento futuro',
  // Kept as the record's honest name for the status; `episodeStatusLabel` reads it through the
  // airing axis instead (`Lançado` on a closed series / `Lançamento futuro`), because a row no
  // longer says "not monitored" about an episode that already aired (T26.3, T27).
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
 * `aired` is the only thing that separates a released episode from a future one on an unmonitored
 * series (every row of one is `untracked`, aired or not). An aired row is not a fact to read, it is
 * a promise the user can act on — the download — so it says the same thing a `ready` row says, and
 * the airing axis only decides the *future* label (T27). A closed series has no future row at all,
 * so every one of its rows reads through this table too.
 */
const AIRED_STATUS_LABELS: Partial<Record<EpisodeStatus, string>> = {
  upcoming: 'Pronto para baixar',
  untracked: 'Pronto para baixar',
};

/** An aired row that is waiting for a download wears the same warning tone as `ready`. */
export const episodeStatusTone = (
  episode: EpisodeDTO,
  finished = false,
): 'success' | 'info' | 'warning' | 'neutral' | 'danger' => {
  const tone = EPISODE_STATUS_TONES[episode.status];
  // Only the two waiting statuses are neutral; an aired one is waiting for a download, not for the
  // calendar, so it takes the warning tone `ready` wears. A closed series (T27) has no future row,
  // so nothing of it waits for the calendar either.
  return (episode.aired === true || finished) && tone === 'neutral' ? 'warning' : tone;
};

/** `true` while the episode is still ahead of us: the status column shows a clock, not a promise. */
export const isFutureEpisode = (episode: EpisodeDTO, finished = false): boolean =>
  !finished &&
  episode.aired !== true &&
  (episode.status === 'upcoming' || episode.status === 'untracked');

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

/**
 * A pack replaces `Baixando` with the position of this episode inside it (`2 de 3`), which tells
 * the user where the torrent is without opening the modal (T9.17). The pack override runs first:
 * an aired episode inside a pack is still downloading, so it keeps its position (T26.3).
 */
export const episodeStatusLabel = (episode: EpisodeDTO, finished = false): string => {
  const pack = episode.pack ?? null;
  if (episode.status === 'downloading' && pack !== null) {
    return `${pack.position} de ${pack.total}`;
  }
  // An aired row — and every row of a closed series (T27), which has nothing ahead of it — is a
  // download to make, not a date to read: `Pronto para baixar`, while `Baixado`/`Baixando` keep
  // their own names.
  if (finished || episode.aired === true) {
    return AIRED_STATUS_LABELS[episode.status] ?? EPISODE_STATUS_LABELS[episode.status];
  }
  // Not aired yet: whatever the tracker did with the row, the episode is ahead of us, and neither
  // `upcoming` nor `untracked` should read as a state the user can act on today (T26.3).
  if (episode.status === 'upcoming' || episode.status === 'untracked') {
    return EPISODE_STATUS_LABELS.upcoming;
  }
  return EPISODE_STATUS_LABELS[episode.status];
};

/** The episode number: plain text since T26.3 — the picker moved to its own leading column. */
const episodeCodeStyle = {
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
} as const;

/** A badge that opens the download details keeps the badge's look and adds no layout on focus. */
const statusTriggerStyle = {
  display: 'inline-flex',
  background: 'none',
  border: 0,
  padding: 0,
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  textDecoration: 'none',
  borderRadius: 999,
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
  onDeleteFile,
  onCancel,
  onRetry,
  busyKey,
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
    render: (episode) => {
      const code = episodeCode(episode, movie);
      const badge = (
        <Badge variant="soft" tone={episodeStatusTone(episode, finished)}>
          {isFutureEpisode(episode, finished) ? <ClockIcon /> : null}
          {episodeStatusLabel(episode, finished)}
        </Badge>
      );
      // A row with a file or a queue item carries its download behind the badge (T26.3): the `⋯`
      // button is gone, so one fact has one entry point, and the badge stays a real button so the
      // row is still keyboard reachable.
      const hasDetails =
        episode.hasFile || (episode.download !== null && episode.download !== undefined);
      if (!hasDetails) return badge;
      return (
        <button
          type="button"
          style={statusTriggerStyle}
          aria-label={`Detalhes do download de ${code}`}
          title={`Detalhes do download de ${code}`}
          onClick={(event) => {
            event.stopPropagation();
            onDetails(episode);
          }}
        >
          {badge}
        </button>
      );
    },
  },
  {
    key: 'action',
    header: 'Ação',
    // Wider than the other cells because the leading `▶ Assistir` (T36) sits beside the state's own
    // action: the player is a second verb on the row, not a replacement for it.
    width: 300,
    align: 'center',
    render: (episode) => {
      const code = episodeCode(episode, movie);
      const busy = busyKey === rowKey(episode);
      const disabled = busyKey !== null && !busy;

      /*
       * `▶ Assistir` (T36) leads the cell for a row that has something to play: an imported file or
       * a download in flight. A `ready` or future row has no video, so it never asks the api, and a
       * synthetic row has no id — therefore no playback route. The button reads `enabled` itself
       * and disappears when the stack has no player, so this gate only decides who may ask.
       */
      const watch =
        episode.id !== null && (episode.hasFile || episode.status === 'downloading') ? (
          <PlaybackButton
            kind="episode"
            id={episode.id}
            title={`${seriesTitle} ${code}`.trim()}
            code={code}
            disabled={disabled}
          />
        ) : null;

      // A released episode with no file is something to download, not something to monitor: an
      // unmonitored series has every row `untracked`, aired or not, so `status` alone cannot
      // decide it (T26.3). A future row keeps its monitor toggles exactly as before.
      // A closed series (T27) has no episode left to come, so every row without a file offers the
      // download instead of a monitor toggle AniList can no longer answer.
      const aired = episode.aired === true || finished;
      const noFile =
        episode.status === 'ready' ||
        episode.status === 'untracked' ||
        episode.status === 'upcoming';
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

      const actions = ((): ReactElement => {
        /*
         * T44: a row with a file can always be deleted, whatever `status` happens to say, and this
         * decision comes first. The gate used to be `status === 'imported'`, a derived word for the
         * same fact — the api derives `imported` *from* `hasFile` — so the two only disagreed when
         * the row and its file were read a moment apart, and then the screen hid the only way to
         * delete the episode. The route answers `204` for a file that is already gone (ENOENT counts
         * as removed), so offering it on `hasFile` alone is honest and idempotent.
         */
        const deleteFile = (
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
        );
        if (episode.hasFile) return deleteFile;

        // A synthetic row has no id: its primary action is never a monitor write, so it keeps the
        // grab only (T20.1). Same for any aired row without a file (T26.3).
        if (noFile && (episode.id === null || aired)) return grab;

        switch (episode.status) {
          case 'imported':
            return deleteFile;
          case 'downloading':
            return (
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
            );
          case 'failed':
            return (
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
            );
          case 'ready':
            return grab;
          case 'upcoming':
            return (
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
            );
          case 'untracked':
            return (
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
            );
        }
      })();

      return (
        <div style={actionGroupStyle}>
          {watch}
          {actions}
        </div>
      );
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

  const { data, error, loading, reload } = useApi<SeriesDetailDTO | null>(
    (signal) => (validId ? api.getSeries(seriesId, { signal }) : Promise.resolve(null)),
    [seriesId, validId],
  );

  const [series, setSeries] = useState<SeriesDetailDTO | null>(null);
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
        onDetails: handleOpenDownload,
        onGrab: handleGrabEpisode,
        onOptions: handleOpenOptions,
        onMonitor: handleMonitorEpisode,
        onDeleteFile: setFileToDelete,
        onCancel: handleCancelEpisode,
        onRetry: handleRetryEpisode,
        busyKey,
        movie: isMovie ?? false,
        finished: isFinishedAiring(series?.airingStatus ?? null),
        seriesTitle: series?.titleRomaji ?? '',
      }),
    [
      handleOpenDownload,
      handleGrabEpisode,
      handleOpenOptions,
      handleMonitorEpisode,
      handleCancelEpisode,
      handleRetryEpisode,
      busyKey,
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

      <ConfirmModal
        open={deleteOpen}
        danger
        title="Excluir série"
        message={`Remover "${series.titleRomaji}" da biblioteca? ${listedCount} ${
          listedCount === 1 ? 'episódio sai' : 'episódios saem'
        } junto com a série; os arquivos em disco serão mantidos.`}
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
