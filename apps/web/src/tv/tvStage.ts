import { createContext, useContext } from 'react';

/**
 * The shell's stage (T66): the thing the wall and the rail have to agree on.
 *
 * A grid knows which line the viewer is on; the rail knows which item was last focused. Neither
 * owns the other — they are two subtrees of the shell — so the hand-over is stated here as a small
 * value plus two counters instead of one screen reaching into the other. `TvShellPage` holds the
 * state, the grid calls `enterRail`, the rail calls `leaveRail`, and each side reacts to the counter
 * it owns.
 *
 * Outside a shell (a page rendered alone, a unit test of one screen) the context answers
 * `NO_STAGE`: `hasRail` is `false`, so a grid's left edge keeps whatever local behaviour it has,
 * and every verb is a no-op.
 */

/** Why the main area is taking the ring back. */
export type TvGridIntent = 'rail' | 'field';

/**
 * Which subtree owns the ring right now (run anime-tracker-ui-v7, operator's defect 4).
 *
 * The screen paints **one** selected control: the card the ring is on, or the bar item it moved to.
 * A screen that kept painting its last card while the bar already carried the block of light showed
 * two selections at once — the previous stop never deselected. The owner is therefore stated, not
 * inferred: `grid` is the wall, `bar` the top bar's items, `field` the search box.
 */
export type TvRingOwner = 'grid' | 'bar' | 'field';

export interface TvStage {
  /** `true` when a rail is mounted: only then does a grid's leftmost column hand the ring over. */
  hasRail: boolean;
  /** The subtree whose control is the one painted as selected. */
  ringOwner: TvRingOwner;
  /** An owner states that it holds the ring (the bar opening its field, and closing it again). */
  claimRing: (owner: TvRingOwner) => void;
  /** A grid at its leftmost column: the rail takes the ring and remembers the line to come back to. */
  enterRail: (line: number) => void;
  /** The rail, on `→`: the grid takes the ring back on the line it left from. */
  leaveRail: () => void;
  /** The search field, on `↓`: the main area's ring takes the browser focus the field held. */
  takeRing: () => void;
  /** Ask the bar to close its search field (S54 item 3): the wall owns that exit gesture. */
  closeField: () => void;
  /** Bumped when the wall asks the bar to close the field. */
  closeFieldToken: number;
  /** Bumped when the rail must take the ring. */
  railToken: number;
  /** Bumped when the main area must take the ring back. */
  gridToken: number;
  /** Why `gridToken` moved: the rail crossing back, or the search field handing over. */
  gridIntent: TvGridIntent;
  /** The line the grid handed over on, in that grid's own numbering. */
  entryLine: number;
}

/** The stage of a screen mounted without a shell. */
export const NO_STAGE: TvStage = Object.freeze({
  hasRail: false,
  ringOwner: 'grid' as TvRingOwner,
  claimRing: () => {},
  enterRail: () => {},
  leaveRail: () => {},
  takeRing: () => {},
  closeField: () => {},
  closeFieldToken: 0,
  railToken: 0,
  gridToken: 0,
  gridIntent: 'rail' as TvGridIntent,
  entryLine: 0,
});

export const TvStageContext = createContext<TvStage>(NO_STAGE);

/** The stage this screen is mounted in; `NO_STAGE` outside a shell. */
export function useTvStage(): TvStage {
  return useContext(TvStageContext);
}
