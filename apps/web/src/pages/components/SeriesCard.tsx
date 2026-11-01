import type { ReactElement } from 'react';
import { Item, Switch } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaLabel } from '../../api/series';

/**
 * One tracked series in the library (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the image
 * fails to load), the romaji title as the link to the detail screen, the one-line summary and the
 * monitored switch. It is the kit's `Item` in two shapes. In `grid` it is the poster variant — no
 * card chrome, the cover leading the cell at 2/3 — and the switch lives in the `footer` slot. In
 * `list` it is the surface row, cover beside the text, and the switch rides the `actions` slot with
 * no footer. In both shapes the switch is a sibling of the lead anchor, never inside it, so a
 * control never nests inside the link; the poster's `badge` corner is therefore left to a label,
 * never to this switch. That label is the monitored marker: a presentational bookmark glyph that
 * echoes the switch's state and never becomes a control. Navigation stays client-side through
 * `renderLink`. The optimistic PATCH and its rollback live in `LibraryPage`, because only the page
 * owns the list that has to be restored on failure.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void;
  /**
   * `list` is the kit's horizontal row (`mediaPosition="start"`); anything else is the poster card,
   * because the gallery only varies between a grid of covers and a column of rows.
   */
  layout?: ItemGridLayout;
}

export function SeriesCard({
  series,
  onToggleMonitored,
  layout = 'grid',
}: SeriesCardProps): ReactElement {
  const isList = layout === 'list';

  const monitorSwitch = (
    <Switch
      size="sm"
      checked={series.monitored}
      onChange={(checked) => onToggleMonitored(series, checked)}
      label="Monitorado"
      ariaLabel={`Monitorar ${series.titleRomaji}`}
    />
  );

  // The kit pins the badge inside the poster's title anchor, so it stays presentational: no
  // button, no link, no handler. The switch already exposes the monitored state to assistive
  // technology, which is why the marker is hidden from it.
  const monitoredBadge = (
    <span className="series-card-badge" data-monitored={series.monitored} aria-hidden="true">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill={series.monitored ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        focusable="false"
      >
        <path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-3.8-6.5 3.8v-16a1 1 0 0 1 1-1Z" />
      </svg>
    </span>
  );

  return (
    <Item
      media={{
        src: series.coverImage,
        initials: titleInitials(series.titleRomaji),
        alt: '',
      }}
      variant={isList ? 'surface' : 'poster'}
      mediaPosition={isList ? 'start' : 'top'}
      size={isList ? 'md' : undefined}
      title={series.titleRomaji}
      meta={titleMetaLabel(series)}
      badge={isList ? undefined : monitoredBadge}
      href={`/series/${series.id}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      actions={isList ? monitorSwitch : undefined}
      footer={isList ? undefined : monitorSwitch}
      interactive
    />
  );
}
