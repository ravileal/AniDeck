import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import type { TvGridIntent } from '../../tvStage';

/**
 * The three hand-overs the rail answers (T66 §1 and §2, T69).
 *
 * Each one is a **counter** on the shell's stage plus the intent that moved it, never a reference
 * from one subtree to the other:
 *
 * - `railToken` — the wall's `←` landed here: the rail takes the ring on the item it was last on
 *   (Biblioteca the first time). Focusing the button is also what expands the rail.
 * - `fieldToken` — a cleared search asks for the caret: the rail opens and the field is ready.
 * - `gridToken` with `gridIntent === 'field'` — the ring went to the results: the rail steps back to
 *   its 88px so the wall it just answered is readable. Nothing is lost, the query stays in the shell.
 */

export interface RailHandoverOptions {
  /** The stage's counters, as they are this render. */
  railToken: number;
  fieldToken: number;
  gridToken: number;
  gridIntent: TvGridIntent;
  /** The items painted right now (the ring may only land on one of those). */
  visible: readonly { id: string }[];
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  /** The item the ring was last on, by id: a page change must not lose the way back. */
  lastItemId: MutableRefObject<string | null>;
  onOpenField: () => void;
  onCollapse: () => void;
  clearFieldRequest: () => void;
}

export function useRailHandover(options: RailHandoverOptions): void {
  const {
    railToken,
    fieldToken,
    gridToken,
    gridIntent,
    visible,
    itemRefs,
    lastItemId,
    onOpenField,
    onCollapse,
    clearFieldRequest,
  } = options;

  useEffect(() => {
    if (railToken <= 0) return;
    const painted = visible.map((item) => item.id);
    const index = lastItemId.current === null ? -1 : painted.indexOf(lastItemId.current);
    const target = index >= 0 ? index : 0;
    lastItemId.current = visible[target]?.id ?? null;
    // The ring came from the wall: it lands on an item, not in the field.
    clearFieldRequest();
    itemRefs.current[target]?.focus();
    // `visible` is deliberately not a dependency: the hand-over happens on the counter, and a page
    // change while the rail is focused must not move the ring on its own.
  }, [railToken]);

  useEffect(() => {
    if (fieldToken <= 0) return;
    onOpenField();
  }, [fieldToken, onOpenField]);

  useEffect(() => {
    if (gridToken <= 0 || gridIntent !== 'field') return;
    onCollapse();
  }, [gridIntent, gridToken, onCollapse]);
}
