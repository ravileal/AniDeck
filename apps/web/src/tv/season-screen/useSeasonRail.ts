import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import type { TvStage } from '../tvStage';
import type { TvFocus } from '../useTvFocus';
import { seasonKeyAction } from './seasonKeys';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * The screen's capture-phase grammar: the add action inside a tile (T40 §4) and the rail hand-over
 * on the wall's left edge (T66 §1).
 *
 * The listener is installed with `capture: true`, so a key it owns never reaches `useTvFocus` — that
 * is what keeps `←` on the first column from clamping on the edge and `→` at the end of a line from
 * wrapping. The decision itself is `seasonKeyAction`, a pure function; this hook only carries it out
 * and keeps the two numbers that outlive a render:
 *
 * - `handedOver` — the line the wall gave to the rail, so the rail's `→` lands back on it;
 * - `answered` — the last `gridToken` this screen answered, so one hand-over is one landing.
 */
export function useSeasonRail(input: {
  /** The tile whose add action the ring stepped into, or `null`. */
  addIndex: number | null;
  setAddIndex: (index: number | null) => void;
  /** The entries on the wall (the add verb reads the tile's own entry). */
  visible: readonly AnimeMetadataDTO[];
  add: (anime: AnimeMetadataDTO) => void;
  canAdd: (index: number) => boolean;
  focused: TvFocus | null;
  columnsForRow: (row: number) => number;
  stage: TvStage;
  sectionRef: RefObject<HTMLElement>;
  /** Moves the ring to a stop (used when the rail hands it back). */
  focusStop: (row: number, index: number) => void;
}): void {
  const { add, addIndex, canAdd, columnsForRow, focused, focusStop, sectionRef, setAddIndex } =
    input;
  const { stage, visible } = input;
  const gridRow = TV_SEASON_STOP_ROWS.grid;

  /** The line `←` handed to the rail; the rail's `→` lands back on it (T66 §1). */
  const handedOver = useRef(0);
  const answeredToken = useRef(0);

  const onKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const action = seasonKeyAction({
        key: event.key,
        addIndex,
        focused,
        gridRow,
        tileCount: visible.length,
        hasRail: stage.hasRail,
        canAdd,
        columnsOf: () => columnsForRow(gridRow),
      });
      if (action === null) return;
      event.preventDefault();
      event.stopPropagation();
      switch (action.kind) {
        case 'add': {
          const anime = visible[action.index];
          if (anime !== undefined) add(anime);
          return;
        }
        case 'leave-add':
          setAddIndex(null);
          return;
        case 'swallow':
          return;
        case 'rail':
          handedOver.current = action.line;
          stage.enterRail(action.line);
          return;
        case 'enter-add':
          setAddIndex(action.index);
          return;
      }
    },
    [add, addIndex, canAdd, columnsForRow, focused, setAddIndex, stage, visible],
  );

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onKeyDown]);

  /**
   * The ring comes back from the rail (T66 §1): `→` on a rail item lands on the leftmost poster of
   * the line that handed over. The element is focused directly as well — landing on the tile the
   * ring was already on is a no-op state update, and the browser's focus would stay in the rail.
   */
  useEffect(() => {
    if (stage.gridToken === answeredToken.current) return;
    answeredToken.current = stage.gridToken;
    if (stage.gridToken === 0 || stage.gridIntent !== 'rail') return;
    if (visible.length === 0) return;

    const width = columnsForRow(gridRow);
    const index = Math.min(handedOver.current * width, visible.length - 1);
    focusStop(gridRow, index);
    const anime = visible[index];
    if (anime === undefined) return;
    const card = sectionRef.current?.querySelector<HTMLElement>(
      `[data-card-id="season:${String(anime.anilistId)}"]`,
    );
    card?.focus({ preventScroll: true });
  }, [columnsForRow, focusStop, gridRow, sectionRef, stage.gridIntent, stage.gridToken, visible]);
}
