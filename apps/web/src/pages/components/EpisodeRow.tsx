import type { ReactElement } from 'react';
import { Badge, Button, IconButton } from '@ravileal/ui';
import { episodeProgressLabel, isEpisodeWatched } from '../../api/series';
import type { EpisodeDTO, EpisodeStatus } from '../../api/types';
import { CheckIcon, ClockIcon, CloseIcon, EyeIcon, TrashIcon } from './icons';
import { PlaybackButton } from './PlaybackButton';
import './episodeActions.css';

/**
 * The two row cells that carry behaviour: `Status` (what the tracker did with the episode plus the
 * time left to resume) and `Ação` (the row's verbs).
 *
 * Everything here reads the api's own facts. A file decides whether there is a player and whether a
 * timing can be resumed; `watched` is a server marker independent of the file; the stopwatch is the
 * per-episode monitor flag. The row never invents a playable episode out of a stale torrent or a
 * progress row left behind by a deleted file (T45).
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

/**
 * A pack replaces `Baixando` with the position of this episode inside it (`2 de 3`), which tells
 * the user where the torrent is without opening the modal (T9.17). The pack override runs first:
 * an aired episode inside a pack is still downloading, so it keeps its position (T26.3).
 */
export const episodeStatusLabel = (episode: EpisodeDTO, finished = false): string => {
  // T47: a file in the library that the player could not open is a *preparation* failure, not a
  // download one — the two states need different words, or the user re-downloads a file that is
  // already there. It wins over every other label: `status` is the download's own word.
  if (episode.playback?.state === 'player_unavailable') return 'Falha no preparo';
  // T71: the download exists but the player is still accepting the torrent. The row says what is
  // happening instead of "Baixando" — the bytes are not being fetched yet — and it is never an
  // error: a failure is the phase `failed`, which the api reports with its own reason.
  const downloadPhase = episode.download?.phase ?? null;
  if (downloadPhase === 'preparing') return 'Preparando o download';
  // Only a *preparation* failure is the player's: a `failed` row with no `prepareError` is the
  // download or the importer, and keeps its own word below.
  if (downloadPhase === 'failed' && (episode.download?.prepareError ?? null) !== null) {
    return 'Player não aceitou';
  }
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

/**
 * The one line that explains a preparation failure (T47): the row says *what* happened, this says
 * *why*, and both come from the api — the screen never guesses a reason for a file it cannot see.
 * `reason` may be the playback route's comma-separated note list, so every note is considered.
 */
export const playerFailureReason = (reason: string | null | undefined): string | null => {
  const notes = (reason ?? '')
    .split(',')
    .map((note) => note.trim())
    .filter((note) => note !== '');
  for (const note of notes) {
    switch (note) {
      case 'player_unreachable':
        return 'O player não respondeu; o arquivo está no disco.';
      case 'player_refused':
        return 'O player não conseguiu abrir o arquivo.';
      case 'file_missing':
        return 'O arquivo não está mais no disco.';
      default:
        break;
    }
  }
  return null;
};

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

const actionGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
} as const;

const iconGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
} as const;

const progressLineStyle = {
  display: 'block',
  marginTop: 4,
  color: 'var(--muted)',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
} as const;

export interface EpisodeStatusCellProps {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  onDetails: (episode: EpisodeDTO) => void;
}

/**
 * The status badge, plus the time left on an episode that has a file and is not watched yet (T45).
 * The progress line is invisible without a file, so deleting the file turns the row back into a
 * plain state instead of a resume-shaped promise.
 */
export function EpisodeStatusCell({
  episode,
  code,
  finished,
  onDetails,
}: EpisodeStatusCellProps): ReactElement {
  const badge = (
    <Badge variant="soft" tone={episodeStatusTone(episode, finished)}>
      {isFutureEpisode(episode, finished) ? <ClockIcon /> : null}
      {episodeStatusLabel(episode, finished)}
    </Badge>
  );
  const progressLine = episodeProgressLabel(episode);
  const hasDetails =
    episode.hasFile || (episode.download !== null && episode.download !== undefined);
  // T47: a preparation failure carries its reason, so the badge says why and not only what.
  const hint = playerFailureReason(episode.playback?.reason);

  return (
    <>
      {hasDetails ? (
        <button
          type="button"
          style={statusTriggerStyle}
          aria-label={`Detalhes do download de ${code}`}
          title={hint ?? `Detalhes do download de ${code}`}
          onClick={(event) => {
            event.stopPropagation();
            onDetails(episode);
          }}
        >
          {badge}
        </button>
      ) : (
        badge
      )}
      {progressLine !== null ? <span style={progressLineStyle}>{progressLine}</span> : null}
    </>
  );
}

