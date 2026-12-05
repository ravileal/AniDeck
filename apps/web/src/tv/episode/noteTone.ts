import type { EpisodeCardState } from './state';

/** How the stylesheet knows an in-row sentence: progress, a refusal, a date, an action. */
export type EpisodeNoteTone = 'progress' | 'danger' | 'soon' | 'action';

/**
 * The tone of the row's own sentence: the calendar is "soon", a failure is a danger, an episode in
 * flight is progress, and everything else is the row's plain action.
 *
 * It lives apart from `display.ts` so the tag module and the display module can both read the same
 * tone rule without the display file carrying every word the still paints.
 */
export const noteToneOf = (state: EpisodeCardState): EpisodeNoteTone => {
  switch (state.kind) {
    case 'upcoming':
      return 'soon';
    case 'failed':
      return 'danger';
    case 'preparing':
    case 'downloading':
      return 'progress';
    default:
      return 'action';
  }
};
