import type { EpisodeCardAction } from '../../actions';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus, EpisodeCardHandlers } from '../types';

/**
 * What one corner of a still needs: the verb it paints, the row's facts (already resolved by the
 * card) and the ring's markers. It lives in its own module so a corner that grew a file of its own
 * (`info.tsx`) can take it without importing the table that dispatches to it — the type is shared,
 * the table is not.
 */
export interface StillButtonOptions {
  action: EpisodeCardAction;
  state: EpisodeCardState;
  display: EpisodeDisplay;
  focus: EpisodeCardFocus;
  handlers: EpisodeCardHandlers;
  seriesTitle: string | undefined;
}