export interface EpisodeActionsCellProps {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  /** Series title, so the player and the file delete name what they open/delete. */
  seriesTitle: string;
  /** Another row has an action in flight. */
  disabled: boolean;
  /** This row has an action in flight. */
  busy: boolean;
  /**
   * T64: this row's `DELETE …/file` is in flight. The row stays exactly where it is — the complaint
   * was a card that vanished and came back — the trash wears the removal's ring, and no verb here
   * answers until the api confirms the episode has no file, no progress and no player.
   */
  removing?: boolean;
  /**
   * T54/T64: the file is gone and the undo window is open. The cell keeps the mark
   * (`data-removing`/`data-undo`) and nothing else: the row is leaving, and its verbs with it.
   */
  removed?: boolean;
  /** T64: the trash is armed — the first press asked, the second one inside 3 s deletes. */
  armed?: boolean;
  /**
   * T64: the download share (`0`–`100`) of an episode the queue says is downloading, for the play
   * button's filled border. `null` keeps the plain button.
   */
  progressPercent?: number | null;
  onGrab: (episode: EpisodeDTO) => void;
  onCancel: (episode: EpisodeDTO) => void;
  onRetry: (episode: EpisodeDTO) => void;
  onDeleteFile: (episode: EpisodeDTO) => void;
  /** T64: the first press, which only arms the trash. */
  onArmDelete: (episode: EpisodeDTO) => void;
  onMonitor: (episode: EpisodeDTO, monitored: boolean) => void;
  onWatched: (episode: EpisodeDTO, watched: boolean) => void;
  /**
   * T47: asks the api to probe the player again for this episode's file. The retry of a preparation
   * failure, distinct from retrying a failed download (which re-delivers the torrent).
   */
  onRetryPrepare: (episode: EpisodeDTO) => void;
}

/**
 * The row's verbs, in a stable order: the player first (when the api says there is something to
 * play), then the state's own action, then the icon controls that belong to the episode itself —
 * watched, the per-episode stopwatch and the file delete (T45).
 *
 * The delete is an icon because it is a property of the file, not the row's primary verb; its
 * accessible name still says exactly what it does: the episode *and* the series it belongs to (T54).
 */
