import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import { CheckIcon, ClockIcon, EyeIcon, TrashIcon } from '../components/icons';
import type { EpisodeActionsState } from './episodeActions';

/**
 * The icons that belong to the episode itself (T45/T64): watched, the per-episode stopwatch and the
 * file's delete — the row's trailing box, after the state's one verb.
 *
 * They are separate from the verbs because they are properties of the episode, not of its state: a
 * row keeps them whatever the download is doing, and the trash is a two-press control that asks on
 * its own face (the first press arms it, the second one inside the window writes).
 */

export interface EpisodeRowIconsProps {
  state: EpisodeActionsState;
  onWatched: () => void;
  onMonitor: () => void;
  /** The first press of the trash: it arms the control and writes nothing. */
  onArmDelete: () => void;
  onDeleteFile: () => void;
}

const iconGroupStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
} as const;

const watchedButton = ({ state, onWatched }: EpisodeRowIconsProps): ReactElement => (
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
      onWatched();
    }}
  >
    {state.watched ? <CheckIcon /> : <EyeIcon />}
  </IconButton>
);

const monitorButton = ({ state, onMonitor }: EpisodeRowIconsProps): ReactElement => (
  <IconButton
    size="sm"
    variant="ghost"
    aria-label={state.episode.monitored ? `Não monitorar ${state.code}` : `Monitorar ${state.code}`}
    title={state.episode.monitored ? 'Monitorando este episódio' : 'Episódio não monitorado'}
    aria-pressed={state.episode.monitored}
    disabled={state.locked}
    style={state.episode.monitored ? undefined : { color: 'var(--muted)' }}
    onClick={(event) => {
      event.stopPropagation();
      onMonitor();
    }}
  >
    <ClockIcon />
  </IconButton>
);

/** T44/T64: first press arms, second deletes, and the wait turns the trash's own border. */
const deleteButton = (props: EpisodeRowIconsProps): ReactElement => {
  const { state } = props;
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
        /* T85: the armed trash asks nothing in words — the ring and the check are the question. */
        title={`Excluir o arquivo de ${state.code} de ${state.seriesTitle}`}
        disabled={state.locked}
        style={{ color: 'var(--ui-red)' }}
        onClick={(event) => {
          event.stopPropagation();
          if (state.armed) props.onDeleteFile();
          else props.onArmDelete();
        }}
      >
        {state.armed && !state.removing ? <CheckIcon /> : <TrashIcon />}
      </IconButton>
    </span>
  );
};

export function EpisodeRowIcons(props: EpisodeRowIconsProps): ReactElement {
  const { state } = props;
  return (
    <div style={iconGroupStyle}>
      {state.identified ? watchedButton(props) : null}
      {state.identified ? monitorButton(props) : null}
      {state.episode.hasFile ? deleteButton(props) : null}
    </div>
  );
}
