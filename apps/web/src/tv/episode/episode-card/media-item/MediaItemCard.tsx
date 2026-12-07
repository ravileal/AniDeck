import { forwardRef } from 'react';
import type { ReactElement } from 'react';
import { actionsFor } from '../../actions';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import { episodeActionService } from '../service/facade';
import { deriveActionState } from '../service/state';
import type { EpisodeActionState } from '../service/state';
import type { EpisodeCardFocus, EpisodeCardProps } from '../types';
import { DoubleButton } from './double-button/DoubleButton';
import { EpisodeOrbView } from './orb';
import { StatusTag } from './StatusTag';
import { EpisodeThumb } from './thumb';

/**
 * The media item: the season list as a viewer on a sofa reads it — a still, a circle, the code, the title
 * and the action corners. The state captions left the pixels in T87; the whole sentence lives in the
 * card's `aria-label` (`display.label`), and the circle keeps only its functional number.
 *
 * Same union, same action table as the plain card; only the paint differs. Everything it says comes
 * from `display.ts` (the words, the tones, the seal, the ring's fill); the only things the screen adds
 * on top are the ring's own markers, and they arrive as `focus`, never as copy.
 */

/** A boolean as the attribute the stylesheet and the specs read: `'true'` or `'false'`. */
const flag = (value: boolean): 'true' | 'false' => (value ? 'true' : 'false');

/** The two in-flight phases; the action that produced them decides which control wears the wait. */
const waiting = (focus: EpisodeCardFocus): boolean =>
  focus.pending === 'queuing' || focus.pending === 'waiting';

/** The card's derived flags: what the row's state and the ring's markers resolve to, before paint. */
function cardFlags(state: EpisodeCardState, focus: EpisodeCardFocus) {
  const busy = waiting(focus);
  const cancelBusy = busy && focus.pendingAction === 'cancel';
  // A1: confirmation blocks play but must keep the cancel button clickable (no pointer-events:none).
  const cancelConfirming = focus.confirming === true;
  return {
    removing: state.kind === 'removing',
    busy,
    cancelBusy,
    cancelConfirming,
    hasSubfocus: focus.subfocus !== null && focus.subfocus !== undefined,
    playBusy: busy && focus.pendingAction === 'watch',
  };
}

/** The row's single action state for the facade, from its card, ring markers and display words. */
function toActionState(input: {
  state: EpisodeCardState;
  focus: EpisodeCardFocus;
  display: EpisodeDisplay;
  seriesTitle: string | undefined;
}): EpisodeActionState {
  return deriveActionState({
    card: input.state,
    focus: input.focus,
    key: input.display.key,
    code: input.display.code,
    title: input.display.title,
    seriesTitle: input.seriesTitle,
  });
}

export const MediaItemCard = forwardRef<HTMLDivElement, EpisodeCardProps>(
  function MediaItemCard(props, ref): ReactElement | null {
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
    const { removing, busy, cancelBusy, cancelConfirming, hasSubfocus, playBusy } = cardFlags(
      state,
      focus,
    );
    const actionState = toActionState({ state, focus, display, seriesTitle });
    const primaryBlocked = episodeActionService.getCardConfig(actionState).primary.blocked;

    return (
      <div
        className="tv-series-item"
        role="button"
        data-tv-card
        data-card-id={display.key}
        data-episode-state={state.kind}
        data-focused={flag(focus.focused === true)}
        data-subfocus={flag(hasSubfocus)}
        data-playable={flag(actions.includes('play'))}
        data-pending={focus.pending ?? 'none'}
        data-card-cancel-busy={flag(cancelBusy)}
        data-card-cancel-confirming={flag(cancelConfirming)}
        /* The failure's own code, for the log and for a test — never for the viewer (T83 §4). */
        data-reason={state.kind === 'failed' ? state.reason : undefined}
        aria-busy={removing || busy ? true : undefined}
        aria-disabled={primaryBlocked ? true : undefined}
        tabIndex={-1}
        ref={ref}
        onPointerDown={onPointerDown}
        onClick={
          onClick === undefined
            ? undefined
            : () => {
                episodeActionService.press('primary', actionState, {
                  play: onClick,
                  retry: onClick,
                });
              }
        }
        aria-label={display.label}
      >
        <EpisodeThumb display={display} />

        <span className="tv-series-item-body">
          <span className="tv-series-item-code">{display.code}</span>
          <span className="tv-series-item-title">{display.title}</span>
          <StatusTag display={display} />
        </span>

        <EpisodeOrbView display={display} playBusy={playBusy} retry={state.kind === 'failed'} />

        <DoubleButton state={actionState} handlers={handlers} />
      </div>
    );
  },
);
