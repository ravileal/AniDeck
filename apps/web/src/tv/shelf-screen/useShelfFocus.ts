import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { TV_SHELF_FOCUS, tvFocusMemory } from '../tvFocusMemory';
import { defaultStopOf, stopOf } from './stops';
import type { FlatStop } from './stops';

/**
 * Where the ring stands on the shelf, and the three rules that keep it there.
 *
 * `focusedId` is a **card id**, never an index: the sections are live (episode reads land after the
 * library), so an index would move under the viewer every time a request answered.
 *
 * Two refs travel with it, because both are read by effects that must not re-run on a state change:
 * `steered` (the viewer has pressed a key) and `shelfStop` (the card the viewer was on before a
 * query replaced the shelves, which is what "Escape puts the shelf back as it was" means).
 */
export interface ShelfFocusOptions {
  flat: readonly FlatStop[];
  /** The shell's search: a query is the viewer steering the screen, and its end gives the wall back. */
  searchActive: boolean;
}

export interface ShelfFocus {
  focusedId: string | null;
  /** `false` until the viewer presses a key: before that, the ring follows the page, not itself. */
  steered: MutableRefObject<boolean>;
  /** The shelf's last stop, kept across a query so the way back is the card the viewer left. */
  shelfStop: MutableRefObject<string | null>;
  focusCard: (id: string) => void;
}

export function useShelfFocus({ flat, searchActive }: ShelfFocusOptions): ShelfFocus {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const steered = useRef(false);
  const shelfStop = useRef<string | null>(null);
  const wasSearching = useRef(false);

  /**
   * The stop the page *wants* the ring on: the card the viewer left (a fresh document after the
   * series screen — the id is what survives), else the first card of the page, which is «Lançando
   * recentemente» when it has one and «Biblioteca» when it does not.
   *
   * It is a value, not a one-shot: the sections arrive in pieces (the library first, the episode
   * reads after it), so «the first card of the page» changes a moment after the first paint. Until
   * the viewer steers, the ring follows this stop; after the first press the screen belongs to the
   * viewer and a progress read must never pull the ring back.
   */
  const defaultStop = useMemo<string | null>(
    () => defaultStopOf(flat, tvFocusMemory.recall(TV_SHELF_FOCUS)),
    [flat],
  );

  useEffect(() => {
    if (defaultStop === null) return;
    if (focusedId === null) {
      setFocusedId(defaultStop);
      return;
    }
    /*
     * With a card on the ring, the page keeps the ring on it until the viewer steers: `defaultStop`
     * is where the page *wants* the viewer (the card they left, else the first one), and a later
     * episode read that grows a section must not move it.
     */
    if (steered.current) return;
    if (focusedId !== defaultStop) setFocusedId(defaultStop);
  }, [defaultStop, focusedId]);

  /** A card that stopped existing (a series removed) must not keep the ring. */
  useEffect(() => {
    if (focusedId === null) return;
    if (stopOf(flat, focusedId) !== null) return;
    setFocusedId(flat[0]?.id ?? null);
  }, [flat, focusedId]);

  /**
   * A query replaces the shelves, so `focusedId` stops pointing at a shelf card the moment the
   * results arrive; this ref remembers which card the viewer was on *before* that.
   */
  useEffect(() => {
    if (searchActive || focusedId === null) return;
    if (stopOf(flat, focusedId) !== null) shelfStop.current = focusedId;
  }, [flat, focusedId, searchActive]);

  /**
   * A query is the viewer steering the screen, and a query that just ended gives the wall back.
   *
   * Both halves matter: without the first, the page's own `defaultStop` would pull the ring to the
   * top of the library as soon as the results left; without the second, a cleared search would land
   * on whatever card happened to be first. The effect is declared after the "card stopped existing"
   * one on purpose: both answer the same commit, and the stop the viewer left has to win.
   */
  useEffect(() => {
    const previous = wasSearching.current;
    wasSearching.current = searchActive;
    if (previous === searchActive) return;
    if (searchActive) {
      steered.current = true;
      return;
    }
    const back = shelfStop.current;
    if (back !== null && stopOf(flat, back) !== null) setFocusedId(back);
  }, [flat, searchActive]);

  const focusCard = useCallback((id: string): void => {
    setFocusedId(id);
  }, []);

  return { focusedId, steered, shelfStop, focusCard };
}
