import type { ReactElement } from 'react';
import { Button, IconButton } from '@ravileal/ui';
import type { EpisodeDTO } from '../../api/types';
import { CheckIcon, ClockIcon, CloseIcon, EyeIcon, TrashIcon } from '../components/icons';
import { PlaybackButton } from '../components/PlaybackButton';
import '../components/episodeActions.css';
import { deriveEpisodeActionsState } from './episodeActions';
import type { EpisodeActionsState, EpisodePrimaryVerb } from './episodeActions';

/**
 * The row's `Ação` cell: the player first (when the api says there is something to play), then the
 * one verb the row's state owns, then the icons that belong to the episode itself — watched, the
 * per-episode stopwatch and the file delete (T45).
 *
 * The verb comes from `EPISODE_PRIMARY` in `episodeActions.ts`; this file only knows how to draw
 * each verb. The delete is an icon because it is a property of the file, not the row's primary
 * action, and its accessible name still says what it deletes: the episode *and* the series (T54).
 */

export interface EpisodeActionsHandlers {
  onGrab: (episode: EpisodeDTO) => void;
  onCancel: (episode: EpisodeDTO) => void;
  onRetry: (episode: EpisodeDTO) => void;
  onDeleteFile: (episode: EpisodeDTO) => void;
  /** T64: the first press, which only arms the trash. */
  onArmDelete: (episode: EpisodeDTO) => void;
  onMonitor: (episode: EpisodeDTO, monitored: boolean) => void;
  onWatched: (episode: EpisodeDTO, watched: boolean) => void;
  /** T47: asks the api to probe the player again for this episode's file. */
  onRetryPrepare: (episode: EpisodeDTO) => void;
}

export interface EpisodeActionsCellProps extends EpisodeActionsHandlers {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  /** Series title, so the player and the file delete name what they open/delete. */
  seriesTitle: string;
  /** Another row has an action in flight. */
  disabled: boolean;
  /** This row has an action in flight. */
  busy: boolean;
  /** T64: this row's `DELETE …/file` is in flight. */
  removing?: boolean;
  /** T54/T64: the file is gone and the undo window is open. */
  removed?: boolean;
  /** T64: the trash is armed — the first press asked, the second one inside 3 s deletes. */
  armed?: boolean;
  /** T64: the download share of a downloading row, for the play button's filled border. */
  progressPercent?: number | null;
}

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

interface CellContext {
  state: EpisodeActionsState;
  handlers: EpisodeActionsHandlers;
}

/** `Baixar` — the one action that leaves a waiting state (T20.1). */
function grabButton({ state, handlers }: CellContext): ReactElement {
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={state.busy}
      loadingLabel="Buscando"
      disabled={state.locked}
      aria-label={`Baixar ${state.code}`}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onGrab(state.episode);
      }}
    >
      Baixar
    </Button>
  );
}

/**
 * T47: the file is there and the player could not open it — the action is to ask the player again,
 * never to download the same file a second time.
 */
function retryPrepareButton({ state, handlers }: CellContext): ReactElement {
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={state.busy}
      loadingLabel="Tentando"
      disabled={state.disabled}
      aria-label={`Tentar novamente ${state.code}`}
      title={state.hint ?? undefined}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onRetryPrepare(state.episode);
      }}
    >
      Tentar novamente
    </Button>
  );
}

/**
 * T64: the cancel is an icon in the same box as the other row controls — no word on the row, the
 * whole sentence in `aria-label`. While the cancellation runs the arc in its border is the
 * progress, exactly like the trash during a removal.
 */
function cancelButton({ state, handlers }: CellContext): ReactElement {
  return (
    <span className="episode-verb" data-busy={state.busy ? 'true' : 'false'}>
      {state.busy ? <span className="episode-verb-ring" aria-hidden="true" /> : null}
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={`Cancelar o download de ${state.code}`}
        title={`Cancelar o download de ${state.code}`}
        disabled={state.locked}
        onClick={(event) => {
          event.stopPropagation();
          handlers.onCancel(state.episode);
        }}
      >
        <CloseIcon />
      </IconButton>
    </span>
  );
}

/** A download that gave up offers the same attempt again. */
function retryButton({ state, handlers }: CellContext): ReactElement {
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={state.busy}
      loadingLabel="Tentando"
      disabled={state.disabled}
      aria-label={`Tentar novamente ${state.code}`}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onRetry(state.episode);
      }}
    >
      Tentar novamente
    </Button>
  );
}

/** The one verb each kind owns; `none` draws nothing and leaves the icons alone. */
const PRIMARY_BUTTONS: Readonly<
  Record<EpisodePrimaryVerb, (context: CellContext) => ReactElement | null>
