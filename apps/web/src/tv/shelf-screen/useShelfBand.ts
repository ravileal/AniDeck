import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clampIndex, cycleIndex } from './pager';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The band's pager, as page state: which half-watched show the wide card is showing.
 *
 * The ring's stop is the *visible* entry, so `ringSections` is the view the rest of the screen
 * walks: the band section keeps a single card, which is what makes `flatStops`, the ↑/↓ crossing and
 * the scroll pass need no band-specific branch. `clampIndex` is read at render, so a show that
 * finishes while the viewer stands on it leaves the band on a real entry in the same frame the list
 * shrinks.
 *
 * `advance` answers the card the press lands on (or `null` when there is nothing to page) and is
 * the caller's cue to move the ring: the hook owns the index, the page owns the focus.
 */
export interface ShelfBandState {
  /** Every entry of the band, most recent first, as the rows built them. */
  entries: TvHomeCard[];
  /** The entry on screen, clamped into `entries`. */
  index: number;
  /** One press of the pager: wrapping, and a no-op on a band with one entry or none. */
  advance: (direction: -1 | 1) => TvHomeCard | null;
  /** What the screen paints: the same sections, with only the visible band entry. */
  ringSections: TvHomeSection[];
}

export function useShelfBand(sections: TvHomeSection[]): ShelfBandState {
  const entries = useMemo<TvHomeCard[]>(
    () => sections.find((section) => section.kind === 'band')?.cards ?? [],
    [sections],
  );
  const [bandIndex, setBandIndex] = useState(0);
  const index = clampIndex(bandIndex, entries.length);
  // A rapid press reads the index it just set, not the render it has not reached yet.
  const liveIndex = useRef(index);
  liveIndex.current = index;

  useEffect(() => {
    setBandIndex(index);
  }, [index]);

  const advance = useCallback(
    (direction: -1 | 1): TvHomeCard | null => {
      if (entries.length <= 1) return null;
      const next = cycleIndex(liveIndex.current, entries.length, direction);
      setBandIndex(next);
      return entries[next] ?? null;
    },
    [entries],
  );

  const ringSections = useMemo<TvHomeSection[]>(
    () =>
      sections.map((section) =>
        section.kind === 'band'
          ? { ...section, cards: section.cards.slice(index, index + 1) }
          : section,
      ),
    [index, sections],
  );

  return { entries, index, advance, ringSections };
}
