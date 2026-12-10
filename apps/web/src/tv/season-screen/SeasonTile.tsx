import type { ReactElement } from 'react';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';

/**
 * One poster of the wall: the cover (or its initials), the title, the format line, the «Na
 * biblioteca» mark, and — inside the slot, not on the poster — the «Adicionar» action the ring
 * steps into with `→` at the end of a line.
 *
 * The slot is the tile's own box so the action can sit under the poster without taking a cell of
 * the grid; `data-card-id` is what the screen's focus query looks a poster up by.
 */
export interface SeasonTileProps {
  anime: AnimeMetadataDTO;
  /** In the library — the tracker's, or added in this visit. */
  owned: boolean;
  /** This entry's write is in flight. */
  busy: boolean;
  /** Another entry's write is in flight, so this action is disabled. */
  addDisabled: boolean;
  /** The ring is on this poster. */
  focused: boolean;
  /** The ring is on another poster of the same line, so this one steps back. */
  dimmed: boolean;
  /** The ring stepped into this tile's action. */
  addFocused: boolean;
  cardRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  onOpen: () => void;
  onAdd: () => void;
}

export function SeasonTile(props: SeasonTileProps): ReactElement {
  const {
    addDisabled,
    addFocused,
    anime,
    busy,
    cardRef,
    dimmed,
    focused,
    onAdd,
    onFocus,
    onOpen,
    owned,
  } = props;
  const meta = titleMetaCardLabel({
    format: anime.format,
    year: anime.year,
    episodesTotal: anime.episodesTotal,
  });

  return (
    <div
      className="tv-tile-slot tv-season-slot"
      data-dim={dimmed ? 'true' : 'false'}
      data-raised={focused || addFocused ? 'true' : 'false'}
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
      {owned ? null : (
        <button
          type="button"
          className="tv-season-add"
          data-tv-season-add={anime.anilistId}
          data-focused={addFocused ? 'true' : 'false'}
          disabled={addDisabled}
          onClick={onAdd}
          aria-label={`Adicionar ${anime.titleRomaji} à biblioteca`}
        >
          {busy ? 'Adicionando…' : 'Adicionar'}
        </button>
      )}
    </div>
  );
}
