import type { ReactElement, RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import type { TvFocusApi } from '../useTvFocus';
import { SeasonTile } from './SeasonTile';

/**
 * The wall: every entry the cour lists, one poster each, in the grid the column count is measured
 * from (`grid-template-columns` on this element is what `columnsForRow` reads in the app).
 *
 * Nothing is filtered here — a finished show AniList still lists in a cour belongs to the cour
 * (T63 §4) — and the only per-tile decisions are "is this mine" (the library read or an add made in
 * this visit) and "is a write running".
 */
export interface SeasonGridProps {
  visible: readonly AnimeMetadataDTO[];
  ring: TvFocusApi;
  gridRow: number;
  gridRef: RefObject<HTMLDivElement>;
  /** In the library — the tracker's, or added in this visit. */
  isOwned: (anilistId: number) => boolean;
  /** The entry whose write is in flight, or `null`. */
  adding: number | null;
  /** The tile whose add action the ring stepped into, or `null`. */
  inAdd: number | null;
  onFocus: (row: number, index: number) => void;
  onOpen: (anime: AnimeMetadataDTO) => void;
  onAdd: (anime: AnimeMetadataDTO) => void;
}

export function SeasonGrid(props: SeasonGridProps): ReactElement {
  const { adding, gridRef, gridRow, inAdd, isOwned, onAdd, onFocus, onOpen, ring, visible } = props;
  /**
   * The line the ring is on, when it is on the wall. The tiles outside it (there is one line of
   * stops in the map for the whole wall) step back to 72% so the focused poster owns the picture —
   * the sibling treatment the 10-foot direction asks for. With the ring in the header nothing is
   * dimmed: the wall is not "losing" to a poster it cannot see.
   */
  const focused = ring.focused;
  const wallFocused = focused !== null && focused.row === gridRow;

  return (
    <div className="tv-home-grid" data-tv-grid data-tv-season-grid ref={gridRef}>
      {visible.map((anime, index) => (
        <SeasonTile
          key={anime.anilistId}
          anime={anime}
          owned={isOwned(anime.anilistId)}
          busy={adding === anime.anilistId}
          addDisabled={adding !== null && adding !== anime.anilistId}
          focused={ring.isFocused(gridRow, index)}
          dimmed={wallFocused && focused?.index !== index}
          addFocused={inAdd === index}
          cardRef={ring.registerCard(gridRow, index)}
          onFocus={() => onFocus(gridRow, index)}
          onOpen={() => onOpen(anime)}
          onAdd={() => onAdd(anime)}
        />
      ))}
    </div>
  );
}
