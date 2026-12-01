import type { KeyboardEvent, MutableRefObject } from 'react';
import type { TvStage } from '../../tvStage';

/**
 * The rail's own ring (T66 §1), on the `<aside>`:
 *
 * - `→` on an item is the way back to the wall: the shell tells the grid to take the ring on the
 *   line it left from. `←` is the left edge of the screen and has nowhere to go.
 * - `↑`/`↓` walk the painted items, in paint order. A press the search field already handled stops
 *   propagating (it calls `preventDefault`), so `↓` with results on the wall stays the field's and
 *   `↓` on an empty one lands here — that is how a remote leaves the search for Lançamentos.
 *
 * A press the rail does not act on is left alone.
 */

export interface RailKeyContext {
  stage: TvStage;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  /** How many items are painted (the ring may not walk past the page). */
  painted: number;
}

const leaveToWall = (event: KeyboardEvent<HTMLElement>, ctx: RailKeyContext): boolean => {
  if (event.key !== 'ArrowRight' || !ctx.stage.hasRail) return false;
  const inside = ctx.itemRefs.current.indexOf(document.activeElement as HTMLButtonElement) >= 0;
  if (!inside) return false;
  event.preventDefault();
  event.stopPropagation();
  ctx.stage.leaveRail();
  return true;
};

const walkItems = (event: KeyboardEvent<HTMLElement>, ctx: RailKeyContext): void => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  if (event.defaultPrevented) return;
  const index = ctx.itemRefs.current.findIndex((element) => element === document.activeElement);
  if (index < 0) {
    // The ring is not on an item yet (it is in the field): `↓` is the way in, `↑` is not.
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    ctx.itemRefs.current[0]?.focus();
    return;
  }
  event.preventDefault();
  const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
  ctx.itemRefs.current[Math.max(0, Math.min(next, ctx.painted - 1))]?.focus();
};

/** One press on the rail's box. */
export const railKeyDown =
  (ctx: RailKeyContext) =>
  (event: KeyboardEvent<HTMLElement>): void => {
    if (leaveToWall(event, ctx)) return;
    walkItems(event, ctx);
  };
