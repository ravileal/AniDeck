import type { ReactElement, RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import type { TvFocusApi } from '../useTvFocus';
import { SeasonTile } from './SeasonTile';

/**
 * The wall: every entry the cour lists, one poster each, in the grid the column count is measured
 * from (`grid-template-columns` on this element is what `columnsForRow` reads in the app).
 *
 * Nothing is filtered here — a finished show AniList still lists in a cour belongs to the cour
 * (T63 §4) — and the only per-tile decision is "is this mine" (the library read).
 */
export interface SeasonGridProps {
  visible: readonly AnimeMetadataDTO[];
  ring: TvFocusApi;
  gridRow: number;
  gridRef: RefObject<HTMLDivElement>;
  /**
   * The wall owns the ring: the top bar (or the search field) having it means no poster is painted
   * (operator's v8 defect 3), so exactly one control looks selected on screen.
   */
  painted: boolean;
  /** In the library — the tracker's read. */
  isOwned: (anilistId: number) => boolean;
  onFocus: (row: number, index: number) => void;
  onOpen: (anime: AnimeMetadataDTO) => void;
}

export function SeasonGrid(props: SeasonGridProps): ReactElement {
  const { gridRef, gridRow, isOwned, onFocus, onOpen, painted, ring, visible } = props;
  /**
   * The line the ring is on, when it is on the wall. The tiles outside it (there is one line of
   * stops in the map for the whole wall) step back to 72% so the focused poster owns the picture —
   * the sibling treatment the 10-foot direction asks for. With the ring in the header, or in the top
   * bar, nothing is dimmed: the wall is not "losing" to a poster it cannot see.
   */
  const focused = ring.focused;
  const wallFocused = painted && focused !== null && focused.row === gridRow;

  return (
    <div className="tv-home-grid" data-tv-grid data-tv-season-grid ref={gridRef}>
      {visible.map((anime, index) => (
        <SeasonTile
          key={anime.anilistId}
          anime={anime}
          owned={isOwned(anime.anilistId)}
          focused={painted && ring.isFocused(gridRow, index)}
          dimmed={wallFocused && focused?.index !== index}
          cardRef={ring.registerCard(gridRow, index)}
          onFocus={() => onFocus(gridRow, index)}
          onOpen={() => onOpen(anime)}
        />
      ))}
    </div>
  );
}