export function EpisodeActionsCell({
  episode,
  code,
  finished,
  seriesTitle,
  disabled,
  busy,
  removing = false,
  removed = false,
  armed = false,
  progressPercent = null,
  onGrab,
  onCancel,
  onRetry,
  onDeleteFile,
  onArmDelete,
  onMonitor,
  onWatched,
  onRetryPrepare,
}: EpisodeActionsCellProps): ReactElement {
  const watched = isEpisodeWatched(episode);
  const aired = episode.aired === true || finished;
  // T47: the file is in the library but the player could not open it — a preparation failure, never
  // "pronto". It is not something to play, and the retry probes the player again (no re-download).
  const prepareFailed = episode.playback?.state === 'player_unavailable';
  /** T64: the removal owns the row — nothing here answers until the api confirms it finished. */
  const locked = disabled || removing;

  /*
   * T54: the file was deleted and the row is on its way out for the length of the undo window. The
   * mark is the whole cell — no verbs on a row that is leaving — and it is what both the CSS
   * animation and the undo read. T68 keeps the window as `data-undo` alone: the write is over, so
   * `data-removing` must not survive into it.
   */
  if (removed) {
    return (
      <div style={actionGroupStyle} data-removing="false" data-undo="true" aria-busy="false" />
    );
  }

  /*
   * `▶ Assistir` (T36) leads the cell for a row that has something to play: an imported file or a
   * download in flight. After a file is deleted `hasFile` is false and the row offers the download
   * instead — it never asks the player about a file the server says does not exist (T45). A failed
   * preparation is not playable either (T47): the api would answer `enabled:false` anyway.
   */
  const watch =
    episode.id !== null &&
    !prepareFailed &&
    (episode.hasFile || episode.status === 'downloading') ? (
      <PlaybackButton
        kind="episode"
        id={episode.id}
        title={`${seriesTitle} ${code}`.trim()}
        code={code}
        disabled={locked}
        progressPercent={episode.status === 'downloading' ? progressPercent : null}
      />
    ) : null;

  const grab = (
    <Button
      size="sm"
      variant="secondary"
      loading={busy}
      loadingLabel="Buscando"
      disabled={locked}
      aria-label={`Baixar ${code}`}
      onClick={(event) => {
        event.stopPropagation();
        onGrab(episode);
      }}
    >
      Baixar
    </Button>
  );

  const primary = ((): ReactElement | null => {
    // T47: the file is there and the player could not open it — the action is to ask the player
    // again, never to download the same file a second time. It comes before the file branch, which
    // would otherwise leave the row with no verb at all.
    if (prepareFailed) {
      return (
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          loadingLabel="Tentando"
          disabled={disabled}
          aria-label={`Tentar novamente ${code}`}
          title={playerFailureReason(episode.playback?.reason) ?? undefined}
          onClick={(event) => {
            event.stopPropagation();
            onRetryPrepare(episode);
          }}
        >
          Tentar novamente
        </Button>
      );
    }

    /*
     * T44: a row with a file can always be deleted, whatever `status` happens to say, and that
     * decision comes first. It is now the trash icon, drawn below with the other row controls, so
     * the cell has no second delete button.
     */
    if (episode.hasFile) return null;

    // A synthetic row has no id: it cannot be monitored or marked watched, so its primary action
    // is the grab (T20.1). Same for any aired row without a file (T26.3).
    if (episode.id === null) return grab;

    switch (episode.status) {
      case 'downloading':
        /*
         * T64: the cancel is an icon in the same box as the other row controls — no word on the row,
         * the whole sentence in `aria-label`. While the cancellation runs the arc in its border is
         * the progress, exactly like the trash during a removal.
         */
        return (
          <span className="episode-verb" data-busy={busy ? 'true' : 'false'}>
            {busy ? <span className="episode-verb-ring" aria-hidden="true" /> : null}
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={`Cancelar o download de ${code}`}
              title={`Cancelar o download de ${code}`}
              disabled={locked}
              onClick={(event) => {
                event.stopPropagation();
                onCancel(episode);
              }}
            >
              <CloseIcon />
            </IconButton>
          </span>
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
      case 'imported':
        return grab;
      case 'upcoming':
      case 'untracked':
        // A future row has nothing to grab yet; the stopwatch icon is the one control it needs.
        // An aired row (or a closed series) is a download to make, exactly as before (T26.3/T27).
        return aired ? grab : null;
    }
  })();

  const watchedButton =
    episode.id === null ? null : (
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={watched ? `Desmarcar ${code} como assistido` : `Marcar ${code} como assistido`}
        title={watched ? 'Desmarcar como assistido' : 'Marcar como assistido'}
        aria-pressed={watched}
        disabled={locked}
        style={watched ? { color: 'var(--accent)' } : undefined}
        onClick={(event) => {
          event.stopPropagation();
          onWatched(episode, !watched);
        }}
      >
        {watched ? <CheckIcon /> : <EyeIcon />}
      </IconButton>
    );

  const monitorButton =
    episode.id === null ? null : (
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={episode.monitored ? `Não monitorar ${code}` : `Monitorar ${code}`}
        title={episode.monitored ? 'Monitorando este episódio' : 'Episódio não monitorado'}
        aria-pressed={episode.monitored}
        disabled={locked}
        style={episode.monitored ? undefined : { color: 'var(--muted)' }}
        onClick={(event) => {
          event.stopPropagation();
          onMonitor(episode, !episode.monitored);
        }}
      >
        <ClockIcon />
      </IconButton>
    );

  /*
   * T44/T64: the file's delete. It is a trash glyph that asks on its own face — the first click arms
   * it (`data-armed`, the danger ring around the same control, the glyph a check) and the second one
   * inside the window deletes; while the DELETE runs it is a turning arc and the row stays put.
   */
  const deleteButton = episode.hasFile ? (
    <span
      className="episode-verb"
      data-armed={armed && !removing ? 'true' : 'false'}
      data-busy={removing ? 'true' : 'false'}
    >
      {removing ? <span className="episode-verb-ring" aria-hidden="true" /> : null}
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={
          removing
            ? `Excluindo o arquivo de ${code}…`
            : armed
              ? `Confirmar a exclusão do arquivo de ${code} de ${seriesTitle}`
              : `Excluir o arquivo de ${code} de ${seriesTitle}`
        }
        title={
          armed ? 'Clique de novo para excluir' : `Excluir o arquivo de ${code} de ${seriesTitle}`
        }
        disabled={locked}
        style={{ color: 'var(--ui-red)' }}
        onClick={(event) => {
          event.stopPropagation();
          // One click arms, the next one deletes: the screen decides which of the two this is.
          if (armed) onDeleteFile(episode);
          else onArmDelete(episode);
        }}
      >
        {armed && !removing ? <CheckIcon /> : <TrashIcon />}
      </IconButton>
    </span>
  ) : null;

  return (
    <div
      style={actionGroupStyle}
      /*
       * T64/T68: the row is here, and it is not answering. `data-removing` alone is the write in
       * flight — the state the user asked for instead of a card that vanishes and returns — so the
       * row keeps its place and the stylesheet only takes the pointer away from it.
       */
      data-removing={removing ? 'true' : 'false'}
      data-undo="false"
      aria-busy={removing ? true : undefined}
    >
      {watch}
      {primary}
      <div style={iconGroupStyle}>
        {watchedButton}
        {monitorButton}
        {deleteButton}
      </div>
    </div>
  );
}
