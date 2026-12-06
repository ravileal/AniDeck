import type { ReactElement } from 'react';
import { actionsFor } from '../../actions';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus, EpisodeCardHandlers } from '../types';
import { RemovalCorner, StillButton } from './buttons';

/**
 * The action corners for one episode row (layer 7): maps the row state to the corner controls the
 * action table grants. `removing` owns the row, so it short-circuits to its own non-interactive
 * marker; every other state renders the corners `actionsFor(state)` allows, in table order.
 *
 * This component selects; it never decides permissions (`actionsFor` does) and never owns handlers.
 */
export function EpisodeMediaAction({
  state,
  display,
  focus,
  handlers,
  seriesTitle,
}: {
  state: EpisodeCardState;
  display: EpisodeDisplay;
  focus: EpisodeCardFocus;
  handlers: EpisodeCardHandlers;
  seriesTitle: string | undefined;
}): ReactElement {
  if (state.kind === 'removing') {
    return <RemovalCorner display={display} focus={focus} />;
  }
  return (
    <>
      {actionsFor(state).map((action) => (
        <StillButton
          key={action}
          action={action}
          state={state}
          display={display}
          focus={focus}
          handlers={handlers}
          seriesTitle={seriesTitle}
        />
      ))}
    </>
  );
}
