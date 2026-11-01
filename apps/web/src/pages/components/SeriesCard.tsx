import type { ReactElement } from 'react';
import { Item, Switch } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaLabel } from '../../api/series';

/**
 * One tracked series in the library (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the
 * image fails to load), the romaji title as the link to the detail screen, the one-line summary
 * and the monitored switch. It is the kit's `Item` in two shapes. In `grid` the cover sits above
 * the text and the switch lives in the `footer` slot; in `list` the cover sits beside the text and
 * the switch rides the `actions` slot, with no footer, so the row is a horizontal entry instead of
 * a card. In both shapes the switch is a sibling of the lead anchor, never inside it, so a control
 * never nests inside the link. Navigation stays client-side through `renderLink`. The optimistic
 * PATCH and its rollback live in `LibraryPage`, because only the page owns the list that has to be
 * restored on failure.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void;
  /**
   * `list` is the kit's horizontal row (`mediaPosition="start"`); `grid` and `adaptive` are the
   * cover-on-top card (`mediaPosition="top"`), because the adaptive mosaic only varies the column
   * count, not the block shape.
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

  return (
    <Item
      media={{
        src: series.coverImage,
        initials: titleInitials(series.titleRomaji),
        alt: '',
      }}
      mediaPosition={isList ? 'start' : 'top'}
      size={isList ? 'md' : undefined}
      title={series.titleRomaji}
      meta={titleMetaLabel(series)}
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
