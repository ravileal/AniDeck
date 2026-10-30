import { useState } from 'react';
import type { ReactElement } from 'react';
import { Card, Switch } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaLabel } from '../../api/series';

/**
 * One tracked series in the library grid (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the
 * image fails to load), the romaji title as the link to the detail screen, the one-line summary
 * and the monitored switch. The optimistic PATCH and its rollback live in `LibraryPage`, because
 * only the page owns the list that has to be restored on failure.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  onToggleMonitored: (series: SeriesDTO, monitored: boolean) => void;
}

const coverStyle = {
  width: '100%',
  aspectRatio: '2 / 3',
  borderRadius: 10,
  objectFit: 'cover',
  display: 'block',
  background: 'var(--ui-surface-2)',
} as const;

const coverFallbackStyle = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 32,
  fontWeight: 700,
  letterSpacing: 1,
} as const;

export function SeriesCard({ series, onToggleMonitored }: SeriesCardProps): ReactElement {
  const [imageFailed, setImageFailed] = useState(false);
  const showCover = series.coverImage !== null && !imageFailed;

  return (
    <Card padding="sm" style={{ height: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
        {showCover ? (
          <img
            src={series.coverImage ?? ''}
            alt=""
            loading="lazy"
            style={coverStyle}
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div style={coverFallbackStyle} aria-hidden="true">
            {titleInitials(series.titleRomaji)}
          </div>
        )}

        <Link
          to={`/series/${series.id}`}
          className="app-link"
          style={{ fontSize: 15, lineHeight: 1.3 }}
        >
          {series.titleRomaji}
        </Link>

        <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>{titleMetaLabel(series)}</p>

        <div style={{ marginTop: 'auto', paddingTop: 4 }}>
          <Switch
            size="sm"
            checked={series.monitored}
            onChange={(checked) => onToggleMonitored(series, checked)}
            label="Monitorado"
            ariaLabel={`Monitorar ${series.titleRomaji}`}
          />
        </div>
      </div>
    </Card>
  );
}
