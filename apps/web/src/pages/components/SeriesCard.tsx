import type { ReactElement } from 'react';
import { Item, Switch } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaLabel } from '../../api/series';

/**
 * One tracked series in the library grid (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the
 * image fails to load), the romaji title as the link to the detail screen, the one-line summary
 * and the monitored switch. It is the kit's `Item` with the cover above the text: the cover and
 * the title share one anchor, while the monitor switch lives in the `footer` slot, a sibling of
 * that anchor, so a control never nests inside the link. Navigation stays client-side through
 * `renderLink`. The optimistic PATCH and its rollback live in `LibraryPage`, because only the page
 * owns the list that has to be restored on failure.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void;
}

export function SeriesCard({ series, onToggleMonitored }: SeriesCardProps): ReactElement {
  return (
    <Item
      media={{
        src: series.coverImage,
        initials: titleInitials(series.titleRomaji),
        alt: '',
      }}
      mediaPosition="top"
      title={series.titleRomaji}
      meta={titleMetaLabel(series)}
      href={`/series/${series.id}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      footer={
        <Switch
          size="sm"
          checked={series.monitored}
          onChange={(checked) => onToggleMonitored(series, checked)}
          label="Monitorado"
          ariaLabel={`Monitorar ${series.titleRomaji}`}
        />
      }
      interactive
    />
  );
}
