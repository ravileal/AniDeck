import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';
import type { TvStage } from '../tvStage';
import type { TvFocus } from '../useTvFocus';
import { seasonKeyAction } from './seasonKeys';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * The screen's capture-phase grammar: the rail hand-over on the wall's left edge and on the tabs
 * (T66 §1).
 *
 * Installed with `capture: true`, so a key it owns never reaches `useTvFocus` — that keeps `←` on
 * the first column from clamping. The decision is `seasonKeyAction`, a pure function; this hook
 * carries it out and keeps two numbers across renders:
 *
 * - `handedOver` — the line the wall gave to the rail, so the rail's `→` lands back on it;
 * - `answered` — the last `gridToken` this screen answered, so one hand-over is one landing.
 *
 * The card's own «Adicionar» verb is gone (operator's v8 defect 5): adding a series belongs to the
 * detail screen, and the wall's only press on a poster is opening it.
 */
export function useSeasonRail(input: {
  /** The entries on the wall (the landing reads the tile's own entry). */
  visible: readonly AnimeMetadataDTO[];
  focused: TvFocus | null;
  columnsForRow: (row: number) => number;
  stage: TvStage;
  sectionRef: RefObject<HTMLElement>;
  /** Moves the ring to a stop (used when the rail hands it back). */
  focusStop: (row: number, index: number) => void;
}): void {
  const { columnsForRow, focused, focusStop, sectionRef, stage, visible } = input;
  const gridRow = TV_SEASON_STOP_ROWS.grid;

  /** The line `←` handed to the rail; the rail's `→` lands back on it (T66 §1). */
  const handedOver = useRef(0);
  /**
   * Which row handed the ring over (run anime-tracker-ui-v3): the wall (`←`) or the tabs (`↑`).
   *
   * The two land differently on the way back: `←` from the wall puts the ring on that line's first
   * poster (T66 §1), while `↑` from the tabs never moved the ring at all — the bar's `↓` focuses the
   * card the ring is on, and this screen must not then pull it down to the wall.
   */
  const handedFrom = useRef<'wall' | 'tabs'>('wall');
  const answeredToken = useRef(0);
  const onKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      const action = seasonKeyAction({
        key: event.key,
        target: event.target,
        focused,
        gridRow,
        hasRail: stage.hasRail,
        columnsOf: () => columnsForRow(gridRow),
      });
      if (action === null) return;
      event.preventDefault();
      event.stopPropagation();
      handedOver.current = action.line;
      handedFrom.current = action.from;
      stage.enterRail(action.line);
    },
    [columnsForRow, focused, stage],
  );

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onKeyDown]);

  /**
   * The ring comes back from the rail (T66 §1): `→` on a rail item lands on the leftmost poster of
   * the line that handed over, and the element is focused too — the ring's own paint is a no-op
   * when the stop did not change, and the browser's focus would stay in the rail.
   *
   * Since v8 the bar's `↓` cannot find a painted card while the bar owns the ring (the screen paints
   * nothing), so this screen gives the browser's focus back itself: on the tab it handed over from,
   * or on the line's first poster when the wall was the one that left.
   */
  useEffect(() => {
    if (stage.gridToken === answeredToken.current) return;
    answeredToken.current = stage.gridToken;
    if (stage.gridToken === 0 || stage.gridIntent !== 'rail') return;
    // `↑` from the tabs: the ring never left the header — give the focus back to that tab.
    if (handedFrom.current === 'tabs') {
      sectionRef.current
        ?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]')
        ?.focus({ preventScroll: true });
      return;
    }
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
