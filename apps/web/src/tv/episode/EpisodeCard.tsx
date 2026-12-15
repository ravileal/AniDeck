import { forwardRef } from 'react';
import type { ReactElement } from 'react';
import { PlainEpisodeCard } from './episode-card/plain';
import { MediaItemCard } from './episode-card/media-item/MediaItemCard';
import type { EpisodeCardProps } from './episode-card/types';

export type { EpisodeCardFocus, EpisodeCardHandlers, EpisodeCardProps } from './episode-card/types';

/**
 * The episode card, presentational (`docs/plans/episode-item-refactor.md` §2.1).
 *
 * It renders one `EpisodeCardState` and nothing else: no fetch, no cache, no clock, no timer — the
 * only moving part it wears is the visual ring the caller hands it (`ringPercent`). Every control it
 * prints comes from `actionsFor(state)`, so the set of buttons of a row is decided in exactly one
 * place and a kind can never fall through to "no button at all": every kind renders an explanation,
 * and most of them also render at least one control.
 *
 * A control whose handler is missing is rendered **disabled** rather than hidden: the viewer sees
 * what the row offers even while the screen is still wiring it up, and a test can tell "absent" from
 * "not mounted yet" without reading styles.
 *
 * ## Two skins, one decision
 *
 * The default skin (`episode-card/plain.tsx`) is the generic one the wave-2 suite asserts. The
 * media-item skin (`episode-card/media-item/`) is the television's own row — the same union and
 * the same action table, painted as the season list a viewer on a sofa reads: a still, a circle, a seal and three
 * icon corners. It exists because `TvSeriesPage` must stop deciding buttons inside itself while
 * keeping the paint the TV already approved; a second card component would have been the fork this
 * refactor is against. This file is only the fork: it reads `display` and picks the skin.
 *
 * ## What it does *not* decide (T83 §6)
 *
 * Since the review that rejected the first bundle, the card no longer takes eighteen loose fields and
 * a sentence from the screen. It paints one `EpisodeDisplay` (`display.ts`), which already carries
 * the words, the tone, the date of a future episode, the human sentence of a failure and the ring's
 * fill. The only things the screen adds on top are the ring's own markers — where the focus is, what
 * the last press is doing — and they are passed as `focus`, never as copy.
 */
export const EpisodeCard = forwardRef<HTMLDivElement, EpisodeCardProps>(
  function EpisodeCard(props, ref): ReactElement {
    const { state, title, handlers = {}, ringPercent = null, display } = props;
    if (display !== undefined) {
      return <MediaItemCard ref={ref} {...props} handlers={handlers} />;
    }
    return (
      <PlainEpisodeCard state={state} title={title} handlers={handlers} ringPercent={ringPercent} />
    );
  },
);