> = Object.freeze({
  none: () => null,
  grab: grabButton,
  retryPrepare: retryPrepareButton,
  cancel: cancelButton,
  retry: retryButton,
});

function watchedButton({ state, handlers }: CellContext): ReactElement {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={
        state.watched
          ? `Desmarcar ${state.code} como assistido`
          : `Marcar ${state.code} como assistido`
      }
      title={state.watched ? 'Desmarcar como assistido' : 'Marcar como assistido'}
      aria-pressed={state.watched}
      disabled={state.locked}
      style={state.watched ? { color: 'var(--accent)' } : undefined}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onWatched(state.episode, !state.watched);
      }}
    >
      {state.watched ? <CheckIcon /> : <EyeIcon />}
    </IconButton>
  );
}

function monitorButton({ state, handlers }: CellContext): ReactElement {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={
        state.episode.monitored ? `Não monitorar ${state.code}` : `Monitorar ${state.code}`
      }
      title={state.episode.monitored ? 'Monitorando este episódio' : 'Episódio não monitorado'}
      aria-pressed={state.episode.monitored}
      disabled={state.locked}
      style={state.episode.monitored ? undefined : { color: 'var(--muted)' }}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onMonitor(state.episode, !state.episode.monitored);
      }}
    >
      <ClockIcon />
    </IconButton>
  );
}

/**
 * T44/T64: the file's delete. It is a trash glyph that asks on its own face — the first click arms
 * it (`data-armed`, the danger ring, the glyph a check) and the second one inside the window
 * deletes; while the DELETE runs it is a turning arc and the row stays put.
 */
function deleteButton({ state, handlers }: CellContext): ReactElement {
  return (
    <span
      className="episode-verb"
      data-armed={state.armed && !state.removing ? 'true' : 'false'}
      data-busy={state.removing ? 'true' : 'false'}
    >
      {state.removing ? <span className="episode-verb-ring" aria-hidden="true" /> : null}
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={
          state.removing
            ? `Excluindo o arquivo de ${state.code}…`
            : state.armed
              ? `Confirmar a exclusão do arquivo de ${state.code} de ${state.seriesTitle}`
              : `Excluir o arquivo de ${state.code} de ${state.seriesTitle}`
        }
        title={
          state.armed
            ? 'Clique de novo para excluir'
            : `Excluir o arquivo de ${state.code} de ${state.seriesTitle}`
        }
        disabled={state.locked}
        style={{ color: 'var(--ui-red)' }}
        onClick={(event) => {
          event.stopPropagation();
          // One click arms, the next one deletes: the screen decides which of the two this is.
          if (state.armed) handlers.onDeleteFile(state.episode);
          else handlers.onArmDelete(state.episode);
        }}
      >
        {state.armed && !state.removing ? <CheckIcon /> : <TrashIcon />}
      </IconButton>
    </span>
  );
}

export function EpisodeActionsCell(props: EpisodeActionsCellProps): ReactElement {
  const state = deriveEpisodeActionsState({
    episode: props.episode,
    code: props.code,
    seriesTitle: props.seriesTitle,
    finished: props.finished,
    disabled: props.disabled,
    busy: props.busy,
    removing: props.removing === true,
    removed: props.removed === true,
    armed: props.armed === true,
    progressPercent: props.progressPercent ?? null,
  });

  /*
   * T54: the file was deleted and the row is on its way out for the length of the undo window. The
   * mark is the whole cell — no verbs on a row that is leaving — and it is what both the CSS
   * animation and the undo read. T68 keeps the window as `data-undo` alone: the write is over, so
   * `data-removing` must not survive into it.
   */
  if (state.kind === 'removed') {
    return (
      <div style={actionGroupStyle} data-removing="false" data-undo="true" aria-busy="false" />
    );
  }

  const context: CellContext = { state, handlers: props };
  const primary = PRIMARY_BUTTONS[state.primary];

  return (
    <div
      style={actionGroupStyle}
      /*
       * T64/T68: the row is here, and it is not answering. `data-removing` alone is the write in
       * flight — the state the user asked for instead of a card that vanishes and returns — so the
       * row keeps its place and the stylesheet only takes the pointer away from it.
       */
      data-removing={state.removing ? 'true' : 'false'}
      data-undo="false"
      aria-busy={state.removing ? true : undefined}
    >
      {state.play === null ? null : (
        <PlaybackButton
          kind="episode"
          id={state.play.id}
          title={state.play.title}
          code={state.play.code}
          disabled={state.locked}
          progressPercent={state.play.progressPercent}
        />
      )}
      {primary(context)}
      <div style={iconGroupStyle}>
        {state.identified ? watchedButton(context) : null}
        {state.identified ? monitorButton(context) : null}
        {state.episode.hasFile ? deleteButton(context) : null}
      </div>
    </div>
  );
}
