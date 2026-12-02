import type { ReactElement } from 'react';
import { Item } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { titleInitials, titleMetaCardLabel } from '../../../../api/series';
import type { AnimeMetadataDTO } from '../../../../api/types';

/**
 * One card of the season strip: the cover beside the title, the same `Item` the rest of the
 * gallery uses, so the strip reads as one band and never competes with the grid for width.
 *
 * It is not a second library: every card opens the preview (`/anilist/:id`), because adding lives
 * there, the same rule the search follows.
 */
export function SeasonStripCard(anime: AnimeMetadataDTO): ReactElement {
  return (
    <Item
      size="sm"
      mediaPosition="start"
      media={{
        src: anime.coverImage,
        initials: titleInitials(anime.titleRomaji),
        alt: '',
        size: 'sm',
      }}
      title={anime.titleRomaji}
      {...(anime.titleEnglish === null || anime.titleEnglish === ''
        ? {}
        : { subtitle: anime.titleEnglish })}
      meta={
        // The kit's row meta is 11px; the app's floor is 12px, so the strip's meta carries its own
        // size instead of patching the shared `ui-` class.
        <span style={{ fontSize: 12 }}>{titleMetaCardLabel(anime)}</span>
      }
      href={`/anilist/${anime.anilistId}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
    />
  );
}
