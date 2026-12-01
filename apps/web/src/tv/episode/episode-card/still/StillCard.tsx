import { forwardRef } from 'react';
import type { ReactElement } from 'react';
import { actionsFor } from '../../actions';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus, EpisodeCardHandlers, EpisodeCardProps } from '../types';
import { RemovalCorner, StillButton, UndoBand } from './buttons';
import { EpisodeOrbView } from './orb';
import { EpisodeThumb } from './thumb';

/**
 * The still: the season list as a viewer on a sofa reads it — a still, a circle, a seal, a sentence
 * and the action corners.
 *
 * Same union, same action table as the plain card; only the paint differs. Everything it says comes
 * from `display.ts` (the words, the tones, the seal, the ring's fill); the only things the screen adds
 * on top are the ring's own markers, and they arrive as `focus`, never as copy.
 */

/** The sentence slot's content: the undo band, nothing, or the display's own note. */
function MetaLine({
  display,
  focus,
  removing,
  undoOpen,
  handlers,
}: {
  display: EpisodeDisplay;
  focus: EpisodeCardFocus;
  removing: boolean;
  undoOpen: boolean;
  handlers: EpisodeCardHandlers;
}): ReactElement | null {
  if (undoOpen) {
    return <UndoBand code={display.code} onPress={() => handlers.undo?.()} />;
  }
  if (removing || display.note === null) return null;
  // The sentence is the display's (T83 §6): pending press, the cancellation's question, the row's
  // own copy or a failure in plain Portuguese — the card decides none of them.
  return (
    <span
      className="tv-series-item-state"
      data-tone={display.noteTone}
      data-tv-soon={display.noteTone === 'soon' ? 'true' : undefined}
      data-tv-confirm={focus.confirming === true ? 'true' : undefined}
    >
      {display.note}
    </span>
  );
}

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

/** What the last press is doing, as the row paints it: the spinner is the two in-flight phases. */
const pendingOf = (focus: EpisodeCardFocus): { pending: string; spinning: boolean } => {
  const pending = focus.pending ?? 'none';
  return { pending, spinning: pending === 'queuing' || pending === 'waiting' };
};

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
    const undoOpen = state.kind === 'removing' && state.undoOpen;
    const { pending, spinning } = pendingOf(focus);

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
        data-pending={pending}
        /* The failure's own code, for the log and for a test — never for the viewer (T83 §4). */
        data-reason={state.kind === 'failed' ? state.reason : undefined}
        aria-busy={removing || spinning ? true : undefined}
        tabIndex={-1}
        ref={ref}
        onPointerDown={onPointerDown}
        onClick={onClick}
        aria-label={display.label}
      >
        <EpisodeThumb display={display} />

        <span className="tv-series-item-body">
          <span className="tv-series-item-code">{display.code}</span>
          <span className="tv-series-item-title">{display.title}</span>
          <span className="tv-series-item-meta">
            {display.seal === null ? null : (
              <span className="tv-series-seal" data-tone={display.seal.tone}>
                {display.seal.label}
              </span>
            )}
            {spinning ? <span className="tv-series-spinner" aria-hidden="true" /> : null}
            <MetaLine
              display={display}
              focus={focus}
              removing={removing}
              undoOpen={undoOpen}
              handlers={handlers}
            />
          </span>
          {display.detail === null ? null : (
            <span className="tv-series-item-detail" data-tv-detail>
              {display.detail}
            </span>
          )}
        </span>

        <EpisodeOrbView display={display} />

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
