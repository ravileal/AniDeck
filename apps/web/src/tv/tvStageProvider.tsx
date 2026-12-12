import { useCallback, useMemo, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { TvStageContext } from './tvStage';
import type { TvGridIntent, TvRingOwner, TvStage } from './tvStage';

/**
 * The stage the wall and the rail hand the ring over on (T66 §1).
 *
 * The shell is the only place that sees both subtrees, so it is the only place that can own the
 * hand-over: `enterRail` remembers the line the grid left from and bumps a counter the rail reacts
 * to, `leaveRail` (and the search field's `↓`) bumps the counter the grid reacts to. Both are
 * counters instead of direct calls because the two screens never hold each other's internals — see
 * `tvStage.ts`.
 *
 * It lives beside the stage it provides instead of inside `TvShellPage` because two screens mount
 * it: the shelf's shell (slot + rail + main) and the detail shell (`TvDetailShell`: the rail over a
 * full-bleed page). Same counters, same rules, one owner.
 */
export function TvStageProvider({ children }: { children: ReactNode }): ReactElement {
  const [railToken, setRailToken] = useState(0);
  const [gridToken, setGridToken] = useState(0);
  const [gridIntent, setGridIntent] = useState<TvGridIntent>('rail');
  const [ringOwner, setRingOwner] = useState<TvRingOwner>('grid');
  const [closeFieldToken, setCloseFieldToken] = useState(0);
  const entryLine = useRef(0);

  const claimRing = useCallback((owner: TvRingOwner): void => {
    setRingOwner(owner);
  }, []);

  const enterRail = useCallback((line: number): void => {
    entryLine.current = line;
    setRingOwner('bar');
    setRailToken((current) => current + 1);
  }, []);

  const leaveRail = useCallback((): void => {
    setGridIntent('rail');
    setRingOwner('grid');
    setGridToken((current) => current + 1);
  }, []);

  const takeRing = useCallback((): void => {
    setGridIntent('field');
    setRingOwner('grid');
    setGridToken((current) => current + 1);
  }, []);

  /* The wall asks the bar to close the field (S54): the grid takes the ring back and bumps. */
  const closeField = useCallback((): void => {
    setRingOwner('grid');
    setCloseFieldToken((current) => current + 1);
  }, []);

  /* `entryLine` is read when a counter moves, which is the render that carries it. */
  const value = useMemo<TvStage>(
    () => ({
      hasRail: true,
      ringOwner,
      claimRing,
      enterRail,
      leaveRail,
      takeRing,
      closeField,
      closeFieldToken,
      railToken,
      gridToken,
      gridIntent,
      entryLine: entryLine.current,
    }),
    [
      claimRing,
      closeField,
      closeFieldToken,
      enterRail,
      gridIntent,
      gridToken,
      leaveRail,
      railToken,
      ringOwner,
      takeRing,
    ],
  );

  return <TvStageContext.Provider value={value}>{children}</TvStageContext.Provider>;
}
