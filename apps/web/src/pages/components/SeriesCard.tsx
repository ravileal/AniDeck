import type { ReactElement } from 'react';
import { IconButton, Item, Switch } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import { BookmarkIcon } from './galleryIcons';

/**
 * One tracked series in the library (task T7.2).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the image
 * fails to load), the romaji title as the link to the detail screen, the one-line summary and the
 * monitored control. It is the kit's `Item` in two shapes.
 *
 * In `grid` it is the poster variant — no card chrome, the cover leading the cell at 2/3 — and the
 * monitored marker on the cover's top-right corner **is** the control: the kit's `coverAction` slot
 * renders a glass `IconButton` as a sibling of the lead anchor, so it stays focusable and clickable
 * while the cover and the title still navigate, and its `aria-pressed` carries the state. The glyph
 * is the bookmark the card always drew (filled while monitored), because it reads better than the
 * reference's icon. No `Switch` in this shape: a second control for the same field reads as a
 * duplicate once the corner is clickable.
 *
 * In `list` it is the surface row, cover beside the text; a horizontal row has no cover corner to
 * overlay, so the `Switch` rides the `actions` slot there instead. In both shapes the control is a
 * sibling of the link, never inside it, so clicking it never navigates. Navigation stays client-side
 * through `renderLink`. The optimistic PATCH and its rollback live in `LibraryPage`, because only the
 * page owns the list that has to be restored on failure.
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

  // Same accessible name as the switch, so the two shapes of the card are one control to a screen
  // reader; `aria-pressed` is what reports the state, and the fill only echoes it visually.
  const coverToggle = (
    <IconButton
      variant="glass"
      size="sm"
      aria-pressed={series.monitored}
      aria-label={`Monitorar ${series.titleRomaji}`}
      onClick={() => onToggleMonitored(series, !series.monitored)}
    >
      <BookmarkIcon filled={series.monitored} />
    </IconButton>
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
      meta={titleMetaCardLabel(series)}
      coverAction={isList ? undefined : coverToggle}
      href={`/series/${series.id}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      actions={isList ? monitorSwitch : undefined}
      interactive
    />
  );
}
