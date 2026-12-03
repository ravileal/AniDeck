import type { CSSProperties, ReactElement } from 'react';
import { titleMetaCardLabel } from '../../../api/series';
import type { SeriesDTO } from '../../../api/types';
import { ClockIcon } from '../icons';
import { airingCountdown } from './status';

/**
 * The poster's text column: the two-line title box and the meta line that follows it (T-H4).
 *
 * They sit apart from `SeriesCard` because they are the *reading* half of a poster — the part a
 * cell of the desktop wall aligns on — while the card itself is the cover, the controls and the
 * dialogs. Keeping them here also lets a fixed clock pin the countdown without mounting a card.
 */

/**
 * The title block of a poster card (T-H4).
 *
 * The desktop wall reads by column: the second card's title block has to end where the first one's
 * does, or the status tag and the meta line (`titleMetaCardLabel`) start at two different heights in
 * the same row. A one-line romaji therefore reserves two lines rather than shrinking its own box:
 * `2.6em` is two lines of the `1.3` line-height this block pins, and `line-clamp: 2` stops a third
 * line from doing to the next row what the short title did to its neighbour. Both the prefixed and
 * the standard property are set — the kit ships only the prefixed one, and an engine that reads the
 * standard name should not be left unclamped.
 *
 * The list row passes no block: a horizontal row has no neighbour to align to, and reserving a
 * second line there would only add air to every row.
 *
 * Size and weight are pinned here rather than left to `.ui-item-title`: at six covers per row the
 * column is ~175px wide, so the label reads at 14px/700 — the kit stops at 600, which thins out at
 * this width — while the 1.3 line-height keeps `2.6em` exactly two lines at that size.
 */
const TITLE_BLOCK: CSSProperties = {
  display: '-webkit-box',
  overflow: 'hidden',
  minHeight: '2.6em',
  fontSize: 14,
  fontWeight: 700,
  lineHeight: 1.3,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  lineClamp: 2,
};

/** The romaji title inside the reserved block; the box, never the string, is what the wall aligns. */
export function SeriesCardTitle({ title }: { title: string }): ReactElement {
  return (
    <span className="series-card-title" style={TITLE_BLOCK}>
      {title}
    </span>
  );
}

/**
 * The card's meta line: the same label as every other surface, plus the countdown when there is one.
 *
 * The kit decorates a bare string meta (it splits on `·` and draws real dots); a node is passed
 * through as is, so the countdown travels beside the same label inside the same line.
 */
export function cardMeta(series: SeriesDTO, now: number): string | ReactElement {
  const label = titleMetaCardLabel(series);
  const countdown = airingCountdown(series, now);
  // A **string** when there is nothing to count down to: the kit decorates a bare string by
  // splitting it on `·` and drawing real dots, and a node would lose them.
  if (countdown === null) return label;

  return (
    <>
      {label}
      <span
        className="series-card-countdown"
        title={series.nextEpisodeAt ?? undefined}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          marginLeft: 8,
          color: 'var(--accent)',
          fontWeight: 600,
          whiteSpace: 'nowrap',
        }}
      >
        <ClockIcon />
        {countdown}
      </span>
    </>
  );
}
