import type { ReactElement } from 'react';
import { Button, IconButton } from '@ravileal/ui';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import { CloseIcon, QueueJumpIcon } from '../components/icons';
import '../components/episodeActions.css';
import { deriveEpisodeActionsState } from './episodeActions';
import type { EpisodeActionsState, EpisodePrimaryVerb } from './episodeActions';
import { EpisodeLeadSlot } from './EpisodeLeadSlot';
import { failureRetry } from './failureRetry';
import { EpisodeRowIcons } from './EpisodeRowIcons';

/**
 * The row's `Ação` cell: the player first (when the api says there is something to play), then the
 * one verb the row's state owns, then the icons that belong to the episode itself (T45).
 *
 * The verb comes from `EPISODE_PRIMARY` in `episodeActions.ts`; this file only arranges the three
 * pieces. The leading slot is `EpisodeLeadSlot` (player or failure info) and the trailing icons are
 * `EpisodeRowIcons` — the cell shrank to the arrangement once those two grew their own states.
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
  /** Moves a waiting download to the front of the client's queue. */
  onJumpQueue: (episode: EpisodeDTO) => void;
  /** Removes a waiting download from the client's queue (the existing cancel). */
  onRemoveFromQueue: (episode: EpisodeDTO) => void;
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
  /** T54/T64: the file is gone and its removal notice is up. */
  removed?: boolean;
  /** T64: the trash is armed — the first press asked, the second one inside 3 s deletes. */
  armed?: boolean;
  /** The client's own verdict: the only proof the download is waiting in its queue. */
  transfer?: TransferVerdict | null;
}

const actionGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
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

/** T47: the file is there and the player could not open it — ask the player again, never re-grab. */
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

/** T64: an icon in the row's own control box; the wait turns the arc in its border. */
function cancelButton({ state, handlers }: CellContext): ReactElement {
  return (
    <span className="episode-verb" data-busy={state.busy ? 'true' : 'false'}>
      {state.busy ? <span className="episode-verb-ring" aria-hidden="true" /> : null}
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={`Cancelar o download de ${state.code}`}
        title={`Cancelar o download de ${state.code}`}
        /* The row's own write is in flight: the ring turns, and a second press is not a second cancel. */
        disabled={state.locked || state.busy}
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

/** Moves a waiting download to the front of the client's queue. */
function jumpButton({ state, handlers }: CellContext): ReactElement {
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={`Furar fila de ${state.code}`}
      title={`Furar fila de ${state.code}`}
      disabled={state.locked || state.busy}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onJumpQueue(state.episode);
      }}
    >
      <QueueJumpIcon />
    </IconButton>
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
  jump: jumpButton,
});

/** A row that is leaving keeps its place and loses everything but the mark (T54/T68). */
const REMOVED_MARK = <div style={actionGroupStyle} data-removing="false" data-removal="true" />;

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
    transfer: props.transfer ?? null,
  });
  if (state.kind === 'removed') return REMOVED_MARK;

  const context: CellContext = { state, handlers: props };
  return (
    <div
      style={actionGroupStyle}
      data-removing={state.removing ? 'true' : 'false'}
      data-removal="false"
      aria-busy={state.removing ? true : undefined}
    >
      <EpisodeLeadSlot state={state} onRetry={failureRetry(state, props)} />
      {PRIMARY_BUTTONS[state.primary](context)}
      <EpisodeRowIcons
        state={state}
        onWatched={() => props.onWatched(state.episode, !state.watched)}
        onMonitor={() => props.onMonitor(state.episode, !state.episode.monitored)}
        onArmDelete={() => props.onArmDelete(state.episode)}
        onDeleteFile={() => props.onDeleteFile(state.episode)}
      />
    </div>
  );
}
