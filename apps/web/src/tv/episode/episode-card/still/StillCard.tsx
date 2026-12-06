import { forwardRef } from 'react';
import type { ReactElement } from 'react';
import { actionsFor } from '../../actions';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus, EpisodeCardHandlers, EpisodeCardProps } from '../types';
import { RemovalCorner, StillButton } from './buttons';
import { EpisodeOrbView } from './orb';
import { StatusTag } from './StatusTag';
import { EpisodeThumb } from './thumb';

/**
 * The still: the season list as a viewer on a sofa reads it — a still, a circle, the code, the title
 * and the action corners. The state captions left the pixels in T87; the whole sentence lives in the
 * card's `aria-label` (`display.label`), and the circle keeps only its functional number.
 *
 * Same union, same action table as the plain card; only the paint differs. Everything it says comes
 * from `display.ts` (the words, the tones, the seal, the ring's fill); the only things the screen adds
 * on top are the ring's own markers, and they arrive as `focus`, never as copy.
 */

/** The corners of one row: the removal's own marker while it owns the row, the table's otherwise. */
function Corners({
  state,
  display,
  seriesTitle,
  focus,
  handlers,
}: {
  state: EpisodeCardState;
  display: EpisodeDisplay;
  seriesTitle: string | undefined;
  focus: EpisodeCardFocus;
  handlers: EpisodeCardHandlers;
}): ReactElement[] {
  /*
   * The removal owns the trash for its whole length (T74): the file is already gone from the read
   * halfway through, so the control that carries the wait cannot come from the action table — it is
   * the removal's own marker, non-interactive, with the ring in its border.
   */
  if (state.kind === 'removing')
    return [<RemovalCorner key="removal" display={display} focus={focus} />];
  return actionsFor(state).map((action) => (
    <StillButton
      key={action}
      action={action}
      state={state}
      display={display}
      focus={focus}
      handlers={handlers}
      seriesTitle={seriesTitle}
    />
  ));
}

/** A boolean as the attribute the stylesheet and the specs read: `'true'` or `'false'`. */
const flag = (value: boolean): 'true' | 'false' => (value ? 'true' : 'false');

/** The two in-flight phases; the action that produced them decides which control wears the wait. */
const waiting = (focus: EpisodeCardFocus): boolean =>
  focus.pending === 'queuing' || focus.pending === 'waiting';

export const StillCard = forwardRef<HTMLDivElement, EpisodeCardProps>(
  function StillCard(props, ref): ReactElement | null {
    const {
      state,
      display,
      seriesTitle,
      focus = {},
      handlers = {},
      onPointerDown,
      onClick,
    } = props;
    if (display === undefined) return null;
    const actions = actionsFor(state);
    const removing = state.kind === 'removing';
    const busy = waiting(focus);
    const cancelBusy =
      (focus.pending === 'queuing' || focus.pending === 'waiting') &&
      focus.pendingAction === 'cancel';
    // A1: confirmation blocks play but must keep the cancel button clickable (no pointer-events:none).
    const cancelConfirming = focus.confirming === true;
    const cancelOwnsCard = cancelBusy || cancelConfirming;

    return (
      <div
        className="tv-series-item"
        role="button"
        data-tv-card
        data-card-id={display.key}
        data-episode-state={state.kind}
        data-focused={flag(focus.focused === true)}
        data-subfocus={flag(focus.subfocus !== null && focus.subfocus !== undefined)}
        data-playable={flag(actions.includes('play'))}
        data-pending={focus.pending ?? 'none'}
        data-card-cancel-busy={cancelBusy ? 'true' : 'false'}
        data-card-cancel-confirming={cancelConfirming ? 'true' : 'false'}
        /* The failure's own code, for the log and for a test — never for the viewer (T83 §4). */
        data-reason={state.kind === 'failed' ? state.reason : undefined}
        aria-busy={removing || busy ? true : undefined}
        aria-disabled={cancelOwnsCard ? true : undefined}
        tabIndex={-1}
        ref={ref}
        onPointerDown={onPointerDown}
        onClick={cancelOwnsCard ? undefined : onClick}
        aria-label={display.label}
      >
        <EpisodeThumb display={display} />

        <span className="tv-series-item-body">
          <span className="tv-series-item-code">{display.code}</span>
          <span className="tv-series-item-title">{display.title}</span>
          <StatusTag display={display} />
        </span>

        <EpisodeOrbView
          display={display}
          playBusy={busy && focus.pendingAction === 'watch'}
          retry={state.kind === 'failed'}
        />

        <Corners
          state={state}
          display={display}
          seriesTitle={seriesTitle}
          focus={focus}
          handlers={handlers}
        />
      </div>
    );
  },
);
