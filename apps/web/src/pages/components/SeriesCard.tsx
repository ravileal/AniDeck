import type { ReactElement } from 'react';
import { MediaCard, Switch } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaLabel } from '../../api/series';

/**
 * One tracked series in the library grid (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the
 * image fails to load), the romaji title as the link to the detail screen, the one-line summary
 * and the monitored switch. The kit's `MediaCard` puts the cover and the title in one anchor and
 * keeps the footer (the switch) as a sibling, so a control never nests inside the link. Navigation
 * stays client-side through `renderTitleLink`. The optimistic PATCH and its rollback live in
 * `LibraryPage`, because only the page owns the list that has to be restored on failure.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void;
}

export function SeriesCard({ series, onToggleMonitored }: SeriesCardProps): ReactElement {
  return (
    <MediaCard
      coverImage={series.coverImage}
      initials={titleInitials(series.titleRomaji)}
      title={series.titleRomaji}
      titleHref={`/series/${series.id}`}
      renderTitleLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      meta={titleMetaLabel(series)}
      footer={
        <Switch
          size="sm"
          checked={series.monitored}
          onChange={(checked) => onToggleMonitored(series, checked)}
          label="Monitorado"
          ariaLabel={`Monitorar ${series.titleRomaji}`}
        />
      }
      orientation="vertical"
      interactive
    />
  );
}
