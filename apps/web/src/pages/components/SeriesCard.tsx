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
 * and the monitored switch. Cover and title share one `Link` so clicking the artwork navigates and
 * the card still exposes exactly one keyboard-focusable link. The switch stays outside the anchor:
 * a control nested in a link is unreachable and swallows the navigation click. The optimistic
 * PATCH and its rollback live in `LibraryPage`, because only the page owns the list that has to be
 * restored on failure.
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

const coverLinkStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
  fontSize: 15,
  lineHeight: 1.3,
} as const;

const metaStyle = {
  margin: '10px 0 0',
  color: 'var(--muted)',
  fontSize: 13,
  minWidth: 0,
} as const;

export function SeriesCard({ series, onToggleMonitored }: SeriesCardProps): ReactElement {
  const [imageFailed, setImageFailed] = useState(false);
  const showCover = series.coverImage !== null && !imageFailed;

  return (
    <Card padding="sm" style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <Link to={`/series/${series.id}`} className="app-link" style={coverLinkStyle}>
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

          <span>{series.titleRomaji}</span>
        </Link>

        <p style={metaStyle}>{titleMetaLabel(series)}</p>

        <div style={{ marginTop: 'auto', paddingTop: 10 }}>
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
