import type { ReactElement } from 'react';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';

/**
 * One poster of the wall: the cover (or its initials), the title, the format line and the «Na
 * biblioteca» mark.
 *
 * The card carries **one** verb, its own opening; adding a series to the library happens on the
 * detail screen (operator's v8 defect 5: no «Adicionar» pill inside the cards). `data-card-id` is
 * what the screen's focus query looks a poster up by.
 */
export interface SeasonTileProps {
  anime: AnimeMetadataDTO;
  /** In the library — the tracker's read. */
  owned: boolean;
  /** The ring is on this poster. */
  focused: boolean;
  /** The ring is on another poster of the same line, so this one steps back. */
  dimmed: boolean;
  cardRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onOpen: () => void;
}

export function SeasonTile(props: SeasonTileProps): ReactElement {
  const { anime, cardRef, dimmed, focused, onFocus, onOpen, owned } = props;
  const meta = titleMetaCardLabel({
    format: anime.format,
    year: anime.year,
    episodesTotal: anime.episodesTotal,
  });

  return (
    <div
      className="tv-tile-slot tv-season-slot"
      data-dim={dimmed ? 'true' : 'false'}
      data-raised={focused ? 'true' : 'false'}
    >
      <button
        type="button"
        className="tv-tile"
        data-tv-card
        data-card-id={`season:${anime.anilistId}`}
        data-owned={owned ? 'true' : 'false'}
        data-focused={focused ? 'true' : 'false'}
        ref={cardRef}
        onPointerDown={onFocus}
        onClick={() => {
          onFocus();
          onOpen();
        }}
        aria-label={[anime.titleRomaji, meta].filter(Boolean).join(', ')}
      >
        <span className="tv-tile-thumb">
          {anime.coverImage === null ? (
            <span className="tv-tile-initials" aria-hidden="true">
              {titleInitials(anime.titleRomaji)}
            </span>
          ) : (
            <img src={anime.coverImage} alt="" loading="lazy" />
          )}
          {owned ? (
            <span className="tv-season-owned" data-tv-season-owned>
              Na biblioteca
            </span>
          ) : null}
        </span>
        <span className="tv-tile-title">{anime.titleRomaji}</span>
        <span className="tv-tile-meta">{meta}</span>
      </button>
    </div>
  );
}
